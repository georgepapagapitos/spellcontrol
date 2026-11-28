// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What sign-out reads before it wipes the device (E1124): the count must be
// fresh, must say when it can't be read, and an in-flight push must show.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import {
  _setAutoPushEnabledForTests,
  countPendingNow,
  getPendingCount,
  isWebPushActive,
  recordUpsert,
  startSync,
  stopSyncAndWipeLocal,
} from './';
import { pullSync, pushSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';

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
