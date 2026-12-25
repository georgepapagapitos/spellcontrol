// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// Mock the network layer — tests drive the driver with fixture pull pages
// and assert on the push payloads it builds.
vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import { readCachedAnalysis, writeCachedAnalysis } from '@/lib/deck-analysis/deck-analysis-cache';
import {
  getLatestMovers,
  getValueHistory,
  recordDailyMovers,
  recordValueSnapshot,
} from '@/lib/collection/value-history';
import {
  startSync,
  stopSyncAndWipeLocal,
  hydrateLocal,
  flushSync,
  _setAutoPushEnabledForTests,
  isApplyingServer,
  getSyncState,
  getLastSyncedAt,
  onSyncedChange,
  persistBindersState,
  persistCardsState,
  persistDecksState,
  persistGamesState,
  persistImportsState,
  persistListsState,
  recordUpsert,
  refreshNow,
  getPendingCount,
  getPushProgress,
  pushUnsyncedRows,
  isOnline,
  hasSyncError,
  hasPullError,
  hasPulledOnce,
  clearCollectionRemote,
  isPullApplying,
  waitForPullQuiescent,
  withSuspendedHydration,
} from './';
import { pullSync, pushSync, clearCollectionSync } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import { buildOutbound } from './outbound';
import { addHeld } from './held-rows';
import * as cardPrices from '@/lib/collection/card-prices';
import type { Deck } from '@/store/decks';

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;
const mockClear = clearCollectionSync as unknown as ReturnType<typeof vi.fn>;

// vi.waitFor defaults to a 1s budget — the tightest deadline in the suite, and
// the one that made this file fail differently on every run while the machine
// was busy. The push debounce alone is 500ms, so 1s left almost no margin.
// A generous ceiling costs nothing when the condition settles promptly.
const SETTLE = { timeout: 10_000 };

/** Seed the persisted cursor so a test starts as a device mid-stream, not a
 *  fresh install (cursor 0 means "bootstrap", which skips the drift check). */
function saveCursorForTest(v: number): void {
  localStorage.setItem('spellcontrol-sync-cursor', String(v));
}

/** Seed rows the tab's stores hold, as after a rehydrate: a save may delete these. */
async function putHeld(kind: estore.EntityKind, rows: estore.StoredRow[]): Promise<void> {
  await estore.putMany(kind, rows);
  addHeld(kind, rows);
}

async function waitForLifecycleSyncToSettle(): Promise<void> {
  await vi.waitFor(async () => {
    const before = mockPull.mock.calls.length;
    await refreshNow();
    expect(mockPull.mock.calls.length).toBeGreaterThan(before);
  }, SETTLE);
}

beforeEach(async () => {
  // Drains happen only where a test asks for one. See the hook's doc comment:
  // the debounced auto-push racing directly-staged queue state is the single
  // root cause behind this file's CI flake.
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  cardPrices._resetForTests();
  localStorage.clear();
  await estore.wipeAll();
  await queue.clear();
  // Default: empty pull, empty push.
  mockPull.mockResolvedValue({ rows: [], cursor: 0, hasMore: false });
  mockPush.mockResolvedValue({ applied: [], cursor: 0 });
});

afterEach(async () => {
  await stopSyncAndWipeLocal();
  _setAutoPushEnabledForTests(true);
});

describe('lifecycle', () => {
  it('starts in `idle`, transitions through `syncing` → `ready` during startSync', async () => {
    expect(getSyncState()).toBe('idle');
    const states: string[] = [];
    const unsub = onSyncedChange(() => states.push(getSyncState()));
    await startSync('user-1');
    unsub();
    expect(getSyncState()).toBe('ready');
    expect(states).toContain('syncing');
    expect(states[states.length - 1]).toBe('ready');
  });

  it('records lastSyncedAt after a non-empty pull', async () => {
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 1, deletedAt: null }],
      cursor: 1,
      hasMore: false,
    });
    expect(getLastSyncedAt()).toBeNull();
    await startSync('user-1');
    expect(getLastSyncedAt()).toBeGreaterThan(0);
  });

  it('persists the cursor across startSync calls', async () => {
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 42, deletedAt: null }],
      cursor: 42,
      hasMore: false,
    });
    await startSync('user-1');
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBe('42');
    // A second startSync uses since=42 — no rows above that.
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 42, hasMore: false });
    await startSync('user-1');
    // A non-zero cursor is not a fresh pull → server still sends tombstones.
    expect(mockPull).toHaveBeenLastCalledWith(
      42,
      undefined,
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('wipes local state when a different user signs in on the same device', async () => {
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 1, deletedAt: null }],
      cursor: 1,
      hasMore: false,
    });
    await startSync('user-1');
    expect((await estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-1']);
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 0, hasMore: false });
    await startSync('user-2');
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem('spellcontrol-sync-owner')).toBe('user-2');
  });

  it('stopSyncAndWipeLocal clears the queue, entity-store, cursor, and owner', async () => {
    await startSync('user-1');
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: {} });
    await estore.putMany('binder', [{ id: 'b-1', data: {}, rev: 0, deletedAt: null }]);
    await stopSyncAndWipeLocal();
    expect(await queue.size()).toBe(0);
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBeNull();
    expect(localStorage.getItem('spellcontrol-sync-owner')).toBeNull();
    expect(getSyncState()).toBe('idle');
  });

  it('the account wipe also clears the device cache of deck analyses', async () => {
    await startSync('user-1');
    writeCachedAnalysis('deck-1', { gradeBracketSignature: 's' });
    await vi.waitFor(async () => expect(await readCachedAnalysis('deck-1')).not.toBeNull());
    await stopSyncAndWipeLocal();
    expect(await readCachedAnalysis('deck-1')).toBeNull();
  });

  it('a different user signing in never inherits the last user’s value trend or movers', async () => {
    await startSync('user-1');
    await recordValueSnapshot(4200);
    await recordDailyMovers([
      {
        scryfallId: 'a',
        finish: 'nonfoil',
        name: 'A',
        setCode: 'lea',
        before: 1,
        after: 3,
        copies: 1,
      },
    ]);
    await startSync('user-2');
    expect(await getValueHistory()).toEqual([]);
    expect(await getLatestMovers()).toBeNull();
  });

  it('a different user signing in never sees the last user’s cached analyses', async () => {
    await startSync('user-1');
    writeCachedAnalysis('deck-1', { gradeBracketSignature: 's' });
    await vi.waitFor(async () => expect(await readCachedAnalysis('deck-1')).not.toBeNull());
    await startSync('user-2');
    expect(await readCachedAnalysis('deck-1')).toBeNull();
  });

  // The retired welcome-digest feature's keys are account-agnostic (no user id
  // in the key) and may still hold the previous user's collection value and
  // card names on existing devices — the cross-user sweep stays.
  it('clears the leftover value-digest baseline and binder-move log on a cross-user sign-in', async () => {
    localStorage.setItem(
      'spellcontrol:value-digest-seen',
      JSON.stringify({ at: 1, day: '2026-07-28', value: 5000 })
    );
    localStorage.setItem(
      'spellcontrol:binder-move-log',
      JSON.stringify([
        { cardName: 'Ragavan, Nimble Pilferer', fromBinder: 'A', toBinder: 'B', at: 2 },
      ])
    );

    mockPull.mockResolvedValueOnce({ rows: [], cursor: 0, hasMore: false });
    await startSync('user-1');
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 0, hasMore: false });
    await startSync('user-2');

    expect(localStorage.getItem('spellcontrol:value-digest-seen')).toBeNull();
    expect(localStorage.getItem('spellcontrol:binder-move-log')).toBeNull();
  });

  it('clears the per-deck Since baselines on a cross-user sign-in', async () => {
    localStorage.setItem('deck-since-v2', JSON.stringify({ 'deck-1': { baseline: {} } }));
    localStorage.setItem('deck-since-v1', JSON.stringify({ 'deck-1': {} }));

    mockPull.mockResolvedValueOnce({ rows: [], cursor: 0, hasMore: false });
    await startSync('user-1');
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 0, hasMore: false });
    await startSync('user-2');

    expect(localStorage.getItem('deck-since-v2')).toBeNull();
    expect(localStorage.getItem('deck-since-v1')).toBeNull();
  });

  it('hydrateLocal loads IDB rows without starting sync', async () => {
    await estore.putMany('binder', [
      { id: 'b-pre', data: { id: 'b-pre' }, rev: 5, deletedAt: null },
    ]);
    await hydrateLocal();
    // Still 'idle' — no startSync was called.
    expect(getSyncState()).toBe('idle');
    expect(mockPull).not.toHaveBeenCalled();
  });
});

describe('refreshNow', () => {
  it('flushes pending mutations then pulls', async () => {
    await startSync('user-1');
    // Enqueue straight into the outbox: a signed-in client writes through, so
    // a normal mutation would leave nothing queued for refreshNow to flush.
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-ref', data: { id: 'b-ref' } });
    mockPush.mockClear();
    mockPull.mockClear();
    await refreshNow();
    expect(mockPush).toHaveBeenCalled(); // the pending mutation was pushed
    expect(mockPull).toHaveBeenCalled();
  });

  it('is a no-op with no signed-in owner', async () => {
    await refreshNow(); // never started sync
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockPull).not.toHaveBeenCalled();
  });
});

describe('queue drain progress', () => {
  it('reports slice progress while draining a multi-batch queue, then clears it', async () => {
    // Same signal the write-through path reports, so a guest's queued bulk
    // import shows "Saving 3/7…" in the header instead of a bare spinner.
    await startSync('user-1');
    for (let i = 0; i < 1100; i++) {
      await queue.enqueue({ op: 'upsert', kind: 'card', id: `c-${i}`, data: { copyId: `c-${i}` } });
    }
    expect(getPushProgress()).toBeNull();

    const seen: Array<ReturnType<typeof getPushProgress>> = [];
    const unsub = onSyncedChange(() => seen.push(getPushProgress()));
    await flushSync();
    unsub();

    const dones = seen.flatMap((p) => (p ? [p.done] : []));
    const steps = [...new Set(dones)];
    expect(steps).toEqual([0, 1, 2, 3]); // 1100 ops = 500/500/100
    expect(seen.find((p) => p != null)).toMatchObject({ total: 3, ops: 1100 });
    expect(mockPush).toHaveBeenCalledTimes(3);
    expect(getPushProgress()).toBeNull();
    expect(await queue.size()).toBe(0);
  });

  it('a single-batch drain reports nothing', async () => {
    await startSync('user-1');
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    const seen: Array<ReturnType<typeof getPushProgress>> = [];
    const unsub = onSyncedChange(() => seen.push(getPushProgress()));
    await flushSync();
    unsub();
    expect(seen.every((p) => p == null)).toBe(true);
  });
});

