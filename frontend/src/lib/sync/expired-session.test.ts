// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A session that ends on the server (a 401 from /me) leaves the device as a
// guest while its rows still belong to the account (E1125). Sessions last a
// fixed 30 days, so every device gets here, and it must lose nothing: the
// rows, the device's own data (value history, the games waiting to post) and
// the owner all stay, none of it shows to the guest, nothing is written, and
// the same account signing back in gets everything back. Only "Clear this
// device" or a different account's sign-in deletes. A guest's own device (no
// owner) is untouched.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import {
  _setAutoPushEnabledForTests,
  clearLockedDevice,
  countUnsavedOnDevice,
  deviceCheckpoint,
  hydrateLocal,
  persistBindersState,
  recordUpsert,
  startSync,
  stopSyncAndWipeLocal,
} from './';
import { pullSync, pushSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import { _resetDeviceSessionForTests, markForeignSession } from './device-session';
import { setApplyingServer } from './applying-server';
import { getValueHistory, recordValueSnapshot } from '@/lib/collection/value-history';
import { useCollectionStore } from '@/store/collection';
import { useCubeStore } from '@/store/cube';
import { usePlayStore } from '@/store/play';
import type { GameState } from '@spellcontrol/game-core';

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;
const OWNER_KEY = 'spellcontrol-sync-owner';
const LOCK_KEY = 'spellcontrol-session-locked';

const synced = (id: string) => ({ id, data: { id }, rev: 3, deletedAt: null });
const unsaved = (id: string) => ({ id, data: { id }, rev: 0, deletedAt: null });
const PENDING_GAME = { id: 'g-offline', mode: 'local' } as unknown as GameState;

/** Every id sent to the server, once each (a retry may send one twice). */
function pushedIds(): string[] {
  const ids = mockPush.mock.calls.flatMap((c) =>
    (c[0] as { upserts: Array<{ id: string }> }).upserts.map((u) => u.id)
  );
  return [...new Set(ids)].sort();
}

const shownBinders = () => useCollectionStore.getState().binders.map((b) => b.id);
const liveBinders = async () => (await estore.getAllLive('binder')).map((r) => r.id).sort();
let reload: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  reload = vi.fn<() => void>();
  _resetDeviceSessionForTests(reload);
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  // A clean, unlocked tab: a wipe clears the device and the lock.
  await stopSyncAndWipeLocal().catch(() => {});
  localStorage.clear();
  usePlayStore.setState({ pendingResults: [] });
  mockPull.mockResolvedValue({ rows: [], cursor: 0, hasMore: false });
  mockPush.mockResolvedValue({ applied: [], cursor: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
  _setAutoPushEnabledForTests(true);
});

/** The device as A left it when the server ended A's session. */
async function endedSessionOf(user: string, rows: estore.StoredRow[]): Promise<void> {
  await estore.putMany('binder', rows);
  localStorage.setItem(OWNER_KEY, user);
}

describe('a guest boot on a device whose session ended on the server', () => {
  it('with nothing unsaved, still deletes nothing: it locks, keeps everything, shows nothing', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: 0, games: 0 });
    expect(shownBinders()).toEqual([]);
    // Not loaded, never "loaded and empty": nothing that waits for the
    // collection may diff this empty view against the device.
    expect(useCollectionStore.getState().hydrating).toBe(true);
    expect(await liveBinders()).toEqual(['b-1']);
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-a');
    expect(localStorage.getItem(LOCK_KEY)).not.toBeNull();
  });

  it('with unsaved changes, says how many', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2'), unsaved('b-3')]);
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: 2, games: 0 });
    expect(await liveBinders()).toEqual(['b-1', 'b-2', 'b-3']);
  });

  it('counts a game waiting to post as unsaved, and says it is a game', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    usePlayStore.setState({ pendingResults: [PENDING_GAME] });
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: 1, games: 1 });
  });

  it("keeps the device's own data, and the same account signing back in gets everything back", async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await recordValueSnapshot(120, Date.UTC(2026, 10, 1));
    usePlayStore.setState({ pendingResults: [PENDING_GAME] });
    const playBefore = localStorage.getItem('mtg-play');
    // The account's cube, synced and on screen before the session ended.
    await estore.putMany('cube', [synced('cube-1')]);
    setApplyingServer(true);
    useCubeStore.setState({ saved: [{ id: 'cube-1' }] } as never);
    setApplyingServer(false);
    await hydrateLocal();
    // Hidden, never overwritten: the play store's persisted copy is untouched.
    expect(useCubeStore.getState().saved).toEqual([]);
    expect(localStorage.getItem('mtg-play')).toBe(playBefore);
    expect(usePlayStore.getState().pendingResults).toEqual([PENDING_GAME]);
    await startSync('user-a');
    expect(pushedIds()).toEqual(['b-2']);
    expect(shownBinders().sort()).toEqual(['b-1', 'b-2']);
    expect(useCubeStore.getState().saved.map((c) => c.id)).toEqual(['cube-1']);
    expect(usePlayStore.getState().pendingResults).toEqual([PENDING_GAME]);
    expect(await getValueHistory()).toHaveLength(1);
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
  });

  it("while locked, the guest's empty view deletes nothing and queues nothing", async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await hydrateLocal();
    await persistBindersState([]);
    await recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await liveBinders()).toEqual(['b-1', 'b-2']);
    expect(await queue.size()).toBe(0);
  });

  it('signing in to a different account sends it none of them', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await hydrateLocal();
    await startSync('user-b');
    expect(pushedIds()).toEqual([]);
    expect(shownBinders()).toEqual([]);
    expect(await estore.getAllLive('binder')).toEqual([]);
  });

  it('an unchanged checkpoint locks as usual', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    await expect(hydrateLocal(await deviceCheckpoint())).resolves.toEqual({
      unsynced: 0,
      games: 0,
    });
  });

  it('a count that cannot be read still locks', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    vi.spyOn(estore, 'countLocalOnly').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: null, games: 0 });
    expect(await estore.getAllLive('binder')).toHaveLength(1);
  });

  it('a check sent before another tab signed the device in asks again instead of locking', async () => {
    // This tab's /me went out while the device had no owner; another tab
    // signed in (and adopted the guest's rows) before the 401 came back.
    const checkpoint = await deviceCheckpoint();
    await endedSessionOf('user-a', [unsaved('b-guest')]);
    await expect(hydrateLocal(checkpoint)).resolves.toBe('recheck');
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    expect(await liveBinders()).toEqual(['b-guest']);
  });

  it('Clear this device deletes them, and the guest works normally after', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    await hydrateLocal();
    await expect(clearLockedDevice()).resolves.toBe(true);
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    await recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await queue.size()).toBe(1);
  });

  it('Clear this device works off the lock in memory when the marker could not be written', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    await hydrateLocal();
    // localStorage refused the marker (full): the tab still knows it locked.
    localStorage.removeItem(LOCK_KEY);
    await expect(clearLockedDevice()).resolves.toBe(true);
    expect(await liveBinders()).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('the same tab signing back in after a lock (review of #3267)', () => {
  it('no write diffs the hidden empty view against the device before the stores are rebuilt', async () => {
    await endedSessionOf('user-a', [synced('b-1'), synced('b-2'), unsaved('b-3')]);
    await hydrateLocal();
    // The sign-in starts; its rebuild of the stores is still reading (slow
    // on a big collection).
    let release: (() => void) | undefined;
    let binderReads = 0;
    const realGetAllLive = estore.getAllLive;
    vi.spyOn(estore, 'getAllLive').mockImplementation(async (kind) => {
      if (kind === 'binder' && binderReads++ === 0) {
        await new Promise<void>((r) => (release = r));
      }
      return realGetAllLive(kind);
    });
    const signIn = startSync('user-a');
    await vi.waitFor(() => expect(release).toBeDefined());
    // Anything that writes now (a card add, the trade sweep) sees empty stores.
    expect(useCollectionStore.getState().hydrating).toBe(true);
    await persistBindersState([{ id: 'b-new' }]);
    release!();
    await signIn;
    expect(await liveBinders()).toEqual(['b-1', 'b-2', 'b-3']);
    const deleted = mockPush.mock.calls.flatMap((c) =>
      (c[0] as { deletions: Array<{ id: string }> }).deletions.map((d) => d.id)
    );
    expect(deleted).toEqual([]);
    expect(shownBinders().sort()).toEqual(['b-1', 'b-2', 'b-3']);
    expect(useCollectionStore.getState().hydrating).toBe(false);
  });
});

describe('a clear that did not finish, then Reload (review of #3267)', () => {
  it('the retry on the next load clears the lock marker with the rest, so the guest app shows', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    await hydrateLocal();
    // Clear this device failed part-way: the marker that owes a wipe is set,
    // the owner and the lock marker are still there.
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(clearLockedDevice()).rejects.toThrow();
    expect(localStorage.getItem(LOCK_KEY)).not.toBeNull();
    // Reload: the guest hydrate retries the wipe first, and it succeeds.
    await expect(hydrateLocal()).resolves.toBeNull();
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    expect(await estore.getAllLive('binder')).toEqual([]);
  });

  it('a clear that finds another tab took the device over partway reports reloading, not failure', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    await hydrateLocal();
    vi.spyOn(estore, 'wipeAll').mockImplementationOnce(async () => {
      markForeignSession();
      throw new Error('[entity-store] wipe skipped: another tab owns this device now');
    });
    await expect(clearLockedDevice()).resolves.toBe(false);
    expect(await liveBinders()).toEqual(['b-2']);
  });
});

describe('sign-out counts the games waiting to post (E1125)', () => {
  it('as unsaved, so the ask names them before the wipe drops them', async () => {
    await startSync('user-a');
    usePlayStore.setState({ pendingResults: [PENDING_GAME] });
    await expect(countUnsavedOnDevice()).resolves.toBe(1);
  });
});

describe("a guest's own device (no owner)", () => {
  it('shows its rows and keeps its queued work for the sign-in', async () => {
    await hydrateLocal();
    await recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    await expect(hydrateLocal()).resolves.toBeNull();
    expect(shownBinders()).toEqual(['b-guest']);
    expect(await queue.size()).toBe(1);
    await startSync('user-a');
    expect(pushedIds()).toEqual(['b-guest']);
  });
});
