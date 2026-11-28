// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What sign-out relies on in the sync layer (E1124): the count it reads before
// wiping must be fresh, must say when it can't be read, and an in-flight push
// must show; a wipe that fails part-way must still clear what it can, and the
// rest must be retried before anything is read back off the device.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import {
  _setAutoPushEnabledForTests,
  countPendingNow,
  getPendingCount,
  hydrateLocal,
  isWebPushActive,
  recordUpsert,
  startSync,
  stopSyncAndWipeLocal,
} from './';
import { pullSync, pushSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import { useCollectionStore } from '@/store/collection';

const WIPE_PENDING_KEY = 'spellcontrol-sync-wipe-pending';
const OWNER_KEY = 'spellcontrol-sync-owner';
const LEFTOVER = { id: 'b-left', data: { id: 'b-left', name: 'Theirs' }, rev: 4, deletedAt: null };

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  localStorage.clear();
  await estore.wipeAll();
  await queue.clear();
  mockPull.mockResolvedValue({ rows: [], cursor: 0, hasMore: false });
  mockPush.mockResolvedValue({ applied: [], cursor: 0 });
  await startSync('user-1');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopSyncAndWipeLocal();
  _setAutoPushEnabledForTests(true);
});

describe('countPendingNow', () => {
  it('counts a failed signed-in write the moment the push settles', async () => {
    mockPush.mockRejectedValueOnce(new Error('offline'));
    await recordUpsert('binder', 'b-1', { id: 'b-1' });
    await expect(countPendingNow()).resolves.toBe(1);
    expect(getPendingCount()).toBe(1);
  });

  it('throws when the count cannot be read, instead of returning the last number', async () => {
    vi.spyOn(queue, 'size').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(countPendingNow()).rejects.toThrow('IDB blocked');
  });
});

describe('isWebPushActive', () => {
  it('is true while a signed-in write is still on its way to the server', async () => {
    let release!: () => void;
    mockPush.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ applied: [], cursor: 0 });
        })
    );
    const write = recordUpsert('binder', 'b-2', { id: 'b-2' });
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(isWebPushActive()).toBe(true);
    // Its row is in flight, not unsynced, so the count alone reads clean.
    await expect(countPendingNow()).resolves.toBe(0);
    release();
    await write;
    expect(isWebPushActive()).toBe(false);
  });
});

describe('a local wipe that fails part-way', () => {
  it('still clears the in-memory stores and owner, sets the marker, and throws', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    await hydrateLocal();
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b-left']);
    // The FIRST step fails; every later one must still run.
    vi.spyOn(queue, 'clear').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).not.toBeNull();
  });

  it('the next boot finishes the wipe before hydrating, then clears the marker', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    await hydrateLocal();
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).toBeNull();
  });

  it('keeps the marker and shows nothing when the retry fails too', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    vi.spyOn(estore, 'wipeAll').mockRejectedValue(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    await hydrateLocal();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).not.toBeNull();
    // The previous account's row stays unread rather than shown to a guest.
    expect(useCollectionStore.getState().binders).toEqual([]);
  });

  it('a sign-in with the marker set retries the wipe through the owner-mismatch path', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    await startSync('user-2');
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).toBeNull();
    expect(useCollectionStore.getState().binders).toEqual([]);
  });
});