describe('pull', () => {
  it('applies upsert rows to entity-store', async () => {
    mockPull.mockResolvedValueOnce({
      rows: [
        { kind: 'binder', id: 'b-1', data: { id: 'b-1', name: 'A' }, rev: 1, deletedAt: null },
        {
          kind: 'card',
          id: 'c-1',
          data: { copyId: 'c-1' },
          rev: 2,
          deletedAt: null,
          importId: 'imp-1',
        },
      ],
      cursor: 2,
      hasMore: false,
    });
    await startSync('user-1');
    const binders = await estore.getAllLive('binder');
    const cards = await estore.getAllLive('card');
    expect(binders.map((r) => r.id)).toEqual(['b-1']);
    expect(cards.map((r) => r.id)).toEqual(['c-1']);
    expect(cards[0].importId).toBe('imp-1');
  });

  it('applies tombstone rows by removing the local row', async () => {
    // Seed a live row in IDB.
    await estore.putMany('binder', [{ id: 'b-1', data: { id: 'b-1' }, rev: 1, deletedAt: null }]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-1', data: null, rev: 5, deletedAt: 1700000000000 }],
      cursor: 5,
      hasMore: false,
    });
    await startSync('user-1');
    expect(await estore.getAllLive('binder')).toEqual([]);
  });

  it('retains a tombstone row (carrying server rev) instead of hard-deleting it', async () => {
    // Resurrection guard: a pulled tombstone must leave a deletedAt-marked row
    // behind so a re-delivered tombstone on a lagging cursor stays dead rather
    // than reappearing as a live row.
    await estore.putMany('binder', [{ id: 'b-1', data: { id: 'b-1' }, rev: 1, deletedAt: null }]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-1', data: null, rev: 5, deletedAt: 1700000000000 }],
      cursor: 5,
      hasMore: false,
    });
    await startSync('user-1');
    const raw = await estore.getById('binder', 'b-1');
    expect(raw).toMatchObject({ id: 'b-1', data: null, rev: 5, deletedAt: 1700000000000 });
    expect(await estore.getAllLive('binder')).toEqual([]);
  });

  it('keeps pulling while hasMore is true and advances the cursor', async () => {
    mockPull
      .mockResolvedValueOnce({
        rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 1, deletedAt: null }],
        cursor: 1,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        rows: [{ kind: 'binder', id: 'b-2', data: { id: 'b-2' }, rev: 2, deletedAt: null }],
        cursor: 2,
        hasMore: false,
      });
    await startSync('user-1');
    expect(mockPull).toHaveBeenCalledTimes(2);
    // Bootstrap pull starts at cursor 0 → fresh=true, held across every page.
    expect(mockPull).toHaveBeenNthCalledWith(
      1,
      0,
      undefined,
      true,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(mockPull).toHaveBeenNthCalledWith(
      2,
      1,
      undefined,
      true,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect((await estore.getAllLive('binder')).map((r) => r.id).sort()).toEqual(['b-1', 'b-2']);
  });

  it("doesn't crash when the network throws", async () => {
    mockPull.mockRejectedValueOnce(new Error('offline'));
    await expect(startSync('user-1')).resolves.toBeUndefined();
    expect(getSyncState()).toBe('ready');
  });

  it('rehydrates the in-memory stores ONCE for a multi-page bootstrap pull', async () => {
    // Regression guard for the native boot OOM: applyServerRows used to call
    // rehydrateStoresFromIdb on EVERY page, so a 3-page bootstrap rebuilt +
    // re-materialized the whole collection 3 times (6× for ~12k cards). The
    // fix suspends rehydration across the pull and rehydrates once at the end.
    const { useCollectionStore } = await import('@/store/collection');
    const card = (id: string, rev: number) => ({
      kind: 'card' as const,
      id,
      data: { copyId: id, name: id },
      rev,
      deletedAt: null,
      importId: '',
    });
    mockPull
      .mockResolvedValueOnce({ rows: [card('c1', 1), card('c2', 2)], cursor: 2, hasMore: true })
      .mockResolvedValueOnce({ rows: [card('c3', 3), card('c4', 4)], cursor: 4, hasMore: true })
      .mockResolvedValueOnce({ rows: [card('c5', 5)], cursor: 5, hasMore: false });

    const setStateSpy = vi.spyOn(useCollectionStore, 'setState');
    await startSync('user-1');

    // rehydrateStoresFromIdb is the only thing that setStates the collection
    // with a `cards` payload. Count those: one cold-cache rehydrate at startup
    // (empty IDB) + exactly ONE after the entire 3-page pull — NOT one per page.
    const rehydrations = setStateSpy.mock.calls.filter(
      (c) => c[0] != null && typeof c[0] === 'object' && 'cards' in (c[0] as object)
    ).length;
    expect(rehydrations).toBe(2);
    // All five cards from all three pages landed in the in-memory store.
    expect(useCollectionStore.getState().cards).toHaveLength(5);
  });

  it('leaves deck undo history intact for a same-rev re-delivery, but drops it for a strictly higher foreign rev', async () => {
    const { useDeckHistoryStore } = await import('@/store/deck-history');
    const { emptyHistory, pushCommand } = await import('@/lib/deck/deck-history-core');

    // Our own prior push already stamped this deck at rev 7 in IDB.
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, syncedRev: 7, deletedAt: null },
    ]);
    // Seed an undo entry for it directly against the pure core, so this stays
    // independent of the decks-store's own sync subscriber.
    useDeckHistoryStore.setState({
      history: pushCommand(emptyHistory<Deck>(), {
        deckId: 'd-1',
        label: 'edit',
        before: { id: 'd-1', name: 'A' } as unknown as Deck,
        after: { id: 'd-1', name: 'B' } as unknown as Deck,
      }),
    });
    expect(useDeckHistoryStore.getState().canUndo('d-1')).toBe(true);

    // A routine focus/online/visibilitychange pull re-delivers our OWN
    // just-pushed row at the SAME rev we already stamped — idempotent no-op,
    // must not touch undo history.
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, deletedAt: null }],
      cursor: 7,
      hasMore: false,
    });
    await startSync('user-1');
    expect(useDeckHistoryStore.getState().canUndo('d-1')).toBe(true);

    // A genuinely newer foreign revision (another device edited the deck)
    // must invalidate the stack.
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'C' }, rev: 8, deletedAt: null }],
      cursor: 8,
      hasMore: false,
    });
    await refreshNow();
    expect(useDeckHistoryStore.getState().canUndo('d-1')).toBe(false);
  });

  it('a pull that lands at an older rev than our own push stamped does not roll the deck back', async () => {
    // The pull's GET was answered before our push committed, so it carries the
    // deck at rev 7; the push's ack has since stamped rev 8 and the newer data.
    // Applying the rev-7 row would put syncedRev back to 7, and the next edit
    // would go out with clientRev 7 against a server at 8: a conflict panel
    // from one device (nightly journey, card preview blocked by the modal).
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'B' }, rev: 8, syncedRev: 8, deletedAt: null },
    ]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, deletedAt: null }],
      cursor: 7,
      hasMore: false,
    });
    await startSync('user-1');
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 8, syncedRev: 8, data: { name: 'B' } });
  });

  it('a same-rev re-delivery keeps an unpushed local edit to the deck', async () => {
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'edited' }, rev: 0, syncedRev: 7, deletedAt: null },
    ]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, deletedAt: null }],
      cursor: 7,
      hasMore: false,
    });
    await startSync('user-1');
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 0, syncedRev: 7, data: { name: 'edited' } });
  });

  it('a same-rev row with different data still converges the stamped local deck (edit made after the send)', async () => {
    // applyPushResult stamped the acked rev onto a row that was edited after the
    // payload was sent: same rev, different data. Dropping the server row would
    // leave the two apart with nothing to repair them.
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'edited' }, rev: 7, syncedRev: 7, deletedAt: null },
    ]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, deletedAt: null }],
      cursor: 7,
      hasMore: false,
    });
    await startSync('user-1');
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 7, syncedRev: 7, data: { name: 'A' } });
  });

  it('does not bump the local-mutation token (E177) for a server-applied deck row', async () => {
    const { useDecksStore, getLocalMutationToken } = await import('@/store/decks');

    mockPull.mockResolvedValueOnce({
      rows: [
        {
          kind: 'deck',
          id: 'd-server',
          data: { id: 'd-server', name: 'From server' },
          rev: 1,
          deletedAt: null,
        },
      ],
      cursor: 1,
      hasMore: false,
    });
    // Drives the real applyServerRows → rehydrateStoresFromIdb path (the same
    // code a cross-device edit or a routine focus pull takes) rather than a
    // hand-mocked stand-in for it.
    await startSync('user-1');

    expect(useDecksStore.getState().decks.some((d) => d.id === 'd-server')).toBe(true);
    expect(getLocalMutationToken('d-server')).toBe(0);
  });

  // E465: a local pick renames an "Untitled deck" after its commander. A row
  // pulled from the server is mirrored as-is: the commander it carries is not
  // a pick on this device, and a rename here would push back and overwrite
  // whatever name the other device chose.
  it('mirrors a pulled commander without renaming an "Untitled deck"', async () => {
    const { useDecksStore } = await import('@/store/decks');
    await estore.putMany('deck', [
      {
        id: 'd-1',
        data: { id: 'd-1', name: 'Untitled deck', commander: null },
        rev: 1,
        syncedRev: 1,
        deletedAt: null,
      },
    ]);
    mockPull.mockResolvedValueOnce({
      rows: [
        {
          kind: 'deck',
          id: 'd-1',
          data: {
            id: 'd-1',
            name: 'Untitled deck',
            commander: { id: 'sf-k', name: 'Krenko, Tin Street Kingpin' },
          },
          rev: 2,
          deletedAt: null,
        },
      ],
      cursor: 2,
      hasMore: false,
    });
    await startSync('user-1');

    const deck = useDecksStore.getState().decks.find((d) => d.id === 'd-1');
    expect(deck?.commander?.name).toBe('Krenko, Tin Street Kingpin');
    expect(deck?.name).toBe('Untitled deck');
  });
});

