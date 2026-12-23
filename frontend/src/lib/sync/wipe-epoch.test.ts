// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A wipe must win over every sync step already in flight (E1124): a push that
// settles after "Sign out anyway", a conflict in its response, a persist diff
// that read IDB before the wipe. None of them may write the last account back.
// And the ordinary path, with no wipe, must keep working exactly as before.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import {
  _setAutoPushEnabledForTests,
  countPendingNow,
  getSyncState,
  hasSyncError,
  persistBindersState,
  recordDelete,
  recordUpsert,
  startSync,
  stopSyncAndWipeLocal,
} from './';
import { pullSync, pushSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import * as idbOpen from '@/lib/util/idb-open';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';
import { useConflictsStore } from '@/store/conflicts';

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;
const WIPE_PENDING_KEY = 'spellcontrol-sync-wipe-pending';
const OWNER_KEY = 'spellcontrol-sync-owner';

/** A push response the test settles by hand, after it has wiped. */
function heldPush() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  mockPush.mockImplementationOnce(
    () =>
      new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      })
  );
  return { resolve: (v: unknown) => resolve(v), reject: (e: unknown) => reject(e) };
}

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  localStorage.clear();
  await estore.wipeAll();
  await queue.clear();
  useToastsStore.getState().clear();
  useConflictsStore.getState().clear();
  mockPull.mockResolvedValue({ rows: [], cursor: 0, hasMore: false });
  mockPush.mockResolvedValue({ applied: [], cursor: 0 });
  await startSync('user-1');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopSyncAndWipeLocal().catch(() => {});
  _setAutoPushEnabledForTests(true);
});

describe('a push still in flight when the device is wiped', () => {
  it('a failed delete writes nothing back and says nothing', async () => {
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'Theirs' }, rev: 3, deletedAt: null },
    ]);
    const push = heldPush();
    const write = recordDelete('binder', 'b-1');
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalled());
    await stopSyncAndWipeLocal();
    push.reject(Object.assign(new Error('Not authenticated.'), { status: 401 }));
    await write;
    // Without the fence the pre-delete snapshot came back, rehydrated, toasted.
    expect(await estore.getById('binder', 'b-1')).toBeUndefined();
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(useToastsStore.getState().toasts).toEqual([]);
    expect(hasSyncError()).toBe(false);
  });

  it('a failed upsert is not kept as unsynced and shows no "kept on this device" toast', async () => {
    const push = heldPush();
    const write = recordUpsert('binder', 'b-2', { id: 'b-2' });
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalled());
    await stopSyncAndWipeLocal();
    push.reject(Object.assign(new Error('Not authenticated.'), { status: 401 }));
    await write;
    await expect(countPendingNow()).resolves.toBe(0);
    expect(useToastsStore.getState().toasts).toEqual([]);
    expect(hasSyncError()).toBe(false);
  });

  it("a wipe that lands during the failed push's own restore stops it before the toast", async () => {
    await estore.putMany('binder', [
      { id: 'b-3', data: { id: 'b-3', name: 'Theirs' }, rev: 3, deletedAt: null },
    ]);
    mockPush.mockRejectedValueOnce(new Error('server error'));
    // The restore's write is where the wipe lands (sign-out pressed just then).
    const realRewrite = estore.rewriteMany;
    const restore = vi.spyOn(estore, 'rewriteMany').mockImplementationOnce(async (...args) => {
      await realRewrite(...args);
      await stopSyncAndWipeLocal();
    });
    await recordDelete('binder', 'b-3');
    expect(restore).toHaveBeenCalled();
    expect(useToastsStore.getState().toasts).toEqual([]);
    expect(hasSyncError()).toBe(false);
    expect(useCollectionStore.getState().binders).toEqual([]);
  });

  it('a success that carries a conflict writes nothing', async () => {
    const push = heldPush();
    const write = recordUpsert('deck', 'd-1', { id: 'd-1', name: 'Mine', cards: [] });
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalled());
    await stopSyncAndWipeLocal();
    push.resolve({
      applied: [{ kind: 'binder', id: 'b-x', rev: 5, deletedAt: null }],
      conflicts: [
        {
          kind: 'deck',
          id: 'd-1',
          serverRev: 6,
          serverData: { id: 'd-1', name: 'Theirs', cards: [] },
        },
      ],
      cursor: 6,
    });
    await write;
    expect(await estore.getById('deck', 'd-1')).toBeUndefined();
    expect(useDecksStore.getState().decks).toEqual([]);
    expect(useConflictsStore.getState().queue).toEqual([]);
    expect(useToastsStore.getState().toasts).toEqual([]);
  });
});

describe('a persist diff still running when the device is wiped', () => {
  it('writes nothing and sends nothing once it resumes', async () => {
    let release!: (rows: estore.StoredRow[]) => void;
    vi.spyOn(estore, 'getAllLive').mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve))
    );
    const persist = persistBindersState([{ id: 'b-new' }]);
    await vi.waitFor(() => expect(estore.getAllLive).toHaveBeenCalled());
    await stopSyncAndWipeLocal();
    release([]);
    await persist;
    expect(await estore.getById('binder', 'b-new')).toBeUndefined();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('the ordinary path, with no wipe', () => {
  it('still stamps the server rev onto a pushed row', async () => {
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-ok', rev: 7, deletedAt: null }],
      cursor: 7,
    });
    await recordUpsert('binder', 'b-ok', { id: 'b-ok' });
    expect(await estore.getById('binder', 'b-ok')).toMatchObject({ rev: 7, syncedRev: 7 });
  });

  it('still reverts a failed delete and says so', async () => {
    await estore.putMany('binder', [
      { id: 'b-keep', data: { id: 'b-keep' }, rev: 2, deletedAt: null },
    ]);
    mockPush.mockRejectedValueOnce(new Error('server error'));
    await recordDelete('binder', 'b-keep');
    expect(await estore.getById('binder', 'b-keep')).toMatchObject({ rev: 2 });
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toContain(
      "Couldn't save that change. Try again."
    );
  });
});

describe('a sign-in whose wipe of the last account fails', () => {
  it('settles on the sync error instead of loading forever, and adopts nothing', async () => {
    await stopSyncAndWipeLocal();
    // The last account's rows, and an owner key that names them.
    await estore.putMany('binder', [
      { id: 'b-left', data: { id: 'b-left' }, rev: 4, deletedAt: null },
    ]);
    localStorage.setItem(OWNER_KEY, 'user-1');
    vi.spyOn(estore, 'wipeAll').mockRejectedValue(new Error('IDB blocked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(startSync('user-2')).rejects.toThrow();
    expect(getSyncState()).not.toBe('syncing');
    expect(hasSyncError()).toBe(true);
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(useCollectionStore.getState().hydrating).toBe(false);
    // The old owner stays, so the next start tries the wipe again.
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-1');
    expect(localStorage.getItem(WIPE_PENDING_KEY)).not.toBeNull();
  });

  it('a database that failed to open once opens on the next try', async () => {
    estore._resetDbPromiseForTests();
    vi.spyOn(idbOpen, 'openWithoutBfcache').mockRejectedValueOnce(new Error('open blocked'));
    await expect(estore.getAllLive('binder')).rejects.toThrow('open blocked');
    // Cached, the rejection would fail every call for the rest of the session.
    await expect(estore.getAllLive('binder')).resolves.toEqual([]);
  });
});
