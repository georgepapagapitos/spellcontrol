// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { guestViewOf, SIGN_OUT_FLUSH_WAIT_MS, useAuth } from './auth';
import { toast, useToastsStore } from './toasts';
import { logger } from '@/lib/util/logger';
import * as authApi from '@/lib/account/auth-api';
import type { Profile } from '@/lib/account/auth-api';
import * as sync from '@/lib/sync';
import { hasEverVisited } from '@/lib/home/first-run';
import { noteSessionRejected } from '@/lib/sync/session-rejected';
import { pending } from '@/test/pending';

const EMPTY_PROFILE: Profile = {
  displayName: null,
  bio: null,
  avatarCardId: null,
  avatarCardName: null,
  avatarImageUrl: null,
  pinnedDeckSlug: null,
  showGameRecord: false,
};

beforeEach(() => {
  vi.restoreAllMocks();
  useAuth.setState({
    user: null,
    status: 'unknown',
    error: null,
    autoLinkedAt: null,
    profile: null,
  });
  localStorage.clear();
  // signInAs() fires a background fetchMe() after login/register/OAuth to
  // hydrate `profile` (bootstrap() alone only covers the page-reload path —
  // see store/auth.ts). Default to a no-op here so tests that don't care
  // about profile don't make a real network call; tests that do override
  // this per-test.
  vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
});

describe('bootstrap', () => {
  it('moves to authed when /me returns a user', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u1', username: 'alice', role: 'user' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
      profile: EMPTY_PROFILE,
    });
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user?.username).toBe('alice');
    expect(useAuth.getState().autoLinkedAt).toBeNull();
  });

  it('threads profile from /me into the store', async () => {
    const profile: Profile = { ...EMPTY_PROFILE, displayName: 'Alice', bio: 'Cube nut.' };
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u1', username: 'alice', role: 'user' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
      profile,
    });
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().profile).toEqual(profile);
  });

  it('leaves profile null offline even with a remembered identity (never cached)', async () => {
    localStorage.setItem(
      'spellcontrol:auth-user',
      JSON.stringify({ id: 'u1', username: 'alice', role: 'user' })
    );
    vi.spyOn(authApi, 'fetchMe').mockRejectedValue(new Error('offline'));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().profile).toBeNull();
  });

  it('moves to guest when /me returns null', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('guest');
  });

  it('treats network failure as guest when no identity is remembered', async () => {
    vi.spyOn(authApi, 'fetchMe').mockRejectedValue(new Error('offline'));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('guest');
  });

  it('stays authed offline when a signed-in identity is remembered', async () => {
    // Simulate a prior online sign-in having persisted the identity.
    localStorage.setItem(
      'spellcontrol:auth-user',
      JSON.stringify({ id: 'u1', username: 'alice', role: 'user' })
    );
    vi.spyOn(authApi, 'fetchMe').mockRejectedValue(new Error('offline'));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user?.username).toBe('alice');
  });

  it('forgets the remembered identity on a real 401 (signed out elsewhere)', async () => {
    localStorage.setItem(
      'spellcontrol:auth-user',
      JSON.stringify({ id: 'u1', username: 'alice', role: 'user' })
    );
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('guest');
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
  });

  it('threads autoLinkedAt from /me into the store', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u1', username: 'alice', role: 'user' },
      autoLinkedAt: 1700000000000,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
      profile: EMPTY_PROFILE,
    });
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().autoLinkedAt).toBe(1700000000000);
  });

  it('threads inboxSeenAt from /me into the store', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u1', username: 'alice', role: 'user' },
      autoLinkedAt: null,
      inboxSeenAt: 1700000000000,
      emailVerified: true,
      hasEmail: true,
      profile: EMPTY_PROFILE,
    });
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().inboxSeenAt).toBe(1700000000000);
  });
});

describe('acknowledgeAutoLink', () => {
  it('optimistically clears autoLinkedAt and POSTs the acknowledgement', async () => {
    useAuth.setState({
      user: { id: 'u1', username: 'alice', role: 'user' },
      status: 'authed',
      autoLinkedAt: 1700000000000,
    });
    const spy = vi.spyOn(authApi, 'acknowledgeAutoLink').mockResolvedValue();
    await useAuth.getState().acknowledgeAutoLink();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(useAuth.getState().autoLinkedAt).toBeNull();
  });

  it('swallows server failures (next /me will resurface if still pending)', async () => {
    useAuth.setState({ autoLinkedAt: 1700000000000 });
    vi.spyOn(authApi, 'acknowledgeAutoLink').mockRejectedValue(new Error('offline'));
    await expect(useAuth.getState().acknowledgeAutoLink()).resolves.toBeUndefined();
    expect(useAuth.getState().autoLinkedAt).toBeNull();
  });
});