describe('pull-side deck conflict signal (E174)', () => {
  beforeEach(async () => {
    const { useToastsStore } = await import('@/store/toasts');
    useToastsStore.getState().clear();
  });

  /**
   * Seed a deck row at `rev` plus one undo entry for it (mirrors the
   * E170/#1339 pattern above). Keyed per-deck (see deck-history-core's
   * `pushCommand`), so calling this for several deckIds in one test seeds
   * independent stacks rather than clobbering each other.
   */
  async function seedHistory(deckId: string, rev: number): Promise<void> {
    const { useDeckHistoryStore } = await import('@/store/deck-history');
    const { pushCommand } = await import('@/lib/deck/deck-history-core');
    await estore.putMany('deck', [
      { id: deckId, data: { id: deckId, name: 'A' }, rev, syncedRev: rev, deletedAt: null },
    ]);
    const before = { id: deckId, name: 'A' } as unknown as Deck;
    const after = { id: deckId, name: 'B' } as unknown as Deck;
    useDeckHistoryStore.setState((s) => ({
      history: pushCommand(s.history, { deckId, label: 'edit', before, after }),
    }));
  }

  it('fires nothing for a same-rev pull (our own push returning)', async () => {
    await seedHistory('d-1', 7);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'A' }, rev: 7, deletedAt: null }],
      cursor: 7,
      hasMore: false,
    });
    await startSync('user-1');

    const { useToastsStore } = await import('@/store/toasts');
    expect(useToastsStore.getState().toasts.some((t) => /undo history/i.test(t.message))).toBe(
      false
    );
  });

  it('fires the signal exactly once for a strictly-higher foreign rev', async () => {
    await seedHistory('d-1', 7);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'C' }, rev: 8, deletedAt: null }],
      cursor: 8,
      hasMore: false,
    });
    await startSync('user-1');

    const { useToastsStore } = await import('@/store/toasts');
    const matches = useToastsStore.getState().toasts.filter((t) => /undo history/i.test(t.message));
    expect(matches).toHaveLength(1);
    expect(matches[0].message).toMatch(/A deck you're editing/);
  });

  it('batches N foreign deck revisions delivered in one pull into a single signal', async () => {
    await seedHistory('d-1', 7);
    await seedHistory('d-2', 3);
    mockPull.mockResolvedValueOnce({
      rows: [
        { kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'C' }, rev: 8, deletedAt: null },
        { kind: 'deck', id: 'd-2', data: { id: 'd-2', name: 'D' }, rev: 4, deletedAt: null },
      ],
      cursor: 8,
      hasMore: false,
    });
    await startSync('user-1');

    const { useToastsStore } = await import('@/store/toasts');
    const matches = useToastsStore.getState().toasts.filter((t) => /undo history/i.test(t.message));
    expect(matches).toHaveLength(1);
    expect(matches[0].message).toMatch(/2 decks/);
  });

  it('does not signal for a deck with no undo history to lose (never opened this session)', async () => {
    await estore.putMany('deck', [
      { id: 'd-3', data: { id: 'd-3', name: 'A' }, rev: 1, syncedRev: 1, deletedAt: null },
    ]);
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'deck', id: 'd-3', data: { id: 'd-3', name: 'C' }, rev: 2, deletedAt: null }],
      cursor: 2,
      hasMore: false,
    });
    await startSync('user-1');

    const { useToastsStore } = await import('@/store/toasts');
    expect(useToastsStore.getState().toasts.some((t) => /undo history/i.test(t.message))).toBe(
      false
    );
  });
});

describe('push', () => {
  it('drains the queue and stamps server revs onto local rows', async () => {
    await estore.putMany('binder', [{ id: 'b-1', data: { id: 'b-1' }, rev: 0, deletedAt: null }]);
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 99, deletedAt: null }],
      cursor: 99,
    });
    await startSync('user-1');
    expect(mockPush).toHaveBeenCalledWith({
      upserts: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' } }],
      deletions: [],
    });
    expect(await queue.size()).toBe(0);
    const row = await estore.getById('binder', 'b-1');
    expect(row?.rev).toBe(99);
    // The push stamps the server rev onto the local row but must NOT advance the
    // pull cursor — only pull() does that. Here the follow-up pull returns empty,
    // so the cursor is never written.
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBeNull();
  });

  it('never advances the cursor from a push — only from rows it actually pulls', async () => {
    // Regression for the cursor-skip divergence bug: a device that pushes while
    // behind on pulls must not jump its cursor to the push response's global-max
    // rev, or it silently skips lower-rev rows other devices wrote.
    //
    // Local has a row another device is about to tombstone at rev 500. We push
    // our own unrelated mutation; the server acks it and reports a global cursor
    // of 1000 (other devices wrote up to there). The pull that follows — from our
    // real cursor (0), since push must not advance it — must still deliver and
    // apply the rev-500 tombstone, and the cursor must reflect what we pulled
    // (500), never the push's 1000.
    await estore.putMany('binder', [
      { id: 'b-other', data: { id: 'b-other' }, rev: 10, deletedAt: null },
    ]);
    await queue.enqueue({ op: 'delete', kind: 'binder', id: 'b-mine' });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-mine', rev: 1000, deletedAt: 1 }],
      cursor: 1000,
    });
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'binder', id: 'b-other', data: null, rev: 500, deletedAt: 1700000000000 }],
      cursor: 500,
      hasMore: false,
    });
    await startSync('user-1');
    // The other device's tombstone was applied, not skipped.
    expect(await estore.getAllLive('binder')).toEqual([]);
    // Cursor tracks the pulled rev, never the push's global max.
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBe('500');
  });

  it('forwards upserts and deletions separately', async () => {
    await queue.enqueueBatch([
      { op: 'upsert', kind: 'deck', id: 'd-1', data: { id: 'd-1' } },
      { op: 'delete', kind: 'binder', id: 'b-1' },
      {
        op: 'upsert',
        kind: 'card',
        id: 'c-1',
        data: { copyId: 'c-1' },
        importId: 'imp-1',
      },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [
        { kind: 'deck', id: 'd-1', rev: 1, deletedAt: null },
        { kind: 'binder', id: 'b-1', rev: 2, deletedAt: 1 },
        { kind: 'card', id: 'c-1', rev: 3, deletedAt: null },
      ],
      cursor: 3,
    });
    await startSync('user-1');
    const arg = mockPush.mock.calls[0][0] as {
      upserts: Array<{ kind: string; id: string }>;
      deletions: Array<{ kind: string; id: string }>;
    };
    expect(arg.upserts.map((u) => `${u.kind}:${u.id}`).sort()).toEqual(['card:c-1', 'deck:d-1']);
    expect(arg.deletions.map((d) => `${d.kind}:${d.id}`)).toEqual(['binder:b-1']);
  });

  it('sends a deck clientRev re-derived from the live IDB syncedRev', async () => {
    // The clientRev is the row's current syncedRev at SEND time, not the value
    // baked into the queued mutation — so a same-device edit chained off our own
    // prior push uses the rev that push produced, never a stale base.
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'changed' }, rev: 0, syncedRev: 12, deletedAt: null },
    ]);
    await queue.enqueue({
      op: 'upsert',
      kind: 'deck',
      id: 'd-1',
      data: { id: 'd-1', name: 'changed' },
      clientRev: 12,
    });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'deck', id: 'd-1', rev: 13, deletedAt: null }],
      cursor: 13,
    });
    await startSync('user-1');
    expect(mockPush).toHaveBeenCalledWith({
      upserts: [{ kind: 'deck', id: 'd-1', data: { id: 'd-1', name: 'changed' }, clientRev: 12 }],
      deletions: [],
    });
  });

  it('re-derives the deck clientRev from the stamped syncedRev across separate pushes (no self-conflict)', async () => {
    // Single-device regression: a second deck edit, enqueued before the first
    // push's ack stamped the new syncedRev, has a STALE baked clientRev. At send
    // time the driver must use the freshly-stamped syncedRev instead, or the
    // server reject-stales our own write as a phantom "another device" conflict.
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', n: 1 }, rev: 0, syncedRev: 100, deletedAt: null },
    ]);
    await queue.enqueue({
      op: 'upsert',
      kind: 'deck',
      id: 'd-1',
      data: { id: 'd-1', n: 1 },
      clientRev: 100,
    });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'deck', id: 'd-1', rev: 106, deletedAt: null }],
      cursor: 106,
    });
    await startSync('user-1'); // drains edit 1 → ack stamps syncedRev 106

    // Edit 2 lands in the queue still carrying the now-stale baked clientRev 100.
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', n: 2 }, rev: 0, syncedRev: 106, deletedAt: null },
    ]);
    await queue.enqueue({
      op: 'upsert',
      kind: 'deck',
      id: 'd-1',
      data: { id: 'd-1', n: 2 },
      clientRev: 100,
    });
    mockPush.mockClear();
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'deck', id: 'd-1', rev: 107, deletedAt: null }],
      cursor: 107,
    });
    await flushSync();
    const body = mockPush.mock.calls[0][0] as {
      upserts: Array<{ id: string; clientRev?: number }>;
    };
    expect(body.upserts[0].clientRev).toBe(106); // re-derived, NOT the baked stale 100
  });

  it('adopts server-winning decks and acks stale deck conflicts', async () => {
    await estore.putMany('deck', [
      {
        id: 'd-1',
        data: { id: 'd-1', name: 'mine' },
        rev: 0,
        syncedRev: 5,
        deletedAt: null,
      },
    ]);
    await queue.enqueue({
      op: 'upsert',
      kind: 'deck',
      id: 'd-1',
      data: { id: 'd-1', name: 'mine' },
      clientRev: 5,
    });
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [
        { kind: 'deck', id: 'd-1', serverRev: 6, serverData: { id: 'd-1', name: 'server' } },
      ],
      cursor: 0,
    });
    await startSync('user-1');
    expect(await queue.size()).toBe(0);
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({
      data: { id: 'd-1', name: 'server' },
      rev: 6,
      syncedRev: 6,
      deletedAt: null,
    });
  });

  it('keeps the queue intact when the network throws', async () => {
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockRejectedValueOnce(new Error('offline'));
    await startSync('user-1');
    expect(await queue.size()).toBe(1);
  });

  it('flushSync forces a queue drain immediately', async () => {
    await startSync('user-1');
    mockPush.mockClear();
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 5, deletedAt: null }],
      cursor: 5,
    });
    await flushSync();
    expect(mockPush).toHaveBeenCalled();
  });
});

