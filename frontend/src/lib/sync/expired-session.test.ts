// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A session that ends on the server (a 401 from /me) leaves the device as a
// guest while its rows still belong to the account (E1125). The guest must
// never see them. With nothing unsaved the device is wiped as at sign-out;
// with unsaved changes they are kept, locked, for that account's next
// sign-in, and a different account never receives them. A guest's own work
// (no owner on the device) is untouched.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import {
  _setAutoPushEnabledForTests,
  hydrateLocal,
  persistBindersState,
  recordUpsert,
  startSync,
  stopSyncAndWipeLocal,
} from './';
import { pullSync, pushSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import { useCollectionStore } from '@/store/collection';

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;
const OWNER_KEY = 'spellcontrol-sync-owner';

const synced = (id: string) => ({ id, data: { id }, rev: 3, deletedAt: null });
const unsaved = (id: string) => ({ id, data: { id }, rev: 0, deletedAt: null });

/** Every id sent to the server, once each (a retry may send one twice). */
function pushedIds(): string[] {
  const ids = mockPush.mock.calls.flatMap((c) =>
    (c[0] as { upserts: Array<{ id: string }> }).upserts.map((u) => u.id)
  );
  return [...new Set(ids)].sort();
}

const shownBinders = () => useCollectionStore.getState().binders.map((b) => b.id);

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  // A clean, unlocked tab: a wipe clears the device and the lock.
  await stopSyncAndWipeLocal().catch(() => {});
  localStorage.clear();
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
  it('with nothing unsaved, clears the device exactly as sign-out does', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    await expect(hydrateLocal()).resolves.toBeNull();
    expect(shownBinders()).toEqual([]);
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  it('with unsaved changes, shows none of the rows, keeps them, and says how many', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2'), unsaved('b-3')]);
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: 2 });
    expect(shownBinders()).toEqual([]);
    expect(useCollectionStore.getState().hydrating).toBe(false);
    expect((await estore.getAllLive('binder')).map((r) => r.id).sort()).toEqual([
      'b-1',
      'b-2',
      'b-3',
    ]);
    // The owner stays, so a different account signing in still wipes them.
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-a');
  });

  it("while locked, the guest's empty view deletes nothing and queues nothing", async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await hydrateLocal();
    await persistBindersState([]);
    await recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect((await estore.getAllLive('binder')).map((r) => r.id).sort()).toEqual(['b-1', 'b-2']);
    expect(await queue.size()).toBe(0);
  });

  it('signing back in to the same account saves the unsaved changes', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await hydrateLocal();
    await startSync('user-a');
    expect(pushedIds()).toEqual(['b-2']);
    expect(shownBinders().sort()).toEqual(['b-1', 'b-2']);
  });

  it('signing in to a different account sends it none of them', async () => {
    await endedSessionOf('user-a', [synced('b-1'), unsaved('b-2')]);
    await hydrateLocal();
    await startSync('user-b');
    expect(pushedIds()).toEqual([]);
    expect(shownBinders()).toEqual([]);
    expect(await estore.getAllLive('binder')).toEqual([]);
  });

  it('a count that cannot be read locks rather than wipes', async () => {
    await endedSessionOf('user-a', [synced('b-1')]);
    vi.spyOn(estore, 'countLocalOnly').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(hydrateLocal()).resolves.toEqual({ unsynced: null });
    expect(await estore.getAllLive('binder')).toHaveLength(1);
  });

  it('clearing the device deletes them, and the guest works normally after', async () => {
    await endedSessionOf('user-a', [unsaved('b-2')]);
    await hydrateLocal();
    await stopSyncAndWipeLocal();
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    await recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await queue.size()).toBe(1);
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
