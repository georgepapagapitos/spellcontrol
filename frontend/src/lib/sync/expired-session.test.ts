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
import * as resetStores from './reset-stores';
import { useToastsStore } from '@/store/toasts';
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

describe('follow-ups from the final review of #3267 (E1127)', () => {
  /** Remove every stamp copy, as on a device from before stamps. */
  function dropAllStampCopies(): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('spellcontrol-sync');
      req.onsuccess = () => {
        const db = req.result;
        const names = [...db.objectStoreNames];
        const tx = db.transaction(names, 'readwrite');
        for (const n of names) tx.objectStore(n).delete('\u0000device-session');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }

  it('(4) a sign-in during the guest hydrate: the late lock never lands on it', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    const checkpoint = await deviceCheckpoint();
    // Hold the hydrate's own read until the sign-in has finished.
    let release: (() => void) | undefined;
    const realRead = estore.readDeviceStamp;
    vi.spyOn(estore, 'readDeviceStamp').mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r));
      return realRead();
    });
    const hydrate = hydrateLocal(checkpoint);
    await vi.waitFor(() => expect(release).toBeDefined());
    await startSync('user-a');
    release!();
    await expect(hydrate).resolves.toBeNull();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    expect(shownBinders().sort()).toEqual(['b-1', 'b-2']);
    expect(useCollectionStore.getState().hydrating).toBe(false);
    // Writes are on: the signed-in tab saves.
    mockPush.mockClear();
    await recordUpsert('binder', 'b-3', { id: 'b-3' });
    expect(pushedIds()).toEqual(['b-3']);
  });

  it('(4) a sign-in while the lock is hiding the stores: they are not hidden over the rebuilt ones', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    let release: (() => void) | undefined;
    const realHide = resetStores.hideAccountStores;
    vi.spyOn(resetStores, 'hideAccountStores').mockImplementationOnce(async (current) => {
      await new Promise<void>((r) => (release = r));
      return realHide(current);
    });
    const hydrate = hydrateLocal();
    await vi.waitFor(() => expect(release).toBeDefined());
    await startSync('user-a');
    release!();
    await expect(hydrate).resolves.toBeNull();
    expect(shownBinders()).toEqual(['b-1']);
    expect(useCollectionStore.getState().hydrating).toBe(false);
  });

  it('(6) the first boot on a device from before stamps does not ask /me twice', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    await dropAllStampCopies();
    _resetDeviceSessionForTests(reload);
    const checkpoint = await deviceCheckpoint();
    await expect(hydrateLocal(checkpoint)).resolves.toEqual({ unsynced: 0, games: 0 });
  });

  it('(7) a lock marker with no owner key and no wipe owed is dropped, never a trap', async () => {
    localStorage.setItem(LOCK_KEY, '1');
    await expect(hydrateLocal()).resolves.toBeNull();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
  });

  it('(8) a rebuild that fails on signing back in stays locked over the hidden stores and says so', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    await hydrateLocal();
    vi.spyOn(estore, 'getAllLive').mockRejectedValueOnce(new Error('IDB read failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(startSync('user-a')).resolves.toBeUndefined();
    const notice = useToastsStore
      .getState()
      .toasts.find(
        (t) => t.message === "This device's saved data couldn't be loaded. Reload to try again."
      );
    expect(notice).toMatchObject({ tone: 'error', durationMs: 0, actionLabel: 'Reload' });
    // Nothing reads as loaded, and nothing writes the empty view over the device.
    expect(useCollectionStore.getState().hydrating).toBe(true);
    await persistBindersState([]);
    expect(await liveBinders()).toEqual(['b-1']);
  });

  it('(10) Clear from the dialog of a hydrate that threw (no lock yet) clears instead of reloading', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    // No hydrateLocal: it threw before it could lock.
    await expect(clearLockedDevice()).resolves.toBe(true);
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('review of #3268 (E1127)', () => {
  it('a sign-out announces before it resets the persisted stores, and again after with a new token', async () => {
    await startSync('user-a');
    const announced = () => localStorage.getItem('spellcontrol-device-session');
    const before = announced();
    let atReset: string | null = 'not reached';
    const realReset = resetStores.resetInMemoryStores;
    vi.spyOn(resetStores, 'resetInMemoryStores').mockImplementationOnce(async () => {
      atReset = announced();
      return realReset();
    });
    await stopSyncAndWipeLocal();
    // The others hear it before the reset, so they stop persisting first...
    expect(atReset).not.toBe(before);
    expect(atReset).not.toBeNull();
    // ...and a tab that read the stores before the reset hears a later one.
    expect(announced()).not.toBe(atReset);
  });

  it('a rebuild that fails keeps the lock marker, so a reload is still locked and writes nothing', async () => {
    await endedSessionOf('user-a', [synced('b-1'), synced('b-2')]);
    await hydrateLocal();
    vi.spyOn(estore, 'getAllLive').mockRejectedValueOnce(new Error('IDB read failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await startSync('user-a');
    expect(localStorage.getItem(LOCK_KEY)).not.toBeNull();
    await persistBindersState([]);
    expect(await liveBinders()).toEqual(['b-1', 'b-2']);
  });

  it('an ordinary signed-in boot whose rebuild fails writes nothing over the device either', async () => {
    await startSync('user-a');
    await estore.putMany('binder', [synced('b-1')]);
    vi.spyOn(estore, 'getAllLive').mockRejectedValueOnce(new Error('IDB read failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(startSync('user-a')).resolves.toBeUndefined();
    await persistBindersState([]);
    expect(await liveBinders()).toEqual(['b-1']);
  });
});