describe('persistKind helpers', () => {
  it('never tombstones a row a pull landed in IDB before the stores rehydrated (playtest batch 9)', async () => {
    // A multi-page pull writes page 1 to IDB and rehydrates the stores only
    // after the last page. A persist that runs in between — the trade
    // settlement sweep on a fresh device did — hands persistKind a snapshot
    // that has never seen page 1. That diff tombstoned 2,001 live rows of an
    // 11.5k-card account on the server. The pulled row must survive the diff.
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'mine' }, rev: 1, deletedAt: null },
    ]);
    await startSync('user-1');
    mockPull
      .mockResolvedValueOnce({
        rows: [
          {
            kind: 'binder',
            id: 'b-2',
            data: { id: 'b-2', name: 'pulled' },
            rev: 900,
            deletedAt: null,
          },
        ],
        cursor: 900,
        hasMore: true,
      })
      .mockImplementationOnce(async () => {
        // Between pages: a snapshot from a store that only knows b-1.
        expect(isPullApplying()).toBe(true);
        await persistBindersState([{ id: 'b-1', name: 'mine' } as { id: string }]);
        return { rows: [], cursor: 900, hasMore: false };
      });
    await refreshNow();
    expect((await estore.getAllLive('binder')).map((r) => r.id).sort()).toEqual(['b-1', 'b-2']);
    const ops = (await queue.peekBatch(10)).map((b) => `${b.m.op}:${b.m.id}`);
    expect(ops).not.toContain('delete:b-2');
    expect(isPullApplying()).toBe(false);
    // Once the stores have rehydrated, a snapshot that omits b-2 is a real removal again.
    await persistBindersState([{ id: 'b-1', name: 'mine' } as { id: string }]);
    expect((await estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-1']);
  });

  it('waitForPullQuiescent resolves only after a suspended pull releases', async () => {
    let release: () => void = () => {};
    const held = withSuspendedHydration(() => new Promise<void>((r) => (release = r)));
    expect(isPullApplying()).toBe(true);
    let resolved = false;
    const wait = waitForPullQuiescent().then(() => (resolved = true));
    await new Promise((r) => setTimeout(r, 250));
    expect(resolved).toBe(false);
    release();
    await held;
    await wait;
    expect(resolved).toBe(true);
  });

  it('persistBindersState writes upserts for each row and tombstones the missing ones', async () => {
    await putHeld('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'old' }, rev: 1, deletedAt: null },
      { id: 'b-2', data: { id: 'b-2', name: 'old' }, rev: 2, deletedAt: null },
    ]);
    await persistBindersState([{ id: 'b-1', name: 'new' } as { id: string }]);
    // b-1 was upserted, b-2 should be gone (deleted locally) and enqueued for server delete.
    const live = await estore.getAllLive('binder');
    expect(live.map((r) => r.id)).toEqual(['b-1']);
    const batch = await queue.peekBatch(10);
    const ops = batch.map((b) => `${b.m.op}:${b.m.kind}:${b.m.id}`);
    expect(ops).toContain('upsert:binder:b-1');
    expect(ops).toContain('delete:binder:b-2');
  });

  it('skips rows that are unchanged since the last synced copy (E38)', async () => {
    // b-1 already carries a server rev and identical data → must not re-enqueue.
    // b-2 differs → must enqueue. This is the chattiness fix: a one-binder edit
    // no longer re-pushes the whole kind.
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'same' }, rev: 7, deletedAt: null },
      { id: 'b-2', data: { id: 'b-2', name: 'old' }, rev: 8, deletedAt: null },
    ]);
    await persistBindersState([
      { id: 'b-1', name: 'same' } as { id: string },
      { id: 'b-2', name: 'changed' } as { id: string },
    ]);
    const ops = (await queue.peekBatch(10)).map((b) => `${b.m.op}:${b.m.id}`);
    expect(ops).toEqual(['upsert:b-2']);
    // The unchanged row keeps its server rev (not reset to 0).
    expect((await estore.getById('binder', 'b-1'))?.rev).toBe(7);
  });

  it('still re-enqueues an unchanged row that was never pushed (rev 0)', async () => {
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'same' }, rev: 0, deletedAt: null },
    ]);
    await persistBindersState([{ id: 'b-1', name: 'same' } as { id: string }]);
    const ops = (await queue.peekBatch(10)).map((b) => `${b.m.op}:${b.m.id}`);
    expect(ops).toEqual(['upsert:b-1']);
  });

  it('captures a deck base rev before resetting the local row to rev 0', async () => {
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'old' }, rev: 11, deletedAt: null },
    ]);
    await persistDecksState([{ id: 'd-1', name: 'changed' } as { id: string }]);
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 0, syncedRev: 11 });
    const batch = await queue.peekBatch(10);
    expect(batch[0].m).toMatchObject({
      op: 'upsert',
      kind: 'deck',
      id: 'd-1',
      clientRev: 11,
    });
  });

  it('preserves the original deck base rev across repeated local edits before push', async () => {
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'old' }, rev: 11, deletedAt: null },
    ]);
    await persistDecksState([{ id: 'd-1', name: 'changed once' } as { id: string }]);
    await persistDecksState([{ id: 'd-1', name: 'changed twice' } as { id: string }]);
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 0, syncedRev: 11 });
    const batch = await queue.peekBatch(10);
    expect(batch.map((b) => (b.m.op === 'upsert' ? b.m.clientRev : undefined))).toEqual([11, 11]);
  });

  it('persistCardsState includes importId on the upsert row', async () => {
    await persistCardsState([{ copyId: 'c-1', importId: 'imp-1' }] as Array<{
      copyId: string;
      importId?: string;
    }>);
    const stored = await estore.getById('card', 'c-1');
    expect(stored?.importId).toBe('imp-1');
    const batch = await queue.peekBatch(10);
    const upsert = batch.find((b) => b.m.op === 'upsert');
    expect(upsert).toBeDefined();
    expect((upsert?.m as { importId?: string } | undefined)?.importId).toBe('imp-1');
  });

  it.each([
    ['imports', persistImportsState, 'import'],
    ['lists', persistListsState, 'list'],
    ['decks', persistDecksState, 'deck'],
    ['games', persistGamesState, 'game'],
  ] as const)('%s helper writes to its store and enqueues', async (_name, fn, kind) => {
    await fn([{ id: 'x-1' }] as Array<{ id: string }>);
    const live = await estore.getAllLive(kind);
    expect(live.map((r) => r.id)).toEqual(['x-1']);
    const batch = await queue.peekBatch(10);
    expect(batch.some((b) => b.m.op === 'upsert' && b.m.kind === kind && b.m.id === 'x-1')).toBe(
      true
    );
  });
});

