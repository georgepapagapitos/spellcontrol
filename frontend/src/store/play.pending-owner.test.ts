// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState } from '@spellcontrol/game-core';

/**
 * Games played offline wait on the device and post at the next sign-in. But
 * the device may still hold the LAST account's games (an expired session's,
 * kept by its lock) when a different account signs in (E1125). Posting
 * waits until sync has settled the device on the account that signed in: a
 * different account's sign-in runs the owner-mismatch wipe first, which
 * deletes them, so they never post as, or show in, the new account's record.
 * The real sync layer runs here, on fake IndexedDB.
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
    postLocalResult: vi.fn(),
    fetchMyResults: vi.fn(async () => ({ results: [], nextCursor: null, hiddenCount: 0 })),
  };
});

import { usePlayStore } from './play';
import { useAuth } from './auth';
import { postLocalResult } from '@/lib/play/game-results-client';
import { _setAutoPushEnabledForTests, startSync, stopSyncAndWipeLocal } from '@/lib/sync';
import * as estore from '@/lib/sync/entity-store';
import { _resetDeviceSessionForTests, markForeignSession } from '@/lib/sync/device-session';
import { settledOwner, settledOwnerMayPost } from '@/lib/sync/settled-owner';
import { deckHistory } from './deck-history';

const mockPost = vi.mocked(postLocalResult);
const OWNER_KEY = 'spellcontrol-sync-owner';
const A = { id: 'user-a', username: 'a', role: 'user' as const };
const B = { id: 'user-b', username: 'b', role: 'user' as const };
const WAITING = { id: 'g-offline', mode: 'local', players: [] } as unknown as GameState;
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  _resetDeviceSessionForTests(() => {});
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  await stopSyncAndWipeLocal().catch(() => {});
  localStorage.clear();
  useAuth.setState({ status: 'guest', user: null });
  // A game recorded while signed out, waiting to post.
  usePlayStore.setState({ pendingResults: [WAITING], history: [], hydrated: true });
  mockPost.mockRejectedValue(new Error('offline'));
});

afterEach(() => {
  vi.restoreAllMocks();
  _setAutoPushEnabledForTests(true);
});

/** The sign-in as App runs it: auth first, then startSync for that account. */
async function signInAs(user: typeof A) {
  useAuth.setState({ status: 'authed', user });
  await settle();
  // Nothing may post between the sign-in and sync settling the owner.
  const postedBeforeSync = mockPost.mock.calls.length;
  await startSync(user.id);
  await settle();
  await settle();
  return postedBeforeSync;
}

describe("a sign-in on a device holding the last account's waiting games", () => {
  it('a different account: nothing posts, before sync or after, and nothing stays to show', async () => {
    localStorage.setItem(OWNER_KEY, A.id);
    const postedBeforeSync = await signInAs(B);
    expect(postedBeforeSync).toBe(0);
    expect(mockPost).not.toHaveBeenCalled();
    expect(usePlayStore.getState().pendingResults).toEqual([]);
  });

  it('the same account: they post, once', async () => {
    localStorage.setItem(OWNER_KEY, A.id);
    const postedBeforeSync = await signInAs(A);
    expect(postedBeforeSync).toBe(0);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.calls[0][0]).toMatchObject({ id: 'g-offline' });
  });

  it("a guest's own games (no owner on the device): they post to the account that signs in, once", async () => {
    const postedBeforeSync = await signInAs(A);
    expect(postedBeforeSync).toBe(0);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });
});

describe('a different account signing in while the mismatch wipe fails (security review)', () => {
  async function signInAsBWithWipeFailing(fail: () => void) {
    localStorage.setItem(OWNER_KEY, A.id);
    fail();
    useAuth.setState({ status: 'authed', user: B });
    await settle();
    await startSync(B.id).catch(() => {});
    await settle();
    await settle();
  }

  it('found foreign partway: nothing of A posts, and the device is never settled on B', async () => {
    vi.spyOn(estore, 'wipeAll').mockImplementationOnce(async () => {
      markForeignSession();
      throw new Error('[entity-store] wipe skipped: another tab owns this device now');
    });
    await signInAsBWithWipeFailing(() => {});
    expect(mockPost).not.toHaveBeenCalled();
    expect(settledOwner()).toBeNull();
  });

  it('a store that will not clear (the in-memory stores were emptied): shown as B, nothing of A posts', async () => {
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await signInAsBWithWipeFailing(() => {});
    expect(mockPost).not.toHaveBeenCalled();
    expect(usePlayStore.getState().pendingResults).toEqual([]);
    expect(settledOwner()).toBe(B.id);
    expect(settledOwnerMayPost()).toBe(false);
  });

  it('the in-memory reset itself failing: never settled, nothing of A posts', async () => {
    vi.spyOn(deckHistory, 'clear').mockImplementationOnce(() => {
      throw new Error('reset failed');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await signInAsBWithWipeFailing(() => {});
    expect(mockPost).not.toHaveBeenCalled();
    expect(settledOwner()).toBeNull();
  });
});