describe('stampInboxSeen', () => {
  it('optimistically stamps now and POSTs the server stamp', async () => {
    useAuth.setState({ inboxSeenAt: null });
    const spy = vi.spyOn(authApi, 'stampInboxSeen').mockResolvedValue(1700000000000);
    await useAuth.getState().stampInboxSeen();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(useAuth.getState().inboxSeenAt).toBeGreaterThan(0);
  });

  it('swallows server failures (the optimistic stamp stands)', async () => {
    useAuth.setState({ inboxSeenAt: null });
    vi.spyOn(authApi, 'stampInboxSeen').mockRejectedValue(new Error('offline'));
    await expect(useAuth.getState().stampInboxSeen()).resolves.toBeUndefined();
    expect(useAuth.getState().inboxSeenAt).toBeGreaterThan(0);
  });
});

describe('login / register', () => {
  it('login success sets the user and clears errors', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValue({ id: 'u2', username: 'bob', role: 'user' });
    const ok = await useAuth.getState().login('bob', 'correct horse battery');
    expect(ok).toBe(true);
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().error).toBeNull();
  });

  it('login success hydrates profile from a background /me fetch', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValue({ id: 'u2', username: 'bob', role: 'user' });
    const profile: Profile = { ...EMPTY_PROFILE, displayName: 'Bob' };
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u2', username: 'bob', role: 'user' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
      profile,
    });
    await useAuth.getState().login('bob', 'correct horse battery');
    // The background fetchMe() is fire-and-forget; flush its microtasks.
    await Promise.resolve();
    await Promise.resolve();
    expect(useAuth.getState().profile).toEqual(profile);
  });

  it('login success swallows a failed background profile fetch', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValue({ id: 'u2', username: 'bob', role: 'user' });
    vi.spyOn(authApi, 'fetchMe').mockRejectedValue(new Error('offline'));
    await expect(useAuth.getState().login('bob', 'correct horse battery')).resolves.toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    // Sign-in itself still succeeded; profile just stays null (Settings will
    // show its loading state) rather than the background fetch's rejection
    // surfacing anywhere.
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().profile).toBeNull();
  });

  it('login failure surfaces the error and returns false', async () => {
    vi.spyOn(authApi, 'login').mockRejectedValue(new Error('Invalid username or password.'));
    const ok = await useAuth.getState().login('bob', 'wrong');
    expect(ok).toBe(false);
    expect(useAuth.getState().error).toMatch(/invalid/i);
  });

  it('register success sets the user', async () => {
    vi.spyOn(authApi, 'register').mockResolvedValue({ id: 'u3', username: 'cory', role: 'user' });
    const ok = await useAuth
      .getState()
      .register('cory', 'correct horse battery', 'cory@example.test');
    expect(ok).toBe(true);
    expect(useAuth.getState().user?.id).toBe('u3');
  });
});

describe('completeGoogleSignup', () => {
  it('creates the account and authes on a chosen username', async () => {
    vi.spyOn(authApi, 'completeGoogleSignup').mockResolvedValue({
      id: 'g2',
      username: 'picked',
      role: 'user',
    });
    const result = await useAuth.getState().completeGoogleSignup('signup-token', 'picked');
    expect(result.ok).toBe(true);
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user?.username).toBe('picked');
  });

  it('surfaces the 409 status so the page can offer the link flow', async () => {
    const err = Object.assign(new Error('That username is already taken.'), { status: 409 });
    vi.spyOn(authApi, 'completeGoogleSignup').mockRejectedValue(err);
    const result = await useAuth.getState().completeGoogleSignup('signup-token', 'taken');
    expect(result.ok).toBe(false);
    expect(result.status).toBe(409);
    expect(useAuth.getState().error).toMatch(/taken/i);
  });
});