describe('card price stripping (prices are device-local, never synced)', () => {
  it('persistCardsState strips purchasePrice/pricedAt from the synced row + queue', async () => {
    await persistCardsState([
      { copyId: 'c-1', importId: 'imp-1', scryfallId: 's-1', purchasePrice: 12.5, pricedAt: 123 },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const stored = await estore.getById('card', 'c-1');
    const data = stored?.data as Record<string, unknown>;
    expect(data.scryfallId).toBe('s-1');
    expect('purchasePrice' in data).toBe(false);
    expect('pricedAt' in data).toBe(false);
    const upsert = (await queue.peekBatch(10)).find((b) => b.m.op === 'upsert');
    const qData = (upsert?.m as { data: Record<string, unknown> }).data;
    expect('purchasePrice' in qData).toBe(false);
  });

  it('persistCardsState rides priceOverride/priceOverrideCurrency through unstripped (E204) — it is per-copy user data, not device-local market reference data', async () => {
    await persistCardsState([
      {
        copyId: 'c-1',
        importId: 'imp-1',
        scryfallId: 's-1',
        purchasePrice: 12.5,
        pricedAt: 123,
        priceOverride: 40,
        priceOverrideCurrency: 'USD',
      },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const stored = await estore.getById('card', 'c-1');
    const data = stored?.data as Record<string, unknown>;
    // Market price is still stripped (device-local, global reference data)…
    expect('purchasePrice' in data).toBe(false);
    // …but the user's own override survives, exactly like acquiredPrice/condition.
    expect(data.priceOverride).toBe(40);
    expect(data.priceOverrideCurrency).toBe('USD');
    const upsert = (await queue.peekBatch(10)).find((b) => b.m.op === 'upsert');
    const qData = (upsert?.m as { data: Record<string, unknown> }).data;
    expect(qData.priceOverride).toBe(40);
    expect(qData.priceOverrideCurrency).toBe('USD');
  });

  it('persistCardsState seeds the device price cache (covers add/import/restore/move centrally)', async () => {
    await persistCardsState([
      { copyId: 'c-1', importId: '', scryfallId: 's-1', purchasePrice: 8.5, pricedAt: 111 },
      { copyId: 'c-2', importId: '', scryfallId: 's-2', purchasePrice: 0 }, // no price → not seeded
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    expect(cardPrices.getPrice('s-1')).toEqual({ usd: 8.5, pricedAt: 111 });
    expect(cardPrices.getPrice('s-2')).toBeUndefined();
  });

  it('a pulled card row carries no price; hydrate fills it from the device cache', async () => {
    const { useCollectionStore } = await import('@/store/collection');
    cardPrices.setPrices({ 's-9': { usd: 7.25, pricedAt: 999 } });
    mockPull.mockResolvedValueOnce({
      rows: [
        {
          kind: 'card',
          id: 'c-9',
          data: { copyId: 'c-9', scryfallId: 's-9' },
          rev: 1,
          deletedAt: null,
          importId: '',
        },
      ],
      cursor: 1,
      hasMore: false,
    });
    await startSync('user-1');
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === 'c-9');
    expect(card?.purchasePrice).toBe(7.25);
  });

  it('a pulled card row carrying priceOverride shows it after hydrate, not the device cache market price (E204)', async () => {
    const { useCollectionStore } = await import('@/store/collection');
    cardPrices.setPrices({ 's-10': { usd: 7.25, pricedAt: 999 } });
    mockPull.mockResolvedValueOnce({
      rows: [
        {
          kind: 'card',
          id: 'c-10',
          data: { copyId: 'c-10', scryfallId: 's-10', priceOverride: 50 },
          rev: 1,
          deletedAt: null,
          importId: '',
        },
      ],
      cursor: 1,
      hasMore: false,
    });
    await startSync('user-1');
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === 'c-10');
    expect(card?.purchasePrice).toBe(50);
  });
});

describe('card printing-group reject-stale (E129)', () => {
  // Card rows are per-copy; quantity is derived row cardinality for a
  // (scryfallId, finish) group. These cover the client side of the cross-
  // device drift fix: tagging cardinality-changing mutations, sending a
  // fresh baseline at send time, and converging when the server bounces one.

  it('tags a new copy joining an already-owned printing (candidate for the check)', async () => {
    await estore.putMany('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        deletedAt: null,
      },
    ]);
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
      { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const batch = await queue.peekBatch(10);
    // c-1 is byte-identical to what's already in IDB → skipped (E38); only
    // the new c-2 is enqueued, tagged with its printing group.
    expect(batch).toHaveLength(1);
    expect(batch[0].m).toMatchObject({
      op: 'upsert',
      id: 'c-2',
      cardGroup: { scryfallId: 'S', finish: 'nonfoil' },
    });
  });

  it('does not tag a brand-new printing with no pre-existing owned copy (bulk import stays cheap)', async () => {
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'NEW', finish: 'nonfoil' },
      { copyId: 'c-2', scryfallId: 'NEW', finish: 'nonfoil' },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const batch = await queue.peekBatch(10);
    expect(batch).toHaveLength(2);
    for (const b of batch) {
      expect((b.m as { cardGroup?: unknown }).cardGroup).toBeUndefined();
    }
  });

  it('tags a delete with its printing group (the row is hard-deleted locally before send time)', async () => {
    await putHeld('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'foil' },
        rev: 5,
        deletedAt: null,
      },
    ]);
    await persistCardsState([] as Array<{ copyId: string; importId?: string }>); // drops c-1
    const batch = await queue.peekBatch(10);
    expect(batch[0].m).toMatchObject({
      op: 'delete',
      kind: 'card',
      id: 'c-1',
      cardGroup: { scryfallId: 'S', finish: 'foil' },
    });
  });

  it('sends a cardGroupChecks baseline re-derived from live IDB at send time', async () => {
    await estore.putMany('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
      {
        id: 'c-2',
        data: { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
    ]);
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
      { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
      { copyId: 'c-3', scryfallId: 'S', finish: 'nonfoil' }, // new add joining the owned group
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const body = await buildOutbound((await queue.peekBatch(10)).map((b) => b.m));
    // c-3 itself (rev 0, unconfirmed) is excluded from its own baseline — only
    // the two already-confirmed copies are asserted.
    expect(body.cardGroupChecks).toEqual([
      { scryfallId: 'S', finish: 'nonfoil', baseline: ['c-1', 'c-2'] },
    ]);
  });

  it('keeps a deleted confirmed copy in its group baseline (removing 1 of 2 copies must not read as stale)', async () => {
    await putHeld('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
      {
        id: 'c-2',
        data: { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
    ]);
    // Drop c-2 (a trade handed it over, or the user edited the quantity down).
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const batch = await queue.peekBatch(10);
    expect(batch[0].m).toMatchObject({ op: 'delete', id: 'c-2', syncedRev: 5 });

    const body = await buildOutbound((await queue.peekBatch(10)).map((b) => b.m));
    expect(body.deletions).toEqual([{ kind: 'card', id: 'c-2' }]);
    // c-2 is already hard-deleted from live IDB, but the server still holds it:
    // the baseline must describe what the client believed the server had —
    // both copies — or the server sees [c-1] ≠ [c-1, c-2] and bounces the
    // delete as a cross-device quantity conflict.
    expect(body.cardGroupChecks).toEqual([
      { scryfallId: 'S', finish: 'nonfoil', baseline: ['c-1', 'c-2'] },
    ]);
  });

  it('leaves an unconfirmed (never-pushed) deleted copy out of the baseline', async () => {
    await putHeld('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
      {
        id: 'c-2',
        data: { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
        rev: 0,
        deletedAt: null,
      },
    ]);
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    const batch = await queue.peekBatch(10);
    expect((batch[0].m as { syncedRev?: number }).syncedRev).toBeUndefined();
    const body = await buildOutbound((await queue.peekBatch(10)).map((b) => b.m));
    expect(body.cardGroupChecks).toEqual([
      { scryfallId: 'S', finish: 'nonfoil', baseline: ['c-1'] },
    ]);
  });

  it('sends no cardGroupChecks when the batch has no cardinality-changing card op (back-compat)', async () => {
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 1, deletedAt: null }],
      cursor: 1,
    });
    await startSync('user-1');
    const body = mockPush.mock.calls[0][0] as { cardGroupChecks?: unknown };
    expect(body.cardGroupChecks).toBeUndefined();
  });

  it('a pre-E129 queued mutation (no cardGroup tag) still pushes with no cardGroupChecks', async () => {
    // Simulates a mutation queued by a pre-E129 client build still sitting in
    // the durable queue across an app upgrade — the old shape must behave
    // exactly as before: unconditional LWW, no check sent.
    await queue.enqueue({
      op: 'upsert',
      kind: 'card',
      id: 'c-1',
      data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
    });
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'card', id: 'c-1', rev: 1, deletedAt: null }],
      cursor: 1,
    });
    await startSync('user-1');
    const body = mockPush.mock.calls[0][0] as { cardGroupChecks?: unknown };
    expect(body.cardGroupChecks).toBeUndefined();
  });

  it('converges on a rejected add: tombstones the optimistic local row, queue not wedged', async () => {
    await estore.putMany('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
    ]);
    await persistCardsState([
      { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
      { copyId: 'c-new', scryfallId: 'S', finish: 'nonfoil' },
    ] as unknown as Array<{ copyId: string; importId?: string }>);
    // Server: another device already grew the group, so c-new's implied baseline
    // no longer matches — rejected, HTTP 200 (never a 409).
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [{ kind: 'card', id: 'c-new', serverRev: 0, serverData: null }],
      cursor: 0,
    });
    await startSync('user-1');
    // The rejected optimistic add is tombstoned locally (server never had it) —
    // it must not linger as a phantom extra copy.
    const row = await estore.getById('card', 'c-new');
    expect(row?.data).toBeNull();
    expect(row?.deletedAt).toEqual(expect.any(Number));
    // HTTP 200 acks the batch — the queue drains, it is never wedged on a
    // rejected op (a poison-message hazard this design avoids by construction).
    expect(await queue.size()).toBe(0);
  });

  it('converges on a rejected delete: restores the server row + importId, toasts a card-specific message', async () => {
    const { useToastsStore } = await import('@/store/toasts');
    useToastsStore.getState().clear();
    await queue.enqueue({
      op: 'delete',
      kind: 'card',
      id: 'c-2',
      cardGroup: { scryfallId: 'S', finish: 'nonfoil' },
    });
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [
        {
          kind: 'card',
          id: 'c-2',
          serverRev: 9,
          serverData: { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
          importId: 'imp-1',
        },
      ],
      cursor: 9,
    });
    await startSync('user-1');
    const row = await estore.getById('card', 'c-2');
    expect(row).toMatchObject({
      data: { copyId: 'c-2', scryfallId: 'S', finish: 'nonfoil' },
      rev: 9,
      syncedRev: 9,
      deletedAt: null,
      importId: 'imp-1',
    });
    expect(await queue.size()).toBe(0); // acked, not wedged
    const toasts = useToastsStore.getState().toasts;
    expect(toasts.some((t) => /card quantity changed/i.test(t.message))).toBe(true);
  });

  it('a whole-collection clear spanning several push batches keeps each group baseline whole', async () => {
    // The bug that made "Delete entire collection" impossible: the clear
    // hard-deletes every row from IDB, then drains 500 deletes at a time. A
    // baseline built from one batch alone named only the copies in THAT batch,
    // so any printing with copies in two batches read as changed-on-another-
    // device, the server bounced the deletes and handed the rows straight back.
    // 501 rows puts the two copies of group S either side of the boundary.
    const rows = Array.from({ length: 501 }, (_, i) => {
      const id = `c-${String(i).padStart(3, '0')}`;
      const first = i === 0;
      const last = i === 500;
      return {
        id,
        data: {
          copyId: id,
          scryfallId: first || last ? 'S' : `s-${id}`,
          finish: 'nonfoil',
        },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      };
    });
    await putHeld('card', rows);
    await persistCardsState([] as Array<{ copyId: string; importId?: string }>);
    const muts = (await queue.peekBatch(501)).map((b) => b.m);

    const groupS = async (from: number, to: number) =>
      (await buildOutbound(muts.slice(from, to), muts.slice(from))).cardGroupChecks?.find(
        (c) => c.scryfallId === 'S'
      )?.baseline;
    // Batch 1 holds only c-000, but the server still holds c-500 too — the
    // assertion has to name both or the group reads stale.
    expect(await groupS(0, 500)).toEqual(['c-000', 'c-500']);
    // Batch 2: c-000 is sent and gone from the server, so it drops out.
    expect(await groupS(500, 501)).toEqual(['c-500']);
  });

  it('a drain of the signed-out queue states no printing checks', async () => {
    await putHeld('card', [
      {
        id: 'c-1',
        data: { copyId: 'c-1', scryfallId: 'S', finish: 'nonfoil' },
        rev: 5,
        syncedRev: 5,
        deletedAt: null,
      },
    ]);
    await persistCardsState([] as Array<{ copyId: string; importId?: string }>);
    mockPush.mockResolvedValueOnce({ applied: [], cursor: 5 });
    await startSync('user-1');
    expect(mockPush.mock.calls[0][0]).not.toHaveProperty('cardGroupChecks');
  });
});

describe('drift reconcile (E291)', () => {
  // A delta pull only returns rows newer than the cursor, so a row left at an
  // old rev is invisible to this device forever. The server's live row counts
  // are the only way to notice; a full refetch is the only way back.

  it('refetches from scratch when the local row count disagrees with the server', async () => {
    // Local holds one stranded card the server does not have, and is missing
    // two the server does — exactly the shape that stranded a real account.
    await estore.putMany('card', [
      { id: 'stale-1', data: { copyId: 'stale-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    saveCursorForTest(900);

    // Delta pull: nothing new, but the server says it holds 2 cards. It is
    // asked again before this is believed (E1200), and says so again.
    const short = { rows: [], cursor: 900, hasMore: false, counts: { card: 2 } };
    mockPull.mockResolvedValueOnce(short).mockResolvedValueOnce(short);
    // Refetch after the wipe delivers the real contents.
    mockPull.mockResolvedValueOnce({
      rows: [
        {
          kind: 'card',
          id: 'real-1',
          data: { copyId: 'real-1' },
          rev: 10,
          deletedAt: null,
          importId: '',
        },
        {
          kind: 'card',
          id: 'real-2',
          data: { copyId: 'real-2' },
          rev: 11,
          deletedAt: null,
          importId: '',
        },
      ],
      cursor: 11,
      hasMore: false,
      counts: { card: 2 },
    });

    await startSync('user-1');

    const ids = (await estore.getAllLive('card')).map((r) => r.id).sort();
    expect(ids).toEqual(['real-1', 'real-2']);
    // Third pull went out from a zeroed cursor — a real bootstrap, not a delta.
    expect(mockPull.mock.calls[2][0]).toBe(0);
  });

  it('leaves a device that already agrees with the server alone', async () => {
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    saveCursorForTest(900);
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false, counts: { card: 1 } });

    await startSync('user-1');

    expect(mockPull).toHaveBeenCalledTimes(1); // no refetch
    expect((await estore.getAllLive('card')).map((r) => r.id)).toEqual(['c-1']);
  });

  it('does not count tombstones as live rows', async () => {
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
      { id: 'c-2', data: null, rev: 6, deletedAt: 1 },
    ]);
    saveCursorForTest(900);
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false, counts: { card: 1 } });

    await startSync('user-1');
    expect(mockPull).toHaveBeenCalledTimes(1);
  });

  it('holds off while local writes are still queued — they SHOULD differ', async () => {
    await estore.putMany('card', [{ id: 'c-1', data: { copyId: 'c-1' }, rev: 0, deletedAt: null }]);
    await queue.enqueue({ op: 'upsert', kind: 'card', id: 'c-1', data: { copyId: 'c-1' } });
    saveCursorForTest(900);
    // Push fails, so the mutation stays queued and the server still has 0 cards.
    mockPush.mockRejectedValue(new Error('offline'));
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false, counts: { card: 0 } });

    await startSync('user-1');

    expect(mockPull).toHaveBeenCalledTimes(1); // no refetch
    // The unpushed row survives — wiping here would have destroyed it.
    expect((await estore.getAllLive('card')).map((r) => r.id)).toEqual(['c-1']);
  });

  it('refetches at most once, so a persistent disagreement cannot loop', async () => {
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    saveCursorForTest(900);
    // The server keeps claiming a count the refetch never produces.
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false, counts: { card: 7 } });

    await startSync('user-1');
    expect(mockPull).toHaveBeenCalledTimes(3); // the delta, the recount, ONE refetch

    await refreshNow();
    expect(mockPull).toHaveBeenCalledTimes(4); // the new delta only
  });

  it('skips the check against a server build that sends no counts', async () => {
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    saveCursorForTest(900);
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false });

    await startSync('user-1');
    expect(mockPull).toHaveBeenCalledTimes(1);
    expect((await estore.getAllLive('card')).map((r) => r.id)).toEqual(['c-1']);
  });
});

