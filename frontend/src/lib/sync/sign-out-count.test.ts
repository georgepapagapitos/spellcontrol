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
  countUnsavedOnDevice,
  flushSync,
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
import { useToastsStore } from '@/store/toasts';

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

describe('countUnsavedOnDevice', () => {
  it("sees a row another tab left local-only, which this tab's count misses", async () => {
    // Another tab's failed write-through: a rev-0 row this tab never tracked.
    await estore.putMany('binder', [
      { id: 'b-other', data: { id: 'b-other' }, rev: 0, deletedAt: null },
    ]);
    await expect(countPendingNow()).resolves.toBe(0);
    await expect(countUnsavedOnDevice()).resolves.toBe(1);
  });

  it('does not count the rev-0 tombstone a rejected brand-new copy leaves behind', async () => {
    // The server rejects a new copy (its printing group changed elsewhere)
    // and has no row for it: serverRev 0, serverData null. The copy is gone,
    // so nothing is unsaved (review of #3265, reproduced).
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [{ kind: 'card', id: 'c-new', serverRev: 0, serverData: null }],
      cursor: 0,
    });
    await recordUpsert('card', 'c-new', { copyId: 'c-new', scryfallId: 's1' }, 'imp');
    await flushSync();
    expect(await estore.getById('card', 'c-new')).toMatchObject({ rev: 0, data: null });
    await expect(countUnsavedOnDevice()).resolves.toBe(0);
  });

  it('does not count a kind the driver never reads back or re-sends', async () => {
    await estore.putMany('game', [{ id: 'g-old', data: { id: 'g-old' }, rev: 0, deletedAt: null }]);
    await expect(countUnsavedOnDevice()).resolves.toBe(0);
  });

  it('does not count rows the server already has', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    await expect(countUnsavedOnDevice()).resolves.toBe(0);
  });
});

const noticeToasts = () =>
  useToastsStore.getState().toasts.filter((t) => /couldn't be cleared/.test(t.message));

describe('a local wipe that fails part-way', () => {
  beforeEach(() => useToastsStore.getState().clear());

  it('still runs every step and clears the in-memory stores, keeps the owner key, sets the marker', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    // Signed in, so the account's rows load (a guest hydrate would not show
    // them while an owner is set: E1125).
    await startSync('user-1');
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b-left']);
    // The FIRST step fails; every later one must still run.
    vi.spyOn(queue, 'clear').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(useCollectionStore.getState().binders).toEqual([]);
    // Second line of defense: the next account to sign in still mismatches.
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-1');
    expect(localStorage.getItem(WIPE_PENDING_KEY)).not.toBeNull();
  });

  it('writes the marker before the steps run, so a crash mid-wipe leaves it', async () => {
    let seenDuringWipe: string | null = null;
    vi.spyOn(estore, 'wipeAll').mockImplementationOnce(async () => {
      seenDuringWipe = localStorage.getItem(WIPE_PENDING_KEY);
    });
    await stopSyncAndWipeLocal();
    expect(seenDuringWipe).toBe('1');
    // All steps succeeded, so it is gone again and the owner key with it.
    expect(localStorage.getItem(WIPE_PENDING_KEY)).toBeNull();
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  it('with no way to write the marker, still wipes and keeps the owner key on failure', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    const real = localStorage;
    // A storage that refuses only the marker (full, or blocked for that key).
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => real.getItem(k),
      removeItem: (k: string) => real.removeItem(k),
      clear: () => real.clear(),
      setItem: (k: string, v: string) => {
        if (k === WIPE_PENDING_KEY) throw new Error('QuotaExceededError');
        real.setItem(k, v);
      },
    });
    try {
      vi.spyOn(queue, 'clear').mockRejectedValueOnce(new Error('IDB blocked'));
      await expect(stopSyncAndWipeLocal()).rejects.toThrow();
      expect(await estore.getById('binder', 'b-left')).toBeUndefined();
      expect(real.getItem(WIPE_PENDING_KEY)).toBeNull();
      expect(real.getItem(OWNER_KEY)).toBe('user-1');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says so in a notice that stays, and takes it down once a retry succeeds', async () => {
    await estore.putMany('binder', [LEFTOVER]);
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    expect(noticeToasts()).toHaveLength(1);
    expect(noticeToasts()[0]).toMatchObject({
      message: "This device's saved data couldn't be cleared. Changes made now won't be kept.",
      tone: 'error',
      durationMs: 0,
      actionLabel: 'Reload',
    });
    // The retry right after sign-out (the guest hydrate) succeeds: nothing to say.
    await hydrateLocal();
    expect(noticeToasts()).toHaveLength(0);
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).toBeNull();
  });

  it("a boot whose retry fails again shows nothing, keeps the notice, and leaves the guest's own state", async () => {
    await estore.putMany('binder', [LEFTOVER]);
    vi.spyOn(estore, 'wipeAll').mockRejectedValue(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    // A working cube the guest made after signing out: device state, not the
    // last account's.
    localStorage.setItem('spellcontrol-cube', '{"state":{"size":360}}');
    await hydrateLocal();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).not.toBeNull();
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(useCollectionStore.getState().hydrating).toBe(false);
    expect(localStorage.getItem('spellcontrol-cube')).toBe('{"state":{"size":360}}');
    expect(noticeToasts()).toHaveLength(1);
  });

  it('a recovered wipe clears the owner key, so guest work survives a sign-in to another account', async () => {
    vi.spyOn(estore, 'wipeAll').mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    // Guest boot: the retry succeeds.
    await hydrateLocal();
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    // The guest builds a deck (queued locally), then signs in as someone else.
    await recordUpsert('deck', 'd-guest', { id: 'd-guest', name: 'Guest deck', cards: [] });
    expect(await queue.size()).toBe(1);
    await startSync('user-2');
    const pushedIds = mockPush.mock.calls.flatMap((c) =>
      (c[0] as { upserts: Array<{ id: string }> }).upserts.map((u) => u.id)
    );
    expect(pushedIds).toContain('d-guest');
  });

  it("a recovered wipe also clears the last account's device keys", async () => {
    // A tab that closed mid-wipe: marker, owner and the account's localStorage
    // keys all still there.
    await stopSyncAndWipeLocal();
    await estore.putMany('binder', [LEFTOVER]);
    localStorage.setItem(WIPE_PENDING_KEY, '1');
    localStorage.setItem(OWNER_KEY, 'user-1');
    localStorage.setItem('spellcontrol-cube', '{"state":{"size":360}}');
    localStorage.setItem('spellcontrol:value-digest-seen', '1');
    await hydrateLocal();
    expect(await estore.getById('binder', 'b-left')).toBeUndefined();
    expect(localStorage.getItem(WIPE_PENDING_KEY)).toBeNull();
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    // The cube store re-persists its own defaults; the last working cube is gone.
    expect(localStorage.getItem('spellcontrol-cube') ?? '').not.toContain('"size":360');
    expect(localStorage.getItem('spellcontrol:value-digest-seen')).toBeNull();
    expect(useCollectionStore.getState().binders).toEqual([]);
  });

  it('shows the notice again after the person dismissed it and a later retry fails', async () => {
    vi.spyOn(estore, 'wipeAll').mockRejectedValue(new Error('IDB blocked'));
    await expect(stopSyncAndWipeLocal()).rejects.toThrow();
    const [first] = noticeToasts();
    useToastsStore.getState().dismiss(first.id);
    expect(noticeToasts()).toHaveLength(0);
    await hydrateLocal();
    expect(noticeToasts()).toHaveLength(1);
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