describe('first-run flag side effect', () => {
  it('login success marks the device as ever-visited', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValue({ id: 'u', username: 'a', role: 'user' });
    expect(hasEverVisited()).toBe(false);
    await useAuth.getState().login('a', 'pw');
    expect(hasEverVisited()).toBe(true);
  });

  it('login failure does not mark the device', async () => {
    vi.spyOn(authApi, 'login').mockRejectedValue(new Error('nope'));
    await useAuth.getState().login('a', 'pw');
    expect(hasEverVisited()).toBe(false);
  });

  it('register success marks the device', async () => {
    vi.spyOn(authApi, 'register').mockResolvedValue({ id: 'u', username: 'a', role: 'user' });
    await useAuth.getState().register('a', 'pw', 'a@example.test');
    expect(hasEverVisited()).toBe(true);
  });

  it('completeGoogleSignup success marks the device', async () => {
    vi.spyOn(authApi, 'completeGoogleSignup').mockResolvedValue({
      id: 'g',
      username: 'g',
      role: 'user',
    });
    await useAuth.getState().completeGoogleSignup('tok', 'g');
    expect(hasEverVisited()).toBe(true);
  });

  it('linkGoogleWithPassword success marks the device', async () => {
    vi.spyOn(authApi, 'linkGoogleWithPassword').mockResolvedValue({
      id: 'u',
      username: 'u',
      role: 'user',
    });
    await useAuth.getState().linkGoogleWithPassword('tok', 'u', 'pw');
    expect(hasEverVisited()).toBe(true);
  });
});

describe('linkGoogleWithPassword', () => {
  it('attaches Google to a verified existing account', async () => {
    vi.spyOn(authApi, 'linkGoogleWithPassword').mockResolvedValue({
      id: 'u1',
      username: 'george',
      role: 'user',
    });
    const ok = await useAuth
      .getState()
      .linkGoogleWithPassword('signup-token', 'george', 'correct horse battery');
    expect(ok).toBe(true);
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user?.username).toBe('george');
  });

  it('surfaces an error on a bad password', async () => {
    vi.spyOn(authApi, 'linkGoogleWithPassword').mockRejectedValue(
      new Error('Invalid username or password.')
    );
    const ok = await useAuth.getState().linkGoogleWithPassword('signup-token', 'george', 'wrong');
    expect(ok).toBe(false);
    expect(useAuth.getState().error).toMatch(/invalid/i);
  });
});