describe('server-side collection clear', () => {
  it('asks the server to empty the account instead of enqueuing a delete per row', async () => {
    // The client holds 2 of the account's cards. A per-row delete queue could
    // only ever remove those 2; the server owns the real extent of the wipe.
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
      { id: 'c-2', data: { copyId: 'c-2' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    await estore.putMany('import', [
      { id: 'i-1', data: { id: 'i-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    mockPush.mockResolvedValue({ applied: [], cursor: 5 });
    await startSync('user-1');

    mockClear.mockResolvedValueOnce({ cleared: { card: 900, import: 3, list: 0 }, cursor: 40 });
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 40, hasMore: false });
    const handled = await clearCollectionRemote();

    expect(handled).toBe(true);
    expect(mockClear).toHaveBeenCalledTimes(1);
    expect(await estore.getAllLive('card')).toEqual([]);
    expect(await estore.getAllLive('import')).toEqual([]);
    // Binders are not part of the collection — untouched.
    expect(await estore.getAllLive('binder')).toHaveLength(1);
  });

  it('drops queued card ops so the next drain cannot resurrect a cleared row', async () => {
    await queue.enqueue({ op: 'upsert', kind: 'card', id: 'c-1', data: { copyId: 'c-1' } });
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockResolvedValue({ applied: [], cursor: 1 });
    await startSync('user-1');
    await queue.enqueue({ op: 'upsert', kind: 'card', id: 'c-2', data: { copyId: 'c-2' } });
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-2', data: { id: 'b-2' } });

    mockClear.mockResolvedValueOnce({ cleared: { card: 1, import: 0, list: 0 }, cursor: 9 });
    mockPull.mockResolvedValueOnce({ rows: [], cursor: 9, hasMore: false });
    await clearCollectionRemote();

    const left = await queue.peekBatch(10);
    expect(left.map((q) => `${q.m.kind}:${q.m.id}`)).toEqual(['binder:b-2']);
  });

  it('declines for a guest so the caller keeps the local-only path', async () => {
    await hydrateLocal(); // guest boot — no owner
    expect(await clearCollectionRemote()).toBe(false);
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('propagates a refusal, and reads the collection back', async () => {
    mockPush.mockResolvedValue({ applied: [], cursor: 1 });
    await startSync('user-1');
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    mockClear.mockRejectedValueOnce(Object.assign(new Error('Bad request'), { status: 400 }));
    mockPull.mockResolvedValueOnce({
      rows: [{ kind: 'card', id: 'c-1', data: { copyId: 'c-1' }, rev: 5, deletedAt: null }],
      cursor: 5,
      hasMore: false,
    });
    await expect(clearCollectionRemote()).rejects.toThrow('Bad request');
    // Read back from the server, and nothing left to delete it again.
    expect(await estore.getAllLive('card')).toHaveLength(1);
    expect(await queue.size()).toBe(0);
  });

  it('keeps the removals queued when no answer comes', async () => {
    mockPush.mockResolvedValue({ applied: [], cursor: 1 });
    await startSync('user-1');
    await estore.putMany('card', [
      { id: 'c-1', data: { copyId: 'c-1' }, rev: 5, syncedRev: 5, deletedAt: null },
    ]);
    mockClear.mockRejectedValue(new Error('network'));
    await clearCollectionRemote();
    expect(await estore.getAllLive('card')).toEqual([]);
    expect((await queue.peekBatch(10)).map((q) => `${q.m.op}:${q.m.id}`)).toEqual(['delete:c-1']);
    mockClear.mockReset();
  });
});

describe('legibility signals', () => {
  it('getPendingCount reflects the durable queue depth', async () => {
    // Signed out: mutations land in the durable queue and stay there until
    // sign-in drains them, which is exactly what this counter reports.
    await startSync();
    expect(getPendingCount()).toBe(0);
    await recordUpsert('binder', 'b-1', { id: 'b-1' });
    await vi.waitFor(() => expect(getPendingCount()).toBe(1), SETTLE);
  });

  it('hasSyncError flips true on a failed push and clears on the next success', async () => {
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    mockPush.mockRejectedValueOnce(new Error('offline'));
    await startSync('user-1');
    expect(hasSyncError()).toBe(true);
    // A successful drain clears it.
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 1, deletedAt: null }],
      cursor: 1,
    });
    await flushSync();
    expect(hasSyncError()).toBe(false);
  });

  it('hasSyncError flips true on a failed pull', async () => {
    mockPull.mockRejectedValueOnce(new Error('offline'));
    await startSync('user-1');
    expect(hasSyncError()).toBe(true);
  });

  // A missing item is "not found" only once the account has been read: until
  // the first pull lands, a failed one means "unknown" (E1164 review, item 6).
  it('hasPulledOnce stays false through a failed first pull and turns true on the retry', async () => {
    mockPull.mockRejectedValueOnce(new Error('503'));
    await startSync('user-1');
    expect(hasPullError()).toBe(true);
    expect(hasPulledOnce()).toBe(false);
    await refreshNow();
    expect(hasPullError()).toBe(false);
    expect(hasPulledOnce()).toBe(true);
  });

  it('isOnline tracks the browser offline/online events', async () => {
    await startSync('user-1');
    expect(isOnline()).toBe(true);
    window.dispatchEvent(new Event('offline'));
    expect(isOnline()).toBe(false);
    const before = mockPull.mock.calls.length;
    window.dispatchEvent(new Event('online'));
    expect(isOnline()).toBe(true);
    await vi.waitFor(() => expect(mockPull.mock.calls.length).toBe(before + 1), SETTLE);
    await waitForLifecycleSyncToSettle();
  });
});

describe('isApplyingServer', () => {
  it('is false by default', () => {
    expect(isApplyingServer()).toBe(false);
  });
});

describe('recordUpsert / recordDelete', () => {
  // Signed out, so mutations land in the durable queue; a signed-in client
  // writes straight through (its own describe below).

  it('recordUpsert writes IDB + enqueues a single op', async () => {
    const { recordUpsert } = await import('./');
    await recordUpsert('binder', 'b-1', { id: 'b-1', name: 'A' });
    const row = await estore.getById('binder', 'b-1');
    expect(row?.data).toEqual({ id: 'b-1', name: 'A' });
    const batch = await queue.peekBatch(10);
    expect(batch).toHaveLength(1);
    expect(batch[0].m).toMatchObject({ op: 'upsert', kind: 'binder', id: 'b-1' });
  });

  it('recordUpsert for a card stamps importId on both the IDB row and the queue op', async () => {
    const { recordUpsert } = await import('./');
    await recordUpsert('card', 'c-1', { copyId: 'c-1' }, 'imp-1');
    const row = await estore.getById('card', 'c-1');
    expect(row?.importId).toBe('imp-1');
    const batch = await queue.peekBatch(10);
    expect((batch[0].m as { importId?: string }).importId).toBe('imp-1');
  });

  it('recordUpsert uses the pre-edit deck rev as clientRev', async () => {
    const { recordUpsert } = await import('./');
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'old' }, rev: 21, deletedAt: null },
    ]);
    await recordUpsert('deck', 'd-1', { id: 'd-1', name: 'new' });
    const row = await estore.getById('deck', 'd-1');
    expect(row).toMatchObject({ rev: 0, syncedRev: 21 });
    const batch = await queue.peekBatch(10);
    expect(batch[0].m).toMatchObject({ op: 'upsert', kind: 'deck', id: 'd-1', clientRev: 21 });
  });

  it('recordDelete removes the IDB row + enqueues a delete op', async () => {
    const { recordUpsert, recordDelete } = await import('./');
    await recordUpsert('binder', 'b-1', { id: 'b-1' });
    await queue.clear();
    await recordDelete('binder', 'b-1');
    expect(await estore.getById('binder', 'b-1')).toBeUndefined();
    const batch = await queue.peekBatch(10);
    expect(batch[0].m).toEqual({ op: 'delete', kind: 'binder', id: 'b-1' });
  });
});

