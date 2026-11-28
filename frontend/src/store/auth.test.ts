// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAuth } from './auth';
import * as authApi from '@/lib/account/auth-api';
import type { Profile } from '@/lib/account/auth-api';
import * as sync from '@/lib/sync';
import { hasEverVisited } from '@/lib/home/first-run';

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

  it('signs out and wipes once the server confirmed it', async () => {
    signedInAsEve();
    const flushSpy = vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(0);
    vi.spyOn(authApi, 'logout').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({ ok: true });
    expect(useAuth.getState().status).toBe('guest');
    expect(useAuth.getState().user).toBeNull();
    // A stale profile must not linger for the next account signed into this
    // session (a mid-session account switch, no page reload).
    expect(useAuth.getState().profile).toBeNull();
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
    expect(flushSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
  });

  it('stays signed in with local data intact when the logout request fails', async () => {
    // The session cookie is httpOnly: if the server never cleared it, the next
    // /me signs this device straight back in. Showing the guest UI would lie.
    signedInAsEve();
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(0);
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
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(0);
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
    // The flush's own failure is swallowed by the sync driver; the rows stay
    // counted, which is what logout reads.
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(3);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    const result = await useAuth.getState().logout();
    // Declining is simply not calling again: nothing was sent, nothing wiped.
    expect(stopSpy).not.toHaveBeenCalled();
    expect(logoutSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
    expect(result).toEqual({ ok: false, unsynced: 3 });
  });

  it('counts a thrown flush as unsaved rather than wiping', async () => {
    signedInAsEve();
    vi.spyOn(sync, 'flushSync').mockRejectedValue(new Error('IDB blocked'));
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(1);
    const stopSpy = vi.spyOn(sync, 'stopSyncAndWipeLocal').mockResolvedValue();
    await expect(useAuth.getState().logout()).resolves.toEqual({ ok: false, unsynced: 1 });
    expect(stopSpy).not.toHaveBeenCalled();
    expectStillSignedIn();
  });

  it('after the person chose to discard, wipes only once the server confirmed', async () => {
    signedInAsEve();
    const order: string[] = [];
    const flushSpy = vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(3);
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

  it('a second press while one runs shares the first instead of starting another', async () => {
    signedInAsEve();
    vi.spyOn(sync, 'flushSync').mockResolvedValue();
    vi.spyOn(sync, 'countPendingNow').mockResolvedValue(0);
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
});

describe('a sign-out the server started', () => {
  it('a 401 from /me goes to guest with no flush, no ask and no logout request', async () => {
    localStorage.setItem(
      'spellcontrol:auth-user',
      JSON.stringify({ id: 'u1', username: 'alice', role: 'user' })
    );
    useAuth.setState({ user: { id: 'u1', username: 'alice', role: 'user' }, status: 'authed' });
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(null);
    const flushSpy = vi.spyOn(sync, 'flushSync').mockResolvedValue();
    const countSpy = vi.spyOn(sync, 'countPendingNow').mockResolvedValue(5);
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue();
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().status).toBe('guest');
    expect(localStorage.getItem('spellcontrol:auth-user')).toBeNull();
    expect(flushSpy).not.toHaveBeenCalled();
    expect(countSpy).not.toHaveBeenCalled();
    expect(logoutSpy).not.toHaveBeenCalled();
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