describe('logout', () => {
  const EVE = { id: 'u', username: 'eve', role: 'user' as const };

  function signedInAsEve() {
    useAuth.setState({
      user: EVE,
      status: 'authed',
      profile: { ...EMPTY_PROFILE, displayName: 'Eve' },
    });
    localStorage.setItem('spellcontrol:auth-user', JSON.stringify(EVE));
  }

  function expectStillSignedIn() {
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user).toEqual(EVE);
    expect(localStorage.getItem('spellcontrol:auth-user')).not.toBeNull();
  }

  /** A clean device: flush resolves, nothing pending, no push in flight. */
  function cleanDevice() {
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(0);
    vi.spyOn(sync, 'isWebPushActive').mockReturnValue(false);
  }

  it('posts a game played offline in the same wait, so it does not trigger the ask (E1125)', async () => {
    signedInAsEve();
    cleanDevice();
    const { usePlayStore } = await import('./play');
    usePlayStore.setState({ pendingResults: [{ id: 'g-1' }] as never });
    const flushGames = vi.fn(async () => {
      usePlayStore.setState({ pendingResults: [] });
    });
    usePlayStore.setState({ flushPendingResults: flushGames } as never);
    vi.spyOn(authApi, 'logout').mockResolvedValue();
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({ ok: true });
    expect(flushGames).toHaveBeenCalledTimes(1);
  });

  it('asks, naming the game, when a game played offline still could not post (E1125)', async () => {
    signedInAsEve();
    cleanDevice();
    const { usePlayStore } = await import('./play');
    usePlayStore.setState({
      pendingResults: [{ id: 'g-1' }] as never,
      flushPendingResults: vi.fn(async () => {}),
    } as never);
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(1);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({
      ok: false,
      unsynced: 1,
      games: 1,
    });
    expect(logoutSpy).not.toHaveBeenCalled();
    usePlayStore.setState({ pendingResults: [] });
  });

  it('signs out and wipes once the server confirmed it', async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(authApi, 'logout').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({ ok: true });
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().user).toBeNull();
    // A stale profile must not linger for the next account signed into this
    // session (a mid-session account switch, no page reload).
    expect(useAuth.getState().profile).toBeNull();
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
    expect(sync.flushSync).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
  });

  it('stays signed in with local data intact when the logout request fails', async () => {
    // The session cookie is httpOnly: if the server never cleared it, the next
    // /me signs this device straight back in. Showing the guest UI would lie.
    signedInAsEve();
    cleanDevice();
    vi.spyOn(authApi, 'logout').mockRejectedValue(new TypeError('Failed to fetch'));
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout();
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
    expect(result).toEqual({
      ok: false,
      error: "Couldn't sign out. Check your connection and try again.",
    });
  });

  it("passes the server's own reason through when it answers with an error", async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(authApi, 'logout').mockRejectedValue(
      Object.assign(new Error("The server isn't responding right now. Try again in a moment."), {
        status: 503,
      })
    );
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout();
    expect(result).toEqual({
      ok: false,
      error: "Couldn't sign out. The server isn't responding right now. Try again in a moment.",
    });
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
  });

  it('stops before the server call when changes are still unsaved after the flush', async () => {
    signedInAsEve();
    cleanDevice();
    // The flush's own failure is swallowed by the sync driver; the rows stay
    // counted, which is what logout reads.
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(3);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout();
    // Declining is simply not calling again: nothing was sent, nothing wiped.
    expect(stopSpy).not.toHaveBeenCalled();
    expect(logoutSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
    expect(result).toEqual({ ok: false, unsynced: 3, games: 0 });
  });

  it('counts a thrown flush as unsaved rather than wiping', async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(sync, 'flushSync').mockRejectedValue(new Error('IDB blocked'));
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(1);
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({
      ok: false,
      unsynced: 1,
      games: 0,
    });
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
  });

  it('an unreadable count asks as unknown, never as zero', async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(sync, 'countUnsavedOnDevice').mockRejectedValue(new Error('IDB blocked'));
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout();
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
    expect(result).toEqual({ ok: false, unsynced: null, games: 0 });
  });

  it('a push still in flight asks as unknown, even when the count reads zero', async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(sync, 'isWebPushActive').mockReturnValue(true);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const result = await useAuth.getState().logout();
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, unsynced: null, games: 0 });
  });

  it('stops waiting for a stalled flush after the deadline and asks', async () => {
    vi.useFakeTimers();
    try {
      signedInAsEve();
      cleanDevice();
      // A save that never finishes: a stalled connection, a bulk import draining.
      let finish!: () => void;
      vi.spyOn(sync, 'flushSync').mockImplementation(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
      const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
      let settled: unknown;
      void useAuth
        .getState()
        .logout()
        .then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(SIGN_OUT_FLUSH_WAIT_MS - 1);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      // Within the deadline the person gets a question, not a spinner.
      await vi.waitFor(() => expect(settled).toEqual({ ok: false, unsynced: null, games: 0 }));
      expect(logoutSpy).not.toHaveBeenCalled();
      expect(stopSpy).not.toHaveBeenCalled();
      expectStillSignedIn();
      finish();
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a stalled flush with rows already counted, asks with that count', async () => {
    vi.useFakeTimers();
    try {
      signedInAsEve();
      cleanDevice();
      let finish!: () => void;
      vi.spyOn(sync, 'flushSync').mockImplementation(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(4);
      let settled: unknown;
      void useAuth
        .getState()
        .logout()
        .then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(SIGN_OUT_FLUSH_WAIT_MS);
      await vi.waitFor(() => expect(settled).toEqual({ ok: false, unsynced: 4, games: 0 }));
      finish();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a count that hangs counts as unknown after the deadline, and asks', async () => {
    vi.useFakeTimers();
    try {
      signedInAsEve();
      cleanDevice();
      let finish!: (n: number) => void;
      vi.spyOn(sync, 'countUnsavedOnDevice').mockImplementation(
        () => new Promise<number>((resolve) => (finish = resolve))
      );
      const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
      let settled: unknown;
      void useAuth
        .getState()
        .logout()
        .then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(SIGN_OUT_FLUSH_WAIT_MS);
      await vi.waitFor(() => expect(settled).toEqual({ ok: false, unsynced: null, games: 0 }));
      expect(logoutSpy).not.toHaveBeenCalled();
      finish(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('after the person chose to discard, wipes only once the server confirmed', async () => {
    signedInAsEve();
    const order: string[] = [];
    const flushSpy = vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(3);
    vi.spyOn(authApi, 'logout').mockImplementation(async () => {
      order.push('server');
    });
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockImplementation(async () => {
      order.push('wipe');
    });
    await expect(useAuth.getState().logout({ discardUnsynced: true })).resolves.toEqual({
      ok: true,
    });
    expect(order).toEqual(['server', 'wipe']);
    expect(flushSpy).not.toHaveBeenCalled();
    expect(useAuth.getState().status).toBe('guest');
  });

  it('after the person chose to discard, a failed request still wipes nothing', async () => {
    signedInAsEve();
    vi.spyOn(authApi, 'logout').mockRejectedValue(new TypeError('Failed to fetch'));
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout({ discardUnsynced: true });
    expect(result.ok).toBe(false);
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
  });

  it('shows signed out when the local wipe throws after the server confirmed', async () => {
    signedInAsEve();
    cleanDevice();
    vi.spyOn(authApi, 'logout').mockResolvedValue();
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockRejectedValue(new Error('IDB blocked'));
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    await expect(useAuth.getState().logout()).resolves.toEqual({ ok: true });
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().user).toBeNull();
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    // The notice is the sync layer's (local-wipe.ts), which also takes it down
    // if the in-session retry succeeds: see lib/sync/sign-out-count.test.ts.
  });

  it('a second call while one runs shares the first instead of starting another', async () => {
    signedInAsEve();
    cleanDevice();
    let release!: () => void;
    const logoutSpy = vi
      .spyOn(authApi, 'logout')
      .mockImplementation(() => new Promise<void>((r) => (release = r)));
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const first = useAuth.getState().logout();
    const second = useAuth.getState().logout();
    await vi.waitFor(() => expect(logoutSpy).toHaveBeenCalledTimes(1));
    release();
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).toHaveBeenCalledTimes(1);
  });

  it("a discard call is never handed an earlier run's unsaved-changes answer", async () => {
    signedInAsEve();
    cleanDevice();
    let releaseFlush!: () => void;
    vi.spyOn(sync, 'flushSync').mockImplementation(
      () => new Promise<void>((r) => (releaseFlush = r))
    );
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(2);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const asking = useAuth.getState().logout();
    const discarding = useAuth.getState().logout({ discardUnsynced: true });
    await vi.waitFor(() => expect(sync.flushSync).toHaveBeenCalled());
    releaseFlush();
    await expect(asking).resolves.toEqual({ ok: false, unsynced: 2, games: 0 });
    await expect(discarding).resolves.toEqual({ ok: true });
    expect(logoutSpy).toHaveBeenCalledTimes(1);
  });
});

describe('signOut (the app-wide flow both controls share)', () => {
  const EVE = { id: 'u', username: 'eve', role: 'user' as const };

  beforeEach(() => {
    useAuth.setState({ user: EVE, status: 'authed', signOutState: { phase: 'idle' } });
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'isWebPushActive').mockReturnValue(false);
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
  });

  it('is working from the press until it settles, then idle', async () => {
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(0);
    let release!: () => void;
    vi.spyOn(authApi, 'logout').mockImplementation(() => new Promise<void>((r) => (release = r)));
    const done = useAuth.getState().signOut();
    expect(useAuth.getState().signOutState).toEqual({ phase: 'working' });
    await vi.waitFor(() => expect(authApi.logout).toHaveBeenCalled());
    release();
    await expect(done).resolves.toBe(true);
    expect(useAuth.getState().signOutState).toEqual({ phase: 'idle' });
    expect(useAuth.getState().status).toBe('guest');
  });

  it('two presses (header and Settings) run one flow and open one ask', async () => {
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(2);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const fromHeader = useAuth.getState().signOut();
    const fromSettings = useAuth.getState().signOut();
    expect(fromSettings).toBe(fromHeader);
    await vi.waitFor(() =>
      expect(useAuth.getState().signOutState).toEqual({ phase: 'asking', unsynced: 2, games: 0 })
    );
    useAuth.getState().answerSignOut(false);
    await expect(fromHeader).resolves.toBe(false);
    await expect(fromSettings).resolves.toBe(false);
    expect(sync.countUnsavedOnDevice).toHaveBeenCalledTimes(1);
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(sync.stopSyncAndWipeLocal).not.toHaveBeenCalled();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().signOutState).toEqual({ phase: 'idle' });
  });

  it('Sign out anyway runs the discard step, then signs out', async () => {
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(1);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const done = useAuth.getState().signOut();
    await vi.waitFor(() => expect(useAuth.getState().signOutState.phase).toBe('asking'));
    useAuth.getState().answerSignOut(true);
    await expect(done).resolves.toBe(true);
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(sync.flushSync).toHaveBeenCalledTimes(1);
    expect(useAuth.getState().status).toBe('guest');
  });

  it('says so in a toast when the server did not confirm, and stays signed in', async () => {
    vi.spyOn(sync, 'countUnsavedOnDevice').mockResolvedValue(0);
    vi.spyOn(authApi, 'logout').mockRejectedValue(new TypeError('Failed to fetch'));
    const show = vi.spyOn(toast, 'show');
    await expect(useAuth.getState().signOut()).resolves.toBe(false);
    // It asks for an action, so it stays until dismissed.
    expect(show).toHaveBeenCalledWith({
      message: "Couldn't sign out. Check your connection and try again.",
      tone: 'error',
      durationMs: 0,
    });
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().signOutState).toEqual({ phase: 'idle' });
  });

  it('never rejects, so a caller cannot produce an unhandled rejection', async () => {
    const realLogout = useAuth.getState().logout;
    useAuth.setState({ logout: () => Promise.reject(new Error('unexpected')) });
    try {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      const show = vi.spyOn(toast, 'show');
      await expect(useAuth.getState().signOut()).resolves.toBe(false);
      expect(show).toHaveBeenCalledWith({
        message: "Couldn't sign out. Try again.",
        tone: 'error',
        durationMs: 0,
      });
      expect(useAuth.getState().signOutState).toEqual({ phase: 'idle' });
    } finally {
      useAuth.setState({ logout: realLogout });
    }
  });
});

describe('deleteAccount', () => {
  it('signs out and wipes local state on success', async () => {
    useAuth.setState({
      user: { id: 'u', username: 'eve', role: 'user' },
      status: 'authed',
      profile: { ...EMPTY_PROFILE, displayName: 'Eve' },
    });
    const delSpy = vi.spyOn(authApi, 'deleteAccount').mockResolvedValue();
    const flushSpy = vi.spyOn(sync, 'flushSync').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const ok = await useAuth.getState().deleteAccount();
    expect(ok).toBe(true);
    expect(delSpy).toHaveBeenCalled();
    // Must NOT flush pending writes — that would re-push deleted data.
    expect(flushSpy).not.toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().user).toBeNull();
    expect(useAuth.getState().profile).toBeNull();
  });

  it('shows signed out when the local wipe throws after the server deleted it', async () => {
    useAuth.setState({ user: { id: 'u', username: 'eve', role: 'user' }, status: 'authed' });
    vi.spyOn(authApi, 'deleteAccount').mockResolvedValue();
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockRejectedValue(new Error('IDB blocked'));
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    // Resolves rather than rejecting: no unhandled rejection, no authed UI on
    // an account that no longer exists.
    await expect(useAuth.getState().deleteAccount()).resolves.toBe(true);
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().user).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('keeps the user signed in and surfaces the error when the API fails', async () => {
    useAuth.setState({ user: { id: 'u', username: 'eve', role: 'user' }, status: 'authed' });
    vi.spyOn(authApi, 'deleteAccount').mockRejectedValue(new Error('Not authenticated.'));
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const ok = await useAuth.getState().deleteAccount();
    expect(ok).toBe(false);
    expect(stopSpy).not.toHaveBeenCalled();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().error).toMatch(/not authenticated/i);
  });
});

