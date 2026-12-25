import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import * as authApi from '@/lib/account/auth-api';
import type { AuthUser, Profile } from '@/lib/account/auth-api';
import {
  clearLockedDevice,
  countUnsavedOnDevice,
  deviceCheckpoint,
  deviceOwnerId,
  flushSync,
  isWebPushActive,
  stopSyncAndWipeLocal,
} from '@/lib/sync';
import type { SessionLock } from '@/lib/sync';
import { onSessionRejected } from '@/lib/sync/session-rejected';
import { isLockMarked } from '@/lib/sync/session-lock';
import { onSettledOwner, settledOwner } from '@/lib/sync/settled-owner';
import { markEverVisited } from '@/lib/home/first-run';
import { track } from '@/lib/util/analytics';

import { userMessage } from '@/lib/util/user-error';
import { logger } from '@/lib/util/logger';
import { toast, useToastsStore } from '@/store/toasts';
export type AuthStatus = 'unknown' | 'loading' | 'authed' | 'guest';

// Remember the signed-in identity locally so being OFFLINE doesn't look like
// being signed OUT. `/api/auth/me` can't be reached without a network, but a
// network failure is not a sign-out — only a real 401 is. We keep just the
// display identity here; the session cookie remains the actual credential and
// re-validates on the next online bootstrap. Cleared on a real 401 / logout /
// delete so a revoked session can't linger.
const AUTH_USER_KEY = 'spellcontrol:auth-user';

function loadStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(AUTH_USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

function storeUser(user: AuthUser | null): void {
  try {
    if (user) localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(AUTH_USER_KEY);
  } catch {
    /* localStorage unavailable — offline identity just won't persist */
  }
}

/**
 * `unsynced` is how many changes on this device the account doesn't have yet,
 * or null when that can't be known (the save is still running, or the count
 * couldn't be read). Either way the person is asked before anything is lost.
 * `games` is how many of them are games played offline that are still waiting
 * to post (E1125), so the ask can name them.
 */
export type LogoutResult =
  | { ok: true }
  | { ok: false; unsynced: number | null; games: number }
  | { ok: false; error: string };

/** How long sign-out waits for the last save, then for the count, before asking instead. */
export const SIGN_OUT_FLUSH_WAIT_MS = 10_000;

/**
 * Where the person's own sign-out is. One flow for the whole app, so both
 * sign-out controls read the same state and only one ask can be open.
 * `SignOutPanel` (mounted once in the layout) shows it: a blocking "Signing
 * out…" dialog while `working`, the unsaved-changes confirm while `asking`.
 */
export type SignOutState =
  | { phase: 'idle' }
  | { phase: 'working' }
  | { phase: 'asking'; unsynced: number | null; games: number };

/**
 * An expired session (E1125): the guest hydrate kept the account's rows for
 * its next sign-in and holds the screen until then. `clearing` while "Clear
 * this device" runs. `clearFailed` when the device's markers say an account's
 * rows are still on it but there is nothing to sign in to save: a clear that
 * didn't finish (the next load or sign-in finishes it), or a sign-out whose
 * wipe never finished. Either way the dialog offers Reload and Clear.
 */
export type ExpiredSession = SessionLock & { clearing: boolean; clearFailed: boolean };

let logoutInFlight: { discard: boolean; run: Promise<LogoutResult> } | null = null;
let recheckInFlight = false;
let signOutFlow: Promise<boolean> | null = null;
let answerAsk: ((discard: boolean) => void) | null = null;

/**
 * The local wipe once the server has ended the session (sign-out, account
 * deletion). The device is signed out whatever the cleanup managed: staying
 * "signed in" would show an account with no session behind it. A failure is
 * logged here; the sync layer already cleared what it could, kept the rest
 * marked for a retry before anything is read again, and shows the notice
 * (and takes it down if the retry succeeds).
 */
async function wipeAfterServerSignOut(): Promise<void> {
  try {
    await stopSyncAndWipeLocal();
  } catch (err) {
    logger.error('[auth] local wipe failed after the server signed out:', err);
  }
}

const TIMED_OUT = Symbol('timed out');

/**
 * How long a session check waits for `deviceCheckpoint()` before it goes out
 * without one (the guest hydrate then locks without the race check). Boot
 * never waits on IndexedDB longer than this.
 */
const CHECKPOINT_WAIT_MS = 1_500;

/** The checkpoint of a device with no owner: any owner differs from it. */
const NO_OWNER_CHECKPOINT = ':';

/** `deviceCheckpoint()`, or undefined when it is slow or unreadable. */
async function readCheckpoint(): Promise<string | undefined> {
  // A guest's own device (no owner) needs only that fact, read at once: the
  // guest hydrate asks again if an owner appears meanwhile. No wait (E1127).
  if (deviceOwnerId() === null) return NO_OWNER_CHECKPOINT;
  try {
    const read = await within(deviceCheckpoint(), CHECKPOINT_WAIT_MS);
    return read === TIMED_OUT ? undefined : read;
  } catch {
    return undefined;
  }
}

/** `work`'s result, or TIMED_OUT once `ms` runs out. A rejection passes through. */
function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

interface AuthState {
  user: AuthUser | null;
  status: AuthStatus;
  /** Last error from a login/register attempt, surfaced in the auth form. */
  error: string | null;
  /**
   * When non-null, the server attached a new external sign-in to this
   * account via a verified-email match just before this session started.
   * The frontend shows a one-time "was this you?" banner; dismissing it
   * (or unlinking) calls `acknowledgeAutoLink()` and clears this.
   */
  autoLinkedAt: number | null;
  /** False when no password reset can reach this account — drives the
   *  recovery banner. True while signed out or offline, so the banner never
   *  appears somewhere it cannot be acted on. */
  emailVerified: boolean;
  /** False when the account never gave an address: the recovery banner asks
   *  to add one instead of confirming one. */
  hasEmail: boolean;
  /**
   * Server truth (T117) behind the inbox/friend-request "unseen" badges —
   * `users.inbox_seen_at`. Every badge reader (`useInbox`, `useFriendRequests`,
   * `useActivity`) compares against this via `use-inbox.ts`'s
   * `useInboxSeenAt()` instead of reading localStorage directly, so every
   * device agrees once authed. Null until bootstrap resolves or the user has
   * never stamped it.
   */
  inboxSeenAt: number | null;
  /**
   * Editable public-profile fields (social program W0): display name, bio,
   * card-art avatar. `null` until the first successful `/me` — ProfileEditor
   * reads that as "still loading". Deliberately NOT persisted to the
   * offline-remembered-identity localStorage cache below (`AUTH_USER_KEY`) —
   * editing a profile is already an online-only action, like password/
   * Google-link flows, so there's no offline fallback to preserve.
   */
  profile: Profile | null;

  /**
   * Hits /api/auth/me to discover whether the current cookie is valid. Called
   * once on app mount.
   */
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  register: (username: string, password: string, email: string) => Promise<boolean>;
  /**
   * Finish a password reset: sets the new password and signs the user in
   * (same shared success path as login/register). Resolves to false (and
   * sets `error`) on an expired/used/unknown token.
   */
  resetPasswordWithToken: (token: string, password: string) => Promise<boolean>;
  /**
   * Finish a first-time Google sign-in: create the account with the username
   * the user chose, using the signup token from the OAuth callback. Returns
   * `{ ok, status }` so the choose-username screen can distinguish a "taken"
   * 409 from other failures and offer the link-with-password flow.
   */
  completeGoogleSignup: (
    signupToken: string,
    username: string
  ) => Promise<{ ok: boolean; status?: number }>;
  /**
   * Link a Google identity to an existing password account: when the chosen
   * username is taken and it's the user's, they prove ownership with the
   * password and the Google identity is attached. Resolves to false (and
   * sets `error`) on failure.
   */
  linkGoogleWithPassword: (
    signupToken: string,
    username: string,
    password: string
  ) => Promise<boolean>;
  /**
   * Sign this device out, in order: flush (waiting at most
   * `SIGN_OUT_FLUSH_WAIT_MS`), then stop if changes may be unsaved
   * (`unsynced`, so the caller can ask), then the server call, and only once
   * the server confirmed it, the local wipe. A failed request leaves the
   * person signed in with everything intact (`error`). Pass `discardUnsynced`
   * after the person chose to lose the unsaved changes. A second call with
   * the same option while one runs gets the first one's result. UI goes
   * through `signOut`, which owns the ask; this is its step.
   */
  logout: (opts?: { discardUnsynced?: boolean }) => Promise<LogoutResult>;
  /** The person's own sign-out, as one app-wide flow. See `SignOutState`. */
  signOutState: SignOutState;
  /**
   * Run the person's own sign-out: `logout`, the ask if changes may be lost,
   * an error toast if the server didn't confirm. Resolves true once signed
   * out, false if they stayed signed in. A press while it runs joins it.
   * Never rejects.
   */
  signOut: () => Promise<boolean>;
  /** Answer the unsaved-changes ask: true signs out anyway, false stays. */
  answerSignOut: (discard: boolean) => void;
  /** Set by the guest hydrate when it finds an expired session's rows. */
  expiredSession: ExpiredSession | null;
  /**
   * The guest hydrate threw or hasn't answered in time. With the device's
   * markers set, show the expired-session dialog (count unknown) rather than
   * a page or nothing: see `guestViewOf`.
   */
  guestHydrateFailed: () => void;
  /**
   * `deviceCheckpoint()` as it was when the session check that made this tab
   * a guest was sent (undefined after a sign-out, or when it couldn't be
   * read). The guest hydrate compares it, so a check that raced another tab's
   * sign-in can't lock this one.
   */
  sessionCheckpoint: string | undefined;
  setSessionLock: (lock: SessionLock | null) => void;
  /** "Clear this device": delete the expired session's changes, then guest. */
  clearExpiredSession: () => Promise<void>;
  /**
   * A sync request got 401: ask `/me` without the boot splash. A confirmed
   * 401 makes this tab a guest, which runs the expired-session hydrate; a
   * network failure changes nothing.
   */
  recheckSession: () => Promise<void>;
  /**
   * Permanently delete the account: hit DELETE /api/auth/me, then tear down
   * sync and wipe the local cache. Resolves to false (and sets `error`) if the
   * server call fails, so the caller can keep the user signed in.
   */
  deleteAccount: () => Promise<boolean>;
  /** Dismiss the auto-link banner (server clears users.auto_linked_at). */
  acknowledgeAutoLink: () => Promise<void>;
  /**
   * Stamp the inbox/friend-request badges as seen now (T117). Optimistic —
   * clears the badge immediately, then syncs the real value to the server
   * best-effort (a failed round trip just gets corrected by the next /me).
   */
  stampInboxSeen: () => Promise<void>;
  clearError: () => void;
}

export const useAuth = create<AuthState>((set, get) => {
  /** Shared success path: persist user identity, update store, mark visited. */
  function signInAs(user: AuthUser): void {
    storeUser(user);
    set({ user, status: 'authed', error: null, profile: null, expiredSession: null });
    markEverVisited();
    // login()/register()/the Google flows don't return profile fields (only
    // bootstrap()'s /me call does), and bootstrap() runs once at app mount —
    // so without this, a session that signs in via the form (no reload) would
    // leave ProfileEditor stuck showing its "loading" state forever. Best-
    // effort and non-blocking: the sign-in itself already succeeded.
    void authApi
      .fetchMe()
      .then((me) => {
        if (me) set({ profile: me.profile, inboxSeenAt: me.inboxSeenAt });
      })
      .catch(() => {
        /* ignore — Settings > Profile will just show its loading state */
      });
  }

  return {
    // Seed from the remembered identity so an offline launch shows the user as
    // signed in immediately (status stays 'unknown' until bootstrap resolves).
    user: loadStoredUser(),
    status: 'unknown',
    error: null,
    autoLinkedAt: null,
    emailVerified: true,
    hasEmail: true,
    inboxSeenAt: null,
    profile: null,

    bootstrap: async () => {
      set({ status: 'loading' });
      // Started before the request goes out (its owner half is read at once)
      // and awaited only on the guest paths: see `sessionCheckpoint`.
      const checkpointRead = readCheckpoint();
      try {
        const me = await authApi.fetchMe();
        if (me) {
          storeUser(me.user);
          set({
            user: me.user,
            status: 'authed',
            error: null,
            autoLinkedAt: me.autoLinkedAt,
            emailVerified: me.emailVerified,
            hasEmail: me.hasEmail,
            inboxSeenAt: me.inboxSeenAt,
            profile: me.profile,
          });
        } else {
          // A real 401 — the session is gone. Forget the cached identity.
          storeUser(null);
          const checkpoint = await checkpointRead;
          set({
            user: null,
            status: 'guest',
            expiredSession: null,
            autoLinkedAt: null,
            inboxSeenAt: null,
            profile: null,
            sessionCheckpoint: checkpoint,
          });
        }
      } catch {
        // Network failure is NOT a sign-out. If we remember a signed-in identity,
        // stay authed in offline mode (local data + account preserved); the
        // cookie re-validates on the next online bootstrap. Only fall back to the
        // login screen when there's no remembered user. Profile stays null either
        // way — it's never cached offline, so ProfileEditor's "Reconnect to load
        // your profile" state covers the authed-but-offline case.
        const remembered = loadStoredUser();
        const checkpoint = remembered ? undefined : await checkpointRead;
        if (remembered)
          set({
            user: remembered,
            status: 'authed',
            error: null,
            autoLinkedAt: null,
            inboxSeenAt: null,
            profile: null,
          });
        else
          set({
            user: null,
            status: 'guest',
            expiredSession: null,
            autoLinkedAt: null,
            inboxSeenAt: null,
            profile: null,
            sessionCheckpoint: checkpoint,
          });
      }
    },

    login: async (username, password) => {
      set({ error: null });
      try {
        const user = await authApi.login(username, password);
        // Any intentional first auth choice satisfies the first-run gate.
        signInAs(user);
        return true;
      } catch (err) {
        set({
          error: userMessage(
            err,
            "Couldn't sign you in. Check your username and password and try again."
          ),
        });
        return false;
      }
    },

    register: async (username, password, email) => {
      set({ error: null });
      try {
        const user = await authApi.register(username, password, email);
        signInAs(user);
        track('register_completed');
        return true;
      } catch (err) {
        set({ error: userMessage(err, "Couldn't create your account. Try again.") });
        return false;
      }
    },

    resetPasswordWithToken: async (token, password) => {
      set({ error: null });
      try {
        const user = await authApi.resetPassword(token, password);
        signInAs(user);
        return true;
      } catch (err) {
        set({
          error: userMessage(
            err,
            'That reset link has expired or was already used. Request a new one.'
          ),
        });
        return false;
      }
    },

    completeGoogleSignup: async (signupToken, username) => {
      set({ error: null });
      try {
        const user = await authApi.completeGoogleSignup(signupToken, username);
        signInAs(user);
        return { ok: true };
      } catch (err) {
        const status = (err as { status?: number }).status;
        set({ error: userMessage(err, "Couldn't finish sign-up.") });
        return { ok: false, status };
      }
    },

    linkGoogleWithPassword: async (signupToken, username, password) => {
      set({ error: null });
      try {
        const user = await authApi.linkGoogleWithPassword(signupToken, username, password);
        signInAs(user);
        return true;
      } catch (err) {
        set({ error: userMessage(err, "Couldn't link the account.") });
        return false;
      }
    },

    logout: (opts) => {
      const discard = !!opts?.discardUnsynced;
      if (logoutInFlight) {
        if (logoutInFlight.discard === discard) return logoutInFlight.run;
        // A different request must never be handed the other one's answer.
        return logoutInFlight.run.then(() =>
          get().user ? get().logout(opts) : { ok: true as const }
        );
      }
      const run = async (): Promise<LogoutResult> => {
        if (!discard) {
          // Last chance to save: the wipe below drops anything the server
          // doesn't have. Bounded, so a stalled connection or a big import
          // still draining gets the person a question instead of a spinner.
          // The push itself keeps running; only this wait stops.
          // Games played offline go too, in the same wait, so a game that
          // can post doesn't trigger the ask (E1125).
          const { usePlayStore } = await import('@/store/play');
          const flushed = await within(
            Promise.all([
              flushSync().catch(() => undefined),
              usePlayStore
                .getState()
                .flushPendingResults()
                .catch(() => undefined),
            ]),
            SIGN_OUT_FLUSH_WAIT_MS
          );
          const settled = flushed !== TIMED_OUT;
          const games = usePlayStore.getState().pendingResults.length;
          let unsynced: number | null;
          try {
            // Every tab's local-only rows, not just this one's. Bounded too: a
            // read that hangs counts as unknown, and the person is asked.
            const counted = await within(countUnsavedOnDevice(), SIGN_OUT_FLUSH_WAIT_MS);
            unsynced = counted === TIMED_OUT ? null : counted;
          } catch (err) {
            logger.warn('[auth] could not count unsaved changes before sign-out:', err);
            unsynced = null;
          }
          // Rows in an active push aren't in this tab's count until it fails.
          if (isWebPushActive() || (!settled && unsynced === 0)) unsynced = null;
          if (unsynced !== 0) return { ok: false, unsynced, games };
        }
        try {
          // Resolves only once the server cleared the session cookie. Signing
          // out locally while the cookie lives would let the next /me sign
          // this device straight back in.
          await authApi.logout();
        } catch (err) {
          return {
            ok: false,
            error: `Couldn't sign out. ${userMessage(err, 'Check your connection and try again.')}`,
          };
        }
        await wipeAfterServerSignOut();
        storeUser(null);
        set({
          user: null,
          status: 'guest',
          expiredSession: null,
          error: null,
          profile: null,
          sessionCheckpoint: undefined,
        });
        return { ok: true };
      };
      const entry = {
        discard,
        run: run().finally(() => {
          if (logoutInFlight === entry) logoutInFlight = null;
        }),
      };
      logoutInFlight = entry;
      return entry.run;
    },

    signOutState: { phase: 'idle' },

    signOut: () => {
      if (signOutFlow) return signOutFlow;
      const flow = async (): Promise<boolean> => {
        set({ signOutState: { phase: 'working' } });
        let result = await get().logout();
        if (!result.ok && 'unsynced' in result) {
          set({
            signOutState: { phase: 'asking', unsynced: result.unsynced, games: result.games },
          });
          const discard = await new Promise<boolean>((resolve) => {
            answerAsk = resolve;
          });
          answerAsk = null;
          if (!discard) return false;
          set({ signOutState: { phase: 'working' } });
          result = await get().logout({ discardUnsynced: true });
        }
        if (result.ok) return true;
        // Asks for an action ("try again"), so it stays until dismissed.
        if ('error' in result) toast.show({ message: result.error, tone: 'error', durationMs: 0 });
        return false;
      };
      signOutFlow = flow()
        .catch((err: unknown) => {
          logger.error('[auth] sign-out failed:', err);
          toast.show({ message: "Couldn't sign out. Try again.", tone: 'error', durationMs: 0 });
          return false;
        })
        .finally(() => {
          signOutFlow = null;
          answerAsk = null;
          set({ signOutState: { phase: 'idle' } });
        });
      return signOutFlow;
    },

    answerSignOut: (discard) => {
      answerAsk?.(discard);
    },

    expiredSession: null,
    sessionCheckpoint: undefined,

    setSessionLock: (lock) => {
      if (lock) {
        set({ expiredSession: { ...lock, clearing: false, clearFailed: false } });
      } else if (deviceMarked()) {
        // No lock, yet the markers say an account's rows are still here: the
        // retry of an unfinished wipe failed again (or this tab is reloading).
        // Never a blank screen: say so, with Reload and Clear.
        set({
          expiredSession: { unsynced: null, games: 0, clearing: false, clearFailed: true },
        });
      } else {
        set({ expiredSession: null });
      }
    },

    guestHydrateFailed: () => {
      if (get().status !== 'guest' || get().expiredSession || !deviceMarked()) return;
      set({ expiredSession: { unsynced: null, games: 0, clearing: false, clearFailed: false } });
    },

    clearExpiredSession: async () => {
      const lock = get().expiredSession;
      if (!lock || lock.clearing) return;
      set({ expiredSession: { ...lock, clearing: true } });
      try {
        // False: another tab signed in meanwhile, and this one is reloading.
        if (await clearLockedDevice()) set({ expiredSession: null });
      } catch (err) {
        // Not finished: the next load or sign-in finishes it (the marker), so
        // the dialog stops offering to save anything and offers Reload.
        logger.error('[auth] could not clear the expired session off this device:', err);
        set({ expiredSession: { ...lock, clearing: false, clearFailed: true } });
      }
    },

    recheckSession: async () => {
      if (get().status !== 'authed' || recheckInFlight || signOutFlow) return;
      recheckInFlight = true;
      const checkpointRead = readCheckpoint();
      try {
        if (!(await authApi.sessionIsLive()) && get().status === 'authed') {
          const checkpoint = await checkpointRead;
          storeUser(null);
          set({
            user: null,
            status: 'guest',
            expiredSession: null,
            autoLinkedAt: null,
            inboxSeenAt: null,
            profile: null,
            sessionCheckpoint: checkpoint,
          });
        }
      } catch {
        /* a network failure is not a sign-out */
      } finally {
        recheckInFlight = false;
      }
    },

    deleteAccount: async () => {
      set({ error: null });
      try {
        // Delete server-side first. Crucially we do NOT flushSync() beforehand —
        // unlike logout, pushing the soon-to-be-deleted snapshot is exactly the
        // wrong move. If the call fails the user stays signed in with data intact.
        await authApi.deleteAccount();
      } catch (err) {
        set({ error: userMessage(err, "Couldn't delete your account. Try again.") });
        return false;
      }
      // Server rows are gone and the cookie is cleared. stopSyncAndWipeLocal
      // detaches subscribers (canceling any pending debounced push) and clears
      // the zustand-persist + IndexedDB cache so nothing can re-push it.
      await wipeAfterServerSignOut();
      storeUser(null);
      set({
        user: null,
        status: 'guest',
        expiredSession: null,
        error: null,
        profile: null,
        sessionCheckpoint: undefined,
      });
      return true;
    },

    acknowledgeAutoLink: async () => {
      // Optimistic: clear the banner immediately so it doesn't flash back on
      // the next bootstrap if the request is slow. The server side is the
      // authoritative source though; if it fails the next /me will resurface.
      set({ autoLinkedAt: null });
      try {
        await authApi.acknowledgeAutoLink();
      } catch {
        /* ignore — next /me will restore the flag if needed */
      }
    },

    stampInboxSeen: async () => {
      set({ inboxSeenAt: Date.now() });
      try {
        await authApi.stampInboxSeen();
      } catch {
        /* ignore — next /me resyncs the true value if this round trip was lost */
      }
    },

    clearError: () => set({ error: null }),
  };
});

onSessionRejected(() => void useAuth.getState().recheckSession());

/**
 * How much of the account's data the app may show (E1125). Signed in, or a
 * guest whose own device this is: everything ('open'). A guest whose
 * hydrate hasn't resolved yet: no page ('pending'). A guest on a device whose
 * rows belong to an account (an expired session, or the device markers that
 * say so before the hydrate has looked): nothing at all ('locked'). The
 * markers are read here, synchronously, so the frame in which a tab becomes
 * a guest already holds the account back: the stores may still hold its rows,
 * and the play store's persisted history is in memory from boot.
 */
export type GuestView = 'open' | 'pending' | 'locked';

/** An owner key or the lock marker: the device's rows are an account's. */
function deviceMarked(): boolean {
  return deviceOwnerId() !== null || isLockMarked();
}

export function guestViewOf(s: AuthState, settled: string | null): GuestView {
  if (s.status === 'authed') {
    // Signed in on a device whose rows are another account's: nothing shows
    // until sync's owner-mismatch wipe has settled the device on this one.
    const owner = deviceOwnerId();
    const id = s.user?.id;
    return owner && id && owner !== id && settled !== id ? 'pending' : 'open';
  }
  // A guest's own device (no markers) shows at once: render first, as always.
  if (s.status !== 'guest' || !deviceMarked()) return 'open';
  return s.expiredSession ? 'locked' : 'pending';
}

export function useGuestView(): GuestView {
  const settled = useSyncExternalStore(onSettledOwner, settledOwner);
  return useAuth((s) => guestViewOf(s, settled));
}

// Sign-out, account deletion, an ended session and a switch of account all pass
// through here. A toast still up would run its Undo against whoever is next.
useAuth.subscribe((state, prev) => {
  if (prev.user && state.user?.id !== prev.user.id) useToastsStore.getState().dropAccountActions();
});