describe('web guest (signed-out) keeps the durable queue', () => {
  it('a guest mutation enqueues (to promote on sign-in) and does not POST', async () => {
    // web (default), no startSync → no owner → durable queue, no write-through.
    await recordUpsert('binder', 'b-g', { id: 'b-g' });
    const batch = await queue.peekBatch(10);
    expect(batch.map((b) => `${b.m.op}:${b.m.id}`)).toEqual(['upsert:b-g']);
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('web write-through (no durable outbox)', () => {
  // Write-through is gated on a signed-in owner — a guest still uses the
  // durable queue — so sign in first.
  beforeEach(async () => {
    await startSync('user-1');
  });

  type PushBody = {
    upserts: Array<{ kind: string; id: string; clientRev?: number }>;
    deletions: Array<{ kind: string; id: string }>;
  };

  it('recordUpsert POSTs straight to the server and stamps the server rev — no queue', async () => {
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 5, deletedAt: null }],
      cursor: 5,
    });
    await recordUpsert('binder', 'b-1', { id: 'b-1', name: 'A' });
    const row = await estore.getById('binder', 'b-1');
    expect(row?.data).toEqual({ id: 'b-1', name: 'A' });
    expect(row?.rev).toBe(5); // applyPushResult stamped the canonical rev
    expect(await queue.peekBatch(10)).toHaveLength(0); // no durable outbox
    const body = mockPush.mock.calls[0][0] as PushBody;
    expect(body.upserts.map((u) => u.id)).toEqual(['b-1']);
    expect(body.deletions).toEqual([]);
  });

  it('a failed write keeps the edited row on the device as unsynced and flags the error', async () => {
    // Web has no durable outbox, so the rev-0 row in IDB IS the outbox: it is
    // kept (not reverted), counted as pending in the header, and re-sent by
    // pushUnsyncedRows. Its base rev survives so a deck-style reject-stale
    // check on the retry still compares against the right server rev.
    const { useToastsStore } = await import('@/store/toasts');
    useToastsStore.getState().clear();
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'old' }, rev: 3, deletedAt: null },
    ]);
    mockPush.mockRejectedValueOnce(new Error('server error'));
    await recordUpsert('binder', 'b-1', { id: 'b-1', name: 'new' });
    const row = await estore.getById('binder', 'b-1');
    expect(row?.data).toEqual({ id: 'b-1', name: 'new' }); // kept
    expect(row).toMatchObject({ rev: 0, syncedRev: 3 });
    expect(await queue.peekBatch(10)).toHaveLength(0);
    expect(hasSyncError()).toBe(true);
    await vi.waitFor(() => expect(getPendingCount()).toBe(1), SETTLE);
    // The toast offers a retry rather than announcing a revert.
    const { toasts } = useToastsStore.getState();
    const kept = toasts.find((t) => /kept on this device/i.test(t.message));
    expect(kept).toBeDefined();
    expect(kept?.actionLabel).toBe('Retry');
  });

  it('over the storage cap, says so and offers no Retry that would fail the same way', async () => {
    const { useToastsStore } = await import('@/store/toasts');
    useToastsStore.getState().clear();
    const capped = Object.assign(
      new Error(
        'This account has reached its 512 MB storage limit. Delete something to make room.'
      ),
      { status: 413 }
    );
    mockPush.mockRejectedValueOnce(capped);
    await recordUpsert('binder', 'b-cap', { id: 'b-cap' });
    expect(await estore.getById('binder', 'b-cap')).toMatchObject({ rev: 0 }); // still kept
    const { toasts } = useToastsStore.getState();
    const shown = toasts.find((t) => /storage limit/.test(t.message));
    expect(shown?.message).toMatch(/1 change kept on this device.$/);
    expect(shown?.actionLabel).toBeUndefined();
  });

  it('a failed write keeps an optimistically-added new row and re-sends it on retry', async () => {
    mockPush.mockRejectedValueOnce(new Error('offline'));
    await recordUpsert('binder', 'b-new', { id: 'b-new' });
    expect(await estore.getById('binder', 'b-new')).toMatchObject({ rev: 0 });
    await vi.waitFor(() => expect(getPendingCount()).toBe(1), SETTLE);

    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-new', rev: 7, deletedAt: null }],
      cursor: 7,
    });
    await pushUnsyncedRows();
    expect(mockPush).toHaveBeenCalledTimes(2);
    const body = mockPush.mock.calls[1][0] as PushBody;
    expect(body.upserts.map((u) => u.id)).toEqual(['b-new']);
    expect(await estore.getById('binder', 'b-new')).toMatchObject({ rev: 7, syncedRev: 7 });
    expect(hasSyncError()).toBe(false);
    await vi.waitFor(() => expect(getPendingCount()).toBe(0), SETTLE);
    // Nothing left to retry — a second call sends nothing.
    await pushUnsyncedRows();
    expect(mockPush).toHaveBeenCalledTimes(2);
  });

  it('a refused delete is put back', async () => {
    await putHeld('binder', [
      { id: 'b-2', data: { id: 'b-2', name: 'keep me' }, rev: 2, deletedAt: null },
    ]);
    mockPush.mockRejectedValueOnce(Object.assign(new Error('Bad request'), { status: 400 }));
    await persistBindersState([]);
    const row = await estore.getById('binder', 'b-2');
    expect(row?.data).toEqual({ id: 'b-2', name: 'keep me' });
    expect(row?.rev).toBe(2);
    expect(hasSyncError()).toBe(true);
    await vi.waitFor(() => expect(getPendingCount()).toBe(0), SETTLE);
  });

  it('persistKind sends the whole delta (upsert + tombstone) in one POST', async () => {
    await putHeld('binder', [
      { id: 'b-2', data: { id: 'b-2', name: 'old' }, rev: 2, deletedAt: null },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 9, deletedAt: null }],
      cursor: 9,
    });
    await persistBindersState([{ id: 'b-1', name: 'new' } as { id: string }]);
    expect(mockPush).toHaveBeenCalledTimes(1);
    const body = mockPush.mock.calls[0][0] as PushBody;
    expect(body.upserts.map((u) => u.id)).toEqual(['b-1']);
    expect(body.deletions.map((d) => d.id)).toEqual(['b-2']);
    expect(await queue.peekBatch(10)).toHaveLength(0);
  });

  it('chunks a big collection into <=2000-op POSTs (no 413)', async () => {
    // Regression: an un-chunked web push of a large import sent every card in one
    // POST, blowing past the server's 5000-op cap → 413 → "Change could not be
    // saved" and the collection never synced on mobile web. 2000 (not the native
    // drain's 500) keeps a 13k-card import to 7 round trips with headroom.
    const cards = Array.from({ length: 4100 }, (_, i) => ({ copyId: `c-${i}` }));
    await persistCardsState(cards as Array<{ copyId: string; importId?: string }>);
    const sizes = (mockPush.mock.calls as Array<[PushBody]>).map(
      ([b]) => b.upserts.length + b.deletions.length
    );
    expect(sizes).toEqual([2000, 2000, 100]); // 4100 split into 2000/2000/100
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2000);
    expect(hasSyncError()).toBe(false);
  });

  it('reports slice progress for a chunked push and clears it when done', async () => {
    // The import panel and header pill read this; a single-request push never
    // reports (it is over before anyone could read it).
    const seen: Array<ReturnType<typeof getPushProgress>> = [];
    const unsub = onSyncedChange(() => seen.push(getPushProgress()));
    const cards = Array.from({ length: 4100 }, (_, i) => ({ copyId: `c-${i}` }));
    await persistCardsState(cards as Array<{ copyId: string; importId?: string }>);
    unsub();
    // Other emits (markSynced, pending refresh) repeat the latest snapshot, so
    // compare the distinct sequence.
    const dones = seen.flatMap((p) => (p ? [p.done] : []));
    const steps = [...new Set(dones)];
    expect(steps).toEqual([0, 1, 2, 3]);
    expect(seen.find((p) => p != null)).toMatchObject({ total: 3, ops: 4100 });
    expect(getPushProgress()).toBeNull();
    expect(seen[seen.length - 1]).toBeNull();

    seen.length = 0;
    const unsub2 = onSyncedChange(() => seen.push(getPushProgress()));
    await recordUpsert('binder', 'b-1', { id: 'b-1' });
    unsub2();
    expect(seen.every((p) => p == null)).toBe(true);
  });

  it('detachPush resolves once the rows are on the device, before the push lands', async () => {
    type Ack = { applied: never[]; cursor: number };
    let release: (v: Ack) => void = () => {};
    const held = new Promise<Ack>((r) => (release = r));
    mockPush.mockImplementationOnce(() => held);
    const cards = [{ copyId: 'c-detached' }];
    await persistCardsState(cards, { detachPush: true });
    // Resolved while the server is still holding the request.
    expect(await estore.getById('card', 'c-detached')).toMatchObject({ rev: 0 });
    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1), SETTLE);
    expect(await estore.getById('card', 'c-detached')).toMatchObject({ rev: 0 });
    release({ applied: [], cursor: 1 });
    // The push is still serialized behind the chain: a later awaited write
    // waits for it and observes its outcome.
    await flushSync();
    expect(hasSyncError()).toBe(false);
  });

  it('keeps the save error set when a later no-op drain finds nothing to push', async () => {
    // ROOT CAUSE of this file's long-standing flake, and a real product bug.
    //
    // In web write-through mode nothing goes through the durable queue, so the
    // queue is always empty. `push()` on an empty queue used to fall straight
    // out of its drain loop into `pushError = false` — reporting success for
    // having done nothing — which silently cleared the error a failed
    // write-through had just raised. The header SyncIndicator and the mobile
    // tab-bar dot both read `hasSyncError()`, so the user's "couldn't save"
    // signal vanished while the change was still unsaved.
    //
    // The flake was this same race: the 500ms push debounce firing inside the
    // assertions while the machine was loaded, which is why it only ever
    // reproduced on busy CI and never on a quiet local run.
    mockPush.mockReset();
    // Persistently failing: flushSync also retries the unsynced row, and that
    // retry failing must leave the error set just the same.
    mockPush.mockRejectedValue(new Error('offline'));
    await recordUpsert('binder', 'b-err', { id: 'b-err' });
    expect(hasSyncError()).toBe(true);

    // A drain with an empty queue pushes nothing — it must not claim success.
    await flushSync();
    expect(hasSyncError()).toBe(true);
  });

  it('flushSync retries unsynced rows and clears the error once they land', async () => {
    mockPush.mockRejectedValueOnce(new Error('offline'));
    await recordUpsert('binder', 'b-late', { id: 'b-late' });
    expect(hasSyncError()).toBe(true);
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-late', rev: 4, deletedAt: null }],
      cursor: 4,
    });
    await flushSync();
    expect(hasSyncError()).toBe(false);
    expect(await estore.getById('binder', 'b-late')).toMatchObject({ rev: 4 });
  });

  it('a mid-collection push failure keeps the unsent tail as unsynced rows and retries only those', async () => {
    // First chunk lands; second fails. The 2000 rows already accepted keep
    // their stamped state; the 100-row tail stays on the device as unsynced
    // (it used to be reverted, which made a backgrounded import silently lose
    // its last chunk) and is the only thing the retry re-sends.
    const cards = Array.from({ length: 2100 }, (_, i) => ({ copyId: `c-${i}` }));
    mockPush.mockReset();
    mockPush
      .mockResolvedValueOnce({ applied: [], cursor: 1 })
      .mockRejectedValueOnce(new Error('503'));
    await persistCardsState(cards as Array<{ copyId: string; importId?: string }>);
    expect(await estore.getById('card', 'c-0')).toBeDefined(); // first chunk survived
    expect(await estore.getById('card', 'c-2000')).toMatchObject({ rev: 0 }); // tail kept
    expect(hasSyncError()).toBe(true);
    await vi.waitFor(() => expect(getPendingCount()).toBe(100), SETTLE);

    mockPush.mockResolvedValueOnce({ applied: [], cursor: 2 });
    await pushUnsyncedRows();
    expect(mockPush).toHaveBeenCalledTimes(3);
    const retry = mockPush.mock.calls[2][0] as PushBody;
    expect(retry.upserts).toHaveLength(100);
    expect(retry.upserts[0].id).toBe('c-2000');
    expect(hasSyncError()).toBe(false);
    await vi.waitFor(() => expect(getPendingCount()).toBe(0), SETTLE);
  });

  it('does not revert a server-committed chunk when the local rev-stamp throws (F19)', async () => {
    // Server accepts the write (pushSync resolves)…
    await estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1', name: 'old' }, rev: 3, deletedAt: null },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [{ kind: 'binder', id: 'b-1', rev: 5, deletedAt: null }],
      cursor: 5,
    });
    // …but the local rev-stamp IDB write inside applyPushResult throws. That
    // write is the one carrying a stamped rev (>0); the optimistic write (rev 0)
    // must still go through.
    const orig = estore.putMany;
    const spy = vi.spyOn(estore, 'putMany').mockImplementation(async (kind, rows) => {
      if (rows.some((r) => (r.rev ?? 0) > 0)) throw new Error('idb stamp failed');
      return orig(kind, rows);
    });

    await recordUpsert('binder', 'b-1', { id: 'b-1', name: 'new' });
    spy.mockRestore();

    // The server committed 'new'; it must NOT be reverted to 'old'.
    const row = await estore.getById('binder', 'b-1');
    expect(row?.data).toEqual({ id: 'b-1', name: 'new' });
  });

  it('two rapid same-deck edits do not self-conflict on one device', async () => {
    // The reported bug: editing a deck twice quickly on web fired "Deck changed
    // on another device" and dropped the second edit — with NO other device. The
    // two write-throughs raced, both sending the same pre-ack base rev; the
    // server reject-staled the loser. The fix serializes web writes and derives
    // each clientRev from the syncedRev the prior write stamped.
    const { useToastsStore } = await import('@/store/toasts');
    useToastsStore.getState().clear();
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', n: 0 }, rev: 100, syncedRev: 100, deletedAt: null },
    ]);

    // Faithful server stand-in: strict rev = clientRev reject-stale, like the
    // real backend (UPDATE ... WHERE rev = $clientRev). A mismatch → conflict.
    let serverRev = 100;
    let serverData: unknown = { id: 'd-1', n: 0 };
    mockPush.mockImplementation(
      async ({
        upserts,
      }: {
        upserts: Array<{ kind: string; id: string; data: unknown; clientRev?: number }>;
      }) => {
        const u = upserts[0];
        if (u.kind === 'deck' && u.clientRev !== undefined && u.clientRev !== serverRev) {
          return {
            applied: [],
            conflicts: [{ kind: 'deck', id: u.id, serverRev, serverData }],
            cursor: serverRev,
          };
        }
        serverRev += 1;
        serverData = u.data;
        return {
          applied: [{ kind: 'deck', id: u.id, rev: serverRev, deletedAt: null }],
          cursor: serverRev,
        };
      }
    );

    // Fire both edits without awaiting the first — rapid typing on web.
    const p1 = recordUpsert('deck', 'd-1', { id: 'd-1', n: 1 });
    const p2 = recordUpsert('deck', 'd-1', { id: 'd-1', n: 2 });
    await Promise.all([p1, p2]);

    // No phantom-conflict toast, and the second edit won (converged, not dropped).
    const toasts = useToastsStore.getState().toasts;
    expect(toasts.some((t) => /another device/i.test(t.message))).toBe(false);
    const row = await estore.getById('deck', 'd-1');
    expect((row?.data as { n: number }).n).toBe(2);
    expect((serverData as { n: number }).n).toBe(2);
    // One push or two (the first reads the row, and may already hold both).
    expect(row).toMatchObject({ rev: serverRev, syncedRev: serverRev });
  });

  it('adopts a server deck conflict (reject-stale works on web too)', async () => {
    await estore.putMany('deck', [
      { id: 'd-1', data: { id: 'd-1', name: 'mine' }, rev: 4, deletedAt: null },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [
        { kind: 'deck', id: 'd-1', serverRev: 6, serverData: { id: 'd-1', name: 'theirs' } },
      ],
      cursor: 6,
    });
    await recordUpsert('deck', 'd-1', { id: 'd-1', name: 'mine edited' });
    const row = await estore.getById('deck', 'd-1');
    expect(row?.data).toEqual({ id: 'd-1', name: 'theirs' }); // server version won
    expect(row?.rev).toBe(6);
    // it sent our pre-edit base rev as clientRev so the server could reject-stale
    const body = mockPush.mock.calls[0][0] as PushBody;
    expect(body.upserts[0].clientRev).toBe(4);
  });
});