describe('a session that ends on the server mid-session (E1125)', () => {
  const ALICE = { id: 'u1', username: 'alice', role: 'user' as const };

  it('a 401 from a sync request re-checks /me, and a confirmed 401 makes the tab a guest', async () => {
    useAuth.setState({ user: ALICE, status: 'authed' });
    localStorage.setItem('spellcontrol:auth-user', JSON.stringify(ALICE));
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    vi.spyOn(sync, 'deviceCheckpoint').mockResolvedValue('u1:stamp-1');
    const me = vi.spyOn(authApi, 'sessionIsLive').mockResolvedValue(false);
    noteSessionRejected(Object.assign(new Error('Not authenticated.'), { status: 401 }));
    await vi.waitFor(() => expect(useAuth.getState().status).toBe('guest'));
    expect(me).toHaveBeenCalledTimes(1);
    // The device as it was when the check went out, for the guest hydrate.
    expect(useAuth.getState().sessionCheckpoint).toBe('u1:stamp-1');
    expect(useAuth.getState().user).toBeNull();
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
  });

  it('a network failure or a 5xx changes nothing', async () => {
    useAuth.setState({ user: ALICE, status: 'authed' });
    const me = vi.spyOn(authApi, 'sessionIsLive').mockRejectedValue(new Error('offline'));
    noteSessionRejected(Object.assign(new Error('Server error'), { status: 502 }));
    expect(me).not.toHaveBeenCalled();
    noteSessionRejected(Object.assign(new Error('Not authenticated.'), { status: 401 }));
    await useAuth.getState().recheckSession();
    expect(useAuth.getState().status).toBe('authed');
    expect(useAuth.getState().user).toEqual(ALICE);
  });

  it('a /me that still knows the account keeps it signed in', async () => {
    useAuth.setState({ user: ALICE, status: 'authed' });
    vi.spyOn(authApi, 'sessionIsLive').mockResolvedValue(true);
    await useAuth.getState().recheckSession();
    expect(useAuth.getState().status).toBe('authed');
  });

  it('a check that never answers is bounded: a later 401 still gets through', async () => {
    useAuth.setState({ user: ALICE, status: 'authed' });
    // The timeout inside sessionIsLive rejects the hung request.
    vi.spyOn(authApi, 'sessionIsLive')
      .mockRejectedValueOnce(new Error('That took too long. Try again in a moment.'))
      .mockResolvedValueOnce(false);
    await useAuth.getState().recheckSession();
    expect(useAuth.getState().status).toBe('authed');
    await useAuth.getState().recheckSession();
    expect(useAuth.getState().status).toBe('guest');
  });
});

