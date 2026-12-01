// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState } from '@spellcontrol/game-core';

/**
 * The games waiting on a device post with the account they belong to named
 * (E1126). A stale tab for account A that fires after B signed in elsewhere
 * is refused by the server as `owner_mismatch`, and that must not be read as
 * "the server refused this game": the game stays on the device, nothing is
 * toasted, and the tab is foreign (reloading) so nothing posts from it again.
 * A game recorded as a guest still posts to the account that signs in.
 * The real game-results client and sync layer run here; `fetch` is the server.
 */
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(async () => ({ rows: [], cursor: 0, hasMore: false })),
  pushSync: vi.fn(async () => ({ applied: [], cursor: 0 })),
  clearCollectionSync: vi.fn(),
}));
vi.mock('@/lib/play/game-results-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/play/game-results-client')>();
  return {
    ...actual,
    fetchMyResults: vi.fn(async () => ({ results: [], nextCursor: null, hiddenCount: 0 })),
  };
});

import { usePlayStore } from './play';
import { useAuth } from './auth';
import { useToastsStore } from './toasts';
import { _setAutoPushEnabledForTests, startSync, stopSyncAndWipeLocal } from '@/lib/sync';
import * as estore from '@/lib/sync/entity-store';
import { _resetDeviceSessionForTests, isForeignSession } from '@/lib/sync/device-session';
import {
  _resetOwnerGuardForTests,
  installOwnerGuard,
  OwnerMismatchError,
} from '@/lib/sync/owner-header';
import { isPermanentRejection } from '@/lib/play/game-results-client';

const A = { id: 'user-a', username: 'a', role: 'user' as const };
const WAITING = { id: 'g-offline', mode: 'local', players: [] } as unknown as GameState;
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Whose cookie the browser holds. */
let session: string | null;
let posts: Array<{ owner: string | null; status: number }>;
let reload: ReturnType<typeof vi.fn<() => void>>;

function serverFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const owner = new Headers(init?.headers).get('X-SpellControl-Owner');
  const json = (status: number, body: unknown) => {
    posts.push({ owner, status });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  };
  if (!String(input).startsWith('/api/game-results')) return json(404, {});
  if (owner && owner !== session) {
    return json(412, { error: 'Another account.', code: 'owner_mismatch' });
  }
  return json(201, {
    result: {
      sessionId: 'g-offline',
      participants: [],
      hostUserId: null,
      recordedByUserId: session,
    },
  });
}

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  _resetDeviceSessionForTests(() => {});
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  await stopSyncAndWipeLocal().catch(() => {});
  localStorage.clear();
  session = null;
  posts = [];
  useToastsStore.setState({ toasts: [] });
  useAuth.setState({ status: 'guest', user: null });
  usePlayStore.setState({ pendingResults: [WAITING], history: [], hydrated: true });
  reload = vi.fn<() => void>();
  _resetDeviceSessionForTests(reload);
  vi.stubGlobal('fetch', vi.fn(serverFetch));
  _resetOwnerGuardForTests();
  installOwnerGuard();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  _setAutoPushEnabledForTests(true);
});

async function signInAs(user: typeof A) {
  session = user.id;
  useAuth.setState({ status: 'authed', user });
  await startSync(user.id);
  await settle();
  await settle();
}

describe('posting the games waiting on the device', () => {
  it('a game recorded as a guest posts to the account that signs in, naming it', async () => {
    await signInAs(A);
    expect(posts).toEqual([{ owner: 'user-a', status: 201 }]);
    expect(usePlayStore.getState().pendingResults).toEqual([]);
    expect(isForeignSession()).toBe(false);
  });

  it("a stale tab's game, refused as owner_mismatch, stays on the device and says nothing", async () => {
    await signInAs(A);
    // The game posted at sign-in; this one is recorded after, and by then the
    // browser's cookie is B's (another tab signed in) while this tab shows A.
    usePlayStore.setState({ pendingResults: [{ ...WAITING, id: 'g-late' } as GameState] });
    session = 'user-b';
    posts = [];
    await usePlayStore.getState().flushPendingResults();
    expect(posts).toEqual([{ owner: 'user-a', status: 412 }]);
    expect(usePlayStore.getState().pendingResults.map((g) => g.id)).toEqual(['g-late']);
    expect(useToastsStore.getState().toasts).toEqual([]);
    expect(isForeignSession()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    // Foreign: it never tries again.
    await usePlayStore.getState().flushPendingResults();
    expect(posts).toHaveLength(1);
  });
});

describe('what counts as a refusal of a waiting game', () => {
  it('an owner mismatch is never one, whatever else the error carries', () => {
    const err = Object.assign(new OwnerMismatchError(), { status: 412 });
    expect(isPermanentRejection(err)).toBe(false);
    // ...while a 4xx of the game's own is, and a rate limit or a hiccup is not.
    expect(isPermanentRejection(Object.assign(new Error('x'), { status: 400 }))).toBe(true);
    expect(isPermanentRejection(Object.assign(new Error('x'), { status: 412 }))).toBe(true);
    expect(isPermanentRejection(Object.assign(new Error('x'), { status: 429 }))).toBe(false);
    expect(isPermanentRejection(new Error('offline'))).toBe(false);
  });
});