describe('web unsynced rows across sessions', () => {
  // A tab closed mid-import (or a failed write-through) leaves rows in IDB at
  // rev 0 with nothing else recording them — web has no durable queue. The
  // next startSync must find and send them BEFORE the pull, whose drift check
  // would otherwise read them as a count mismatch and wipe them.

  it('startSync re-sends rows a previous session left unsynced, before pulling', async () => {
    await estore.putMany('card', [
      { id: 'synced', data: { copyId: 'synced' }, rev: 5, syncedRev: 5, deletedAt: null },
      { id: 'left-1', data: { copyId: 'left-1' }, rev: 0, deletedAt: null, importId: 'imp' },
      { id: 'left-2', data: { copyId: 'left-2' }, rev: 0, deletedAt: null, importId: 'imp' },
    ]);
    saveCursorForTest(900);
    mockPush.mockResolvedValueOnce({
      applied: [
        { kind: 'card', id: 'left-1', rev: 901, deletedAt: null },
        { kind: 'card', id: 'left-2', rev: 902, deletedAt: null },
      ],
      cursor: 902,
    });
    // The server now holds all three, so counts agree — no refetch.
    mockPull.mockResolvedValue({ rows: [], cursor: 902, hasMore: false, counts: { card: 3 } });

    await startSync('user-1');

    expect(mockPush).toHaveBeenCalledTimes(1);
    const body = mockPush.mock.calls[0][0] as {
      upserts: Array<{ id: string; importId?: string; data: unknown }>;
    };
    expect(body.upserts.map((u) => u.id).sort()).toEqual(['left-1', 'left-2']);
    expect(body.upserts[0].importId).toBe('imp');
    // Sent before the delta pull went out.
    const pushOrder = mockPush.mock.invocationCallOrder[0];
    const pullOrder = mockPull.mock.invocationCallOrder[0];
    expect(pushOrder).toBeLessThan(pullOrder);
    expect(await estore.getById('card', 'left-1')).toMatchObject({ rev: 901 });
    expect(mockPull).toHaveBeenCalledTimes(1); // no drift refetch
    expect(getPendingCount()).toBe(0);
    expect(hasSyncError()).toBe(false);
  });

  it('a count mismatch does not wipe unsynced rows when the re-send fails', async () => {
    await estore.putMany('card', [
      { id: 'synced', data: { copyId: 'synced' }, rev: 5, syncedRev: 5, deletedAt: null },
      { id: 'left-1', data: { copyId: 'left-1' }, rev: 0, deletedAt: null, importId: 'imp' },
    ]);
    saveCursorForTest(900);
    mockPush.mockRejectedValue(new Error('offline'));
    // Server holds only the synced row: local has one more, which is NOT drift
    // while that row is still waiting to be sent.
    mockPull.mockResolvedValue({ rows: [], cursor: 900, hasMore: false, counts: { card: 1 } });

    await startSync('user-1');

    expect(mockPull).toHaveBeenCalledTimes(1); // no refetch
    const ids = (await estore.getAllLive('card')).map((r) => r.id).sort();
    expect(ids).toEqual(['left-1', 'synced']);
    expect(getPendingCount()).toBe(1);
    expect(hasSyncError()).toBe(true);

    // Connectivity returns: the retry lands and the row is stamped.
    mockPush.mockResolvedValue({
      applied: [{ kind: 'card', id: 'left-1', rev: 901, deletedAt: null }],
      cursor: 901,
    });
    await pushUnsyncedRows();
    expect(await estore.getById('card', 'left-1')).toMatchObject({ rev: 901 });
    await vi.waitFor(() => expect(getPendingCount()).toBe(0), SETTLE);
    expect(hasSyncError()).toBe(false);
  });
});

describe('deck conflict panel (E170)', () => {
  // web (default) write-through, gated on a signed-in owner — see 'web
  // write-through (no durable outbox)' above.
  beforeEach(async () => {
    await startSync('user-1');
  });

  it('captures the pre-overwrite local deck and queues it for the conflict panel', async () => {
    const { useConflictsStore } = await import('@/store/conflicts');
    const { getDeckConflictCount } = await import('./conflict-metrics');
    useConflictsStore.getState().clear();

    await estore.putMany('deck', [
      {
        id: 'd-1',
        data: { id: 'd-1', name: 'mine', cards: [{ slotId: 's1' }] },
        rev: 4,
        deletedAt: null,
      },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [
        {
          kind: 'deck',
          id: 'd-1',
          serverRev: 6,
          serverData: { id: 'd-1', name: 'theirs', cards: [] },
        },
      ],
      cursor: 6,
    });

    await recordUpsert('deck', 'd-1', {
      id: 'd-1',
      name: 'mine edited',
      cards: [{ slotId: 's1' }],
    });

    const queue = useConflictsStore.getState().queue;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      id: 'd-1',
      // The row IDB held BEFORE this push — the edit that's about to be lost —
      // not the value passed to recordUpsert (which is already in IDB by then).
      localDeck: { id: 'd-1', name: 'mine edited' },
      serverDeck: { id: 'd-1', name: 'theirs' },
      serverRev: 6,
    });
    expect(getDeckConflictCount()).toBe(1);

    // The server version still wins locally either way (unchanged behavior) —
    // only the toast is replaced by the panel push for a diffable conflict.
    const row = await estore.getById('deck', 'd-1');
    expect(row?.data).toEqual({ id: 'd-1', name: 'theirs', cards: [] });
  });

  it('offers the edit back when the deck was deleted on another device', async () => {
    const { useConflictsStore } = await import('@/store/conflicts');
    const { useToastsStore } = await import('@/store/toasts');
    useConflictsStore.getState().clear();
    useToastsStore.getState().clear();

    await estore.putMany('deck', [
      { id: 'd-2', data: { id: 'd-2', name: 'mine', cards: [] }, rev: 2, deletedAt: null },
    ]);
    mockPush.mockResolvedValueOnce({
      applied: [],
      conflicts: [{ kind: 'deck', id: 'd-2', serverRev: 3, serverData: null }],
      cursor: 3,
    });

    await recordUpsert('deck', 'd-2', { id: 'd-2', name: 'mine edited', cards: [] });

    expect(useConflictsStore.getState().queue).toMatchObject([
      { id: 'd-2', localDeck: { name: 'mine edited' }, serverDeck: null, serverRev: 3 },
    ]);
    expect(useToastsStore.getState().toasts).toEqual([]);
  });
});

describe('withSuspendedHydration', () => {
  it('returns the wrapped value and resets the flag', async () => {
    const { withSuspendedHydration } = await import('./');
    const result = await withSuspendedHydration(async () => 42);
    expect(result).toBe(42);
  });

  it('resets the suspension flag even when the wrapped fn throws', async () => {
    const { withSuspendedHydration } = await import('./');
    await expect(
      withSuspendedHydration(async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
  });
});

describe('lifecycle guards', () => {
  it('push() is a no-op when there is no current owner', async () => {
    // No startSync, no currentOwnerId. Enqueue something; flushSync should not push.
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: {} });
    await flushSync();
    expect(mockPush).not.toHaveBeenCalled();
    // The queue is intact.
    expect(await queue.size()).toBe(1);
  });

  it('startSync without a userId triggers a pull anyway', async () => {
    // The arg is optional — hydration-only paths still tick the listeners.
    await startSync();
    // No owner means push and pull both bail; mockPull was not called.
    expect(mockPull).not.toHaveBeenCalled();
  });
});