describe('the session check that makes a tab a guest (E1125)', () => {
  it('reads the device checkpoint before the request goes out', async () => {
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    const checkpoint = vi.spyOn(sync, 'deviceCheckpoint').mockResolvedValue('u1:stamp-1');
    const me = vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().sessionCheckpoint).toBe('u1:stamp-1');
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(me.mock.invocationCallOrder[0]);
  });

  it('never holds up boot on a slow IndexedDB: the check goes out without one', async () => {
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    vi.useFakeTimers();
    try {
      vi.spyOn(sync, 'deviceCheckpoint').mockReturnValue(pending('settled-after-the-test'));
      vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
      const boot = useAuth.getState().bootstrap();
      await vi.advanceTimersByTimeAsync(1_500);
      await boot;
      expect(useAuth.getState().status).toBe('guest');
      expect(useAuth.getState().sessionCheckpoint).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('never a blank screen while the account is held back (review of #3267)', () => {
  beforeEach(() => useAuth.setState({ status: 'guest', user: null, expiredSession: null }));

  it("markers without a lock read as 'pending' (a loader), never 'locked' with nothing to show", () => {
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    expect(guestViewOf(useAuth.getState(), null)).toBe('pending');
  });

  it('a guest hydrate that finds no lock while the owner key stays (a wipe that keeps failing) shows the not-cleared dialog', () => {
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    useAuth.getState().setSessionLock(null);
    expect(useAuth.getState().expiredSession).toMatchObject({ clearFailed: true });
    expect(guestViewOf(useAuth.getState(), null)).toBe('locked');
  });

  it('a guest hydrate that throws, or never answers, with the owner key set shows the session-ended dialog', () => {
    localStorage.setItem('spellcontrol-sync-owner', 'u1');
    useAuth.getState().guestHydrateFailed();
    expect(useAuth.getState().expiredSession).toEqual({
      unsynced: null,
      games: 0,
      clearing: false,
      clearFailed: false,
    });
    expect(guestViewOf(useAuth.getState(), null)).toBe('locked');
  });

  it("a guest's own device opens at once, and a stalled hydrate there changes nothing", () => {
    expect(guestViewOf(useAuth.getState(), null)).toBe('open');
    useAuth.getState().guestHydrateFailed();
    expect(useAuth.getState().expiredSession).toBeNull();
  });
});

describe('the session check does not wait on IndexedDB (review of #3267)', () => {
  it('sends /me at once, with the checkpoint still being read', async () => {
    vi.spyOn(sync, 'deviceCheckpoint').mockReturnValue(pending('u1:stamp'));
    const me = vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      user: { id: 'u1', username: 'alice', role: 'user' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
      profile: EMPTY_PROFILE,
    });
    const boot = useAuth.getState().bootstrap();
    await Promise.resolve();
    await Promise.resolve();
    expect(me).toHaveBeenCalledTimes(1);
    await boot;
    expect(useAuth.getState().status).toBe('authed');
  });
});

describe('the expired-session lock (E1125)', () => {
  beforeEach(() => useAuth.setState({ status: 'guest', expiredSession: null }));

  it('holds what the guest hydrate reported', () => {
    useAuth.getState().setSessionLock({ unsynced: 3, games: 0 });
    expect(useAuth.getState().expiredSession).toEqual({
      unsynced: 3,
      games: 0,
      clearing: false,
      clearFailed: false,
    });
    useAuth.getState().setSessionLock(null);
    expect(useAuth.getState().expiredSession).toBeNull();
  });

  it('Clear this device wipes, then lets the guest in', async () => {
    useAuth.getState().setSessionLock({ unsynced: 2, games: 0 });
    let finish!: () => void;
    const wipe = vi
      .spyOn(sync, 'clearLockedDevice')
      .mockImplementation(() => new Promise<boolean>((resolve) => (finish = () => resolve(true))));
    const run = useAuth.getState().clearExpiredSession();
    expect(useAuth.getState().expiredSession).toMatchObject({ unsynced: 2, clearing: true });
    // A second press while it runs starts nothing.
    void useAuth.getState().clearExpiredSession();
    expect(wipe).toHaveBeenCalledTimes(1);
    finish();
    await run;
    expect(useAuth.getState().expiredSession).toBeNull();
  });

  it('a clear that did not finish stays locked, says so, and can be retried', async () => {
    useAuth.getState().setSessionLock({ unsynced: 2, games: 0 });
    const wipe = vi.spyOn(sync, 'clearLockedDevice').mockRejectedValue(new Error('IDB blocked'));
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    await useAuth.getState().clearExpiredSession();
    expect(useAuth.getState().expiredSession).toEqual({
      unsynced: 2,
      games: 0,
      clearing: false,
      clearFailed: true,
    });
    // Clear stays on offer: a retry may finish what this one couldn't.
    await useAuth.getState().clearExpiredSession();
    expect(wipe).toHaveBeenCalledTimes(2);
  });

  it('a clear refused because another tab signed in leaves the lock for the reload', async () => {
    useAuth.getState().setSessionLock({ unsynced: 2, games: 0 });
    vi.spyOn(sync, 'clearLockedDevice').mockResolvedValue(false);
    await useAuth.getState().clearExpiredSession();
    expect(useAuth.getState().expiredSession).toMatchObject({ clearing: true });
  });

  it('signing in lifts it', async () => {
    useAuth.getState().setSessionLock({ unsynced: 2, games: 0 });
    vi.spyOn(authApi, 'login').mockResolvedValue(ALICE_USER);
    await useAuth.getState().login('alice', 'pw');
    expect(useAuth.getState().expiredSession).toBeNull();
  });
});

const ALICE_USER = { id: 'u1', username: 'alice', role: 'user' as const };

describe("a guest's own device does not wait on IndexedDB to become a guest (E1127)", () => {
  it('with no owner key, the 401 turns the tab into a guest without reading the checkpoint', async () => {
    const checkpoint = vi.spyOn(sync, 'deviceCheckpoint').mockReturnValue(pending('never'));
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
    const outcome = await Promise.race([
      useAuth
        .getState()
        .bootstrap()
        .then(() => 'guest'),
      new Promise((r) => setTimeout(() => r('waited'), 200)),
    ]);
    expect(outcome).toBe('guest');
    expect(useAuth.getState().status).toBe('guest');
    expect(checkpoint).not.toHaveBeenCalled();
  });
});

describe('toast actions do not outlive the account that made them (E1242)', () => {
  const BOB_USER = { id: 'u2', username: 'bob', role: 'user' as const };
  const labels = () => useToastsStore.getState().toasts.map((t) => t.actionLabel ?? t.message);

  beforeEach(() => {
    vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue(undefined);
    useToastsStore.setState({ toasts: [] });
    useAuth.setState({ user: ALICE_USER, status: 'authed' });
    for (const actionLabel of ['Undo', 'Make public', 'Reload']) {
      toast.show({ message: actionLabel, actionLabel, onAction: () => {} });
    }
    toast.show({ message: 'Saved.' });
  });

  it.each([
    ['session end', () => useAuth.getState().bootstrap()],
    ['account deletion', () => useAuth.getState().deleteAccount()],
    [
      'account switch',
      () => {
        vi.spyOn(authApi, 'login').mockResolvedValue(BOB_USER);
        return useAuth.getState().login('bob', 'pw');
      },
    ],
  ])('%s leaves only Reload and plain notices', async (_name, leave) => {
    vi.spyOn(authApi, 'deleteAccount').mockResolvedValue(undefined);
    await leave();
    expect(labels()).toEqual(['Reload', 'Saved.']);
  });

  it('keeps them while the same account stays', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValue(ALICE_USER);
    await useAuth.getState().login('alice', 'pw');
    expect(labels()).toHaveLength(4);
  });
});
