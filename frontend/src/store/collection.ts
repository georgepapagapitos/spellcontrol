import { createOrderMemory } from '@/lib/util/restore-order';
import { countCards } from '@/lib/util/format-count';
import { logger } from '@/lib/util/logger';
import { carryDerived } from '@/lib/sync/held-rows';
import { isApplyingServer } from '@/lib/sync/applying-server';
import { isPullPartial, oweBinderRemap } from '@/lib/sync/partial-pull';
import { isForeignSession } from '@/lib/sync/device-session';
import { track } from '@/lib/util/analytics';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeLocalStorage } from '@/lib/util/safe-local-storage';
import type { ScryfallCard } from '@/deck-builder/types';
import type {
  BinderDef,
  BinderFilterGroup,
  BinderInput,
  BinderReviewSnapshot,
  Condition,
  EnrichedCard,
  Finish,
  ListDef,
  ListEntry,
  ListKind,
  UploadResponse,
} from '../types';
import { useDecksStore } from './decks';
import { useCubeStore } from './cube';
import {
  saveCollection,
  SaveCollectionError,
  loadCollection,
  clearCollection,
  type ImportHistoryEntry,
  type StoredCollection,
} from '@/lib/sync/local-cards';
import {
  applyPrices,
  getPrice,
  holdsPriceOverride,
  stalePrintingIds,
  setPrices,
  priceKey,
  type PriceEntry,
} from '@/lib/collection/card-prices';
import { setReleaseDates } from '@/lib/cards/card-release-dates';
import { setImageVersions } from '@/lib/cards/card-image-versions';
import { getCurrency } from '@/lib/collection/currency';
import type { Backup } from '@/lib/import-export/backup';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { landedFinish } from '@/lib/import-export/add-card-message';
import { useScannerSettings } from '@/lib/scanner/scanner-settings';
import { fetchWithAbortTimeout } from '@/lib/api/fetch-utils';
import { SAMPLE_BINDERS, SAMPLE_IMPORT_LABEL } from '@/lib/binder/samples';
import { reconcileBinderRefs, addRef, removeRef, setOrderRefs } from '@/lib/binder/binder-refs';
import { acknowledgeInSnapshot, referencedLegalityFormats } from '@/lib/binder/binder-drift';
import {
  computeBinderMoves,
  formatBinderMoveMessage,
  type BinderMove,
} from '@/lib/binder/binder-moves';
import {
  computeMarketMove,
  computeMovers,
  recordDailyMovers,
  recordCollectionSnapshot,
  recordValueSnapshot,
} from '@/lib/collection/value-history';
import { bindersUseTags, decorateWithTags, ensureCardTags } from '@/lib/cards/card-tags';
import { buildAllocationMap } from '@/lib/collection/allocations-core';
import { remapAllAllocations } from '@/lib/cube/remap-cube-allocations';
import { appNavigate } from '@/lib/util/navigate-bridge';
import { findPriceTargetHits, filterNewPriceTargetHits } from '@/lib/collection/price-alerts';
import { findOwnedPriceAlerts, useOwnedAlertStore } from '@/lib/collection/owned-price-alerts';
import { notifyOwnedPriceAlerts, notifyPriceTargetHits } from '@/lib/collection/price-alert-toasts';
import { MAX_VISIBLE_TOASTS } from '@/lib/overlays/toast-stack';
import { clampListName, entryToCards, makeListEntry } from '@/lib/collection/lists';
import {
  captureCollectionSnapshot,
  snapshotHasContent,
  type CollectionSnapshot,
} from '@/lib/collection/collection-snapshot';
import { toast } from './toasts';
import { noticeRestoredPrivate } from '@/lib/social/restored-visibility';

import { userMessage } from '@/lib/util/user-error';
function newBinderId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `bndr_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function newImportId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `imp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export type ImportMode = 'replace' | 'merge' | 'binder';

// Prices come from Scryfall, which refreshes at most once every 24h, so a
// card priced less than a day ago is as fresh as it can be — no point asking
// again. A card is "stale" once its pricedAt is older than this (or missing).
const PRICE_STALE_MS = 24 * 60 * 60 * 1000;
// Floor between auto-refresh *attempts*, so a failed/offline try (or a fast
// remount) can't thrash the endpoint. Device-local — see PRICE_REFRESH_LS_KEY.
const PRICE_REFRESH_RETRY_MS = 60 * 60 * 1000;
// Throttle timestamp lives in localStorage, NOT the synced store: "when did
// THIS device last try a price refresh" is a device concern and must never
// ride the sync path (it would clobber another device's clock for no reason).
const PRICE_REFRESH_LS_KEY = 'spellcontrol:lastPriceAutoRefreshAttempt';
// Per-chunk request cap. Cold price lookups fan out to Scryfall server-side and
// can take tens of seconds; without a ceiling a stalled request would hang the
// whole refresh forever. Matches the import path's TIMEOUT_MS.
const PRICE_REQUEST_TIMEOUT_MS = 120_000;
// Gateway/server statuses that are transient and worth retrying: Fly
// cold-start/restart or a redeploy (502/503/504) and rate limiting (429),
// or an upstream Scryfall 5xx forwarded through /api/refresh-prices. Mirrors
// /api/import's isRetryableStatus — a plain 4xx is the client's fault and
// still fails fast.
const PRICE_RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
// Backoff before each retry; gives a cold/restarting machine time to recover.
// Zero delays under test so the suite stays fast (same pattern as api.ts).
const PRICE_RETRY_DELAYS_MS: readonly number[] =
  import.meta.env.MODE === 'test' ? [0, 0] : [1500, 4000];

interface CollectionState {
  cards: EnrichedCard[];
  fileName: string;
  scryfallHits: number;
  scryfallMisses: number;
  uploadedAt: number | null;
  /** Names of cards that couldn't be resolved by Scryfall on the most recent import. */
  unresolvedNames: string[];
  /**
   * Rows the most recent import withheld because the card service was
   * unreachable — NOT imported, retryable via importRows(). Session-local
   * (like unresolvedNames): a stale retry list after reload would be wrong.
   */
  fetchErrors: import('../types').FetchErrorRow[];
  /** Format detected by the most recent import (manabox / mtga / plain / etc). */
  detectedFormat: string;
  /** Chronological list of imports that built up the current collection. */
  importHistory: ImportHistoryEntry[];

  hydrating: boolean;
  isLoading: boolean;
  /** True while a /api/refresh-prices request is in flight. */
  isRefreshingPrices: boolean;
  /**
   * Chunk progress of an in-flight manual price refresh, so a global indicator
   * can show "Refreshing prices (3/12)…" after the user navigates away from
   * Settings. null when no refresh is running (or for a single-chunk run we
   * still set it so the count reads 0/1→1/1). Device-local, not synced.
   */
  priceRefreshProgress: { done: number; total: number } | null;
  /**
   * True once autoRefreshStalePrices has resolved at least once this session
   * (whether or not it actually ran a refresh). Before that, an unpriced
   * card's purchasePrice of 0 is a "haven't checked yet" placeholder, not a
   * confirmed $0 — CardRow/CollectionPage widen their pending state on this
   * flag so a fresh sync never flashes a confidently wrong $0 (B3-02).
   */
  pricesEverLoaded: boolean;
  error: string | null;

  binders: BinderDef[];
  lists: ListDef[];
  activeTab: string;
  editingBinder: string | null;
  editingBinderSeed: {
    name?: string;
    groups?: import('../types').BinderFilterGroup[];
    flagged?: string[];
  } | null;

  search: string;

  // Card actions
  hydrateCards: () => Promise<void>;
  /** Returns the importId that was stamped on the newly added cards, so the
   *  caller can correlate them with the routing summary or any other
   *  per-import affordance. */
  importCards: (
    response: UploadResponse,
    fileName: string,
    mode: ImportMode,
    options?: {
      isSample?: boolean;
      binderName?: string;
      binderColor?: string;
      /** Page settings for the binder a 'binder' import creates. */
      binderLayout?: Pick<BinderDef, 'pocketSize' | 'doubleSided' | 'fixedCapacity' | 'tradeable'>;
    }
  ) => Promise<string>;
  /**
   * Removes the import history entry with the given id and any cards stamped
   * with that importId. No-op if the id is unknown. Cards that predate the
   * importId field are never matched, so legacy data is left alone.
   */
  deleteImports: (ids: string[]) => Promise<void>;
  /**
   * Refreshes Scryfall market prices for the given scryfallIds (or every unique id
   * in the collection when called with no args). Updates purchasePrice and pricedAt
   * in place, persists, and toggles isRefreshingPrices around the request.
   *
   * Re-throws on failure so the caller can show a truthful toast. Pass
   * `{ track: true }` for a user-initiated refresh to surface chunk progress
   * (drives the global "Refreshing prices (n/m)…" pill); the silent background
   * auto-refresh leaves it off so it never flashes on boot.
   */
  refreshPrices: (scryfallIds?: string[], opts?: { track?: boolean }) => Promise<void>;
  /**
   * Silently refreshes prices when they've gone stale (>24h old or missing),
   * delegating to refreshPrices(). Self-gating and safe to call on every boot:
   * no-ops when there are no cards, when offline, when a refresh is already
   * running, when nothing is stale, or when another attempt fired within the
   * retry window. Throttle is device-local (localStorage), never synced.
   */
  autoRefreshStalePrices: () => Promise<void>;
  /**
   * Re-stamps every card's price from the device cache in the ACTIVE display
   * currency. Called after a currency switch so the UI flips instantly from
   * cached values; cards whose cache entry predates EUR support come back
   * unpriced (stale) and get backfilled by a follow-up refreshPrices().
   */
  reapplyCardPrices: () => void;
  /**
   * Updates a single card in the collection by copyId. Replaces any provided
   * fields on the matching EnrichedCard, persists to IndexedDB, and preserves
   * the original copyId so deck allocations remain intact.
   */
  updateCard: (copyId: string, updates: Partial<Omit<EnrichedCard, 'copyId'>>) => Promise<void>;
  /**
   * Replaces the cards array wholesale. Used by the edit-card flow when
   * changing quantity (which adds new copies or removes existing ones) so
   * the caller can compute the new array and persist in one round-trip.
   */
  replaceAllCards: (cards: EnrichedCard[]) => Promise<void>;
  /**
   * Adds one or more copies of a card to the collection from a Scryfall card
   * object. Each copy gets a fresh copyId; optional per-copy details
   * (condition/language) are stamped on all of them. Persists once. Returns
   * the new copyIds so callers can pin them to a binder in the same action.
   */
  addCard: (
    card: ScryfallCard,
    finish?: Finish,
    extras?: { quantity?: number; condition?: Condition; language?: string; proxy?: boolean }
  ) => Promise<string[]>;
  clearCards: () => Promise<void>;
  setLoading: (loading: boolean) => void;
  setError: (err: string | null) => void;

  // Backup actions
  /**
   * Collection + binders only — callers combine this with `useDecksStore`'s
   * `decks` and pass all three to `buildBackup` themselves. Not a full
   * `Backup`: the decks slice lives in a different store, and every caller
   * here already needs `useDecksStore` anyway (for the export UI), so
   * there's nothing to gain by round-tripping through a Backup shape twice.
   */
  buildBackupSnapshot: () => { collection: StoredCollection | null; binders: BinderDef[] };
  restoreFromBackup: (backup: Backup) => Promise<void>;
  /**
   * Restore a {@link CollectionSnapshot} captured before a destructive op
   * (clear / delete-import / replace-import). Sets the collection slice back and
   * lets deck allocations + binder refs self-heal from the restored cards, then
   * persists. Backs the "Undo" toast those ops surface.
   */
  restoreCollectionSnapshot: (snap: CollectionSnapshot) => Promise<void>;

  // Binder card customization actions
  /** Add a card to a binder's pinned list. No-op if already pinned. Returns true if added.
   *  Never changes the binder's mode: pins are claimed before rules run, so a
   *  card outside the rules joins a rules binder without pausing them. */
  pinCardToBinder: (binderId: string, copyId: string) => boolean;
  /** Remove a card from a binder. If the card is pinned, removes from pinnedCopyIds.
   *  If rule-matched, adds to excludedCopyIds so it stays hidden even if rules still match. */
  removeCardFromBinder: (binderId: string, copyId: string, isRuleMatched: boolean) => void;
  /** Restore a previously excluded card (remove from excludedCopyIds). */
  restoreExcludedCard: (binderId: string, copyId: string) => void;
  /** Review-queue "Added it" / "Moved it": acknowledges a single drifted card into the
   *  binder's review baseline without recapturing the whole binder. No-op if
   *  the binder has no baseline yet. See lib/binder/binder-drift.ts:acknowledgeInSnapshot.
   *
   *  A cross-binder move is ONE physical act, so one confirmation covers both
   *  ends: pass `counterpartBinderId` (the other endpoint of the move the
   *  queue header shows) and its baseline is stamped in the opposite
   *  direction in the same mutation — the matching row disappears from that
   *  binder's queue too, instead of demanding a second review. */
  acknowledgeBinderCard: (
    binderId: string,
    key: string,
    direction: 'added' | 'removed',
    card?: EnrichedCard,
    counterpartBinderId?: string
  ) => void;
  /** Switch a binder between rules and manual mode. */
  setBinderMode: (binderId: string, mode: 'rules' | 'manual') => void;
  /** Set the explicit card order. Pass undefined to revert to auto-sort. */
  setBinderManualOrder: (binderId: string, order: string[] | undefined) => void;
  /** Snapshot the current sorted order as the manual order. */
  seedManualOrder: (binderId: string, currentCardIds: string[]) => void;

  // List actions
  /** Pass `rule` to create a dynamic list (rule-driven, no manual entries),
   *  or `kind: 'tracking'` for a static catalog of owned cards. */
  createList: (name: string, rule?: BinderFilterGroup[], kind?: ListKind) => string;
  /** Replace a dynamic list's rule groups (already cleaned via cleanFilter). */
  setListRule: (id: string, rule: BinderFilterGroup[]) => void;
  /** Switch a static list between want (acquire) and tracking (owned catalog). */
  setListKind: (id: string, kind: ListKind) => void;
  renameList: (id: string, name: string) => void;
  reorderLists: (orderedIds: string[]) => void;
  deleteList: (id: string) => void;
  /** Delete a set of lists in one shot (bulk-select). */
  deleteLists: (ids: string[]) => void;
  deleteAllLists: () => void;
  addListEntry: (
    listId: string,
    card: Parameters<typeof makeListEntry>[0],
    quantity?: number
  ) => Promise<void>;
  /**
   * Bulk-add cards to a list in one mutation (one persist, not N). Dedups by
   * printing+finish against the list's existing entries so re-saving a filtered
   * collection group doesn't pile up duplicate rows. Returns how many were
   * added vs. skipped as already present.
   */
  addListEntries: (
    listId: string,
    cards: Array<{ card: Parameters<typeof makeListEntry>[0]; quantity?: number }>
  ) => Promise<{ added: number; skipped: number }>;
  updateListEntry: (
    listId: string,
    entryId: string,
    patch: Partial<{
      quantity: number;
      note: string;
      targetPrice: number;
      /** Set alongside targetPrice (from the active display currency). */
      currency: 'USD' | 'EUR';
      scryfallId: string;
      setCode: string;
      collectorNumber: string;
      finish: import('../types').Finish;
    }>
  ) => Promise<void>;
  removeListEntry: (listId: string, entryId: string) => Promise<void>;
  moveListEntryToCollection: (listId: string, entryId: string) => Promise<void>;
  /** Persists the full current collection blob (cards + lists). */
  persistCollection: () => Promise<void>;

  // Binder actions
  /**
   * Creates the sample binder defs (tagged isSample on BinderDef). When
   * `importResponse` is provided, the bundled starter pack is also imported
   * (tagged isSample in import history). Pass `null` to load just the binders
   * — used when the user already has a real collection and only wants the
   * curated rule examples to filter against their own cards.
   * Returns the created binder ids so the caller can switch the active tab.
   */
  loadSampleBinders: (importResponse: UploadResponse | null) => Promise<string[]>;
  createBinder: (input: BinderInput) => BinderDef;
  /**
   * Creates several binders in ONE store operation — the plan-a-shelf
   * planner's whole point (board E496): a shelf's worth of binders lands as
   * one sync-safe write with correct sequential positions, not N separate
   * `createBinder` calls that would each re-render/re-persist. `inputs`'
   * own `position` fields are ignored; positions are always
   * `existing binder count + index`, so the new binders land AFTER every
   * binder the user already has (which keep first-match-wins priority).
   */
  createBinders: (inputs: BinderInput[]) => BinderDef[];
  updateBinder: (id: string, input: Partial<BinderInput>) => void;
  /** Stamps a snapshot of the binder's current membership + volatile field
   *  values (price, edhrecRank) so the next view can diff against it and
   *  surface drift. See `lib/binder/binder-drift.ts`. */
  markBinderReviewed: (id: string, snapshot: BinderReviewSnapshot) => void;
  deleteBinder: (id: string) => void;
  /** Delete a set of binders in one shot (bulk-select). Positions renumber; cards re-route. */
  deleteBinders: (ids: string[]) => void;
  /** Removes every binder. Cards are unaffected — they fall back to Uncategorized. */
  deleteAllBinders: () => void;
  moveBinder: (id: string, direction: 'up' | 'down') => void;
  /** Re-seat a binder directly above another in the waterfall, renumbering
   *  positions. No-op when either id is unknown or they are the same. */
  moveBinderAbove: (id: string, targetId: string) => void;

  // UI actions
  setActiveTab: (tab: string) => void;
  setEditingBinder: (
    id: string | null,
    seed?: { name?: string; groups?: import('../types').BinderFilterGroup[]; flagged?: string[] }
  ) => void;

  // Config actions
  setSearch: (s: string) => void;
}

/**
 * Merges a new batch of cards with the existing set. Cards are considered duplicates if they
 * share name + setCode + collectorNumber + foil. Quantity-as-rows model means each physical
 * card is one entry, so "merging" actually concatenates them — duplicates remain because a
 * collection genuinely can have N copies of the same printing.
 *
 * In other words: merge = append. There's no per-card dedup; if you re-import the same CSV in
 * merge mode, you'll see double the cards. The user's responsibility is to import incremental
 * adds (a single pack, a recent purchase) rather than full collection re-exports.
 */
function mergeCards(existing: EnrichedCard[], incoming: EnrichedCard[]): EnrichedCard[] {
  return [...existing, ...incoming];
}

function buildStored(s: {
  cards: EnrichedCard[];
  fileName: string;
  scryfallHits: number;
  scryfallMisses: number;
  uploadedAt: number | null;
  importHistory: ImportHistoryEntry[];
  lists: ListDef[];
}): StoredCollection {
  return {
    cards: s.cards,
    fileName: s.fileName,
    scryfallHits: s.scryfallHits,
    scryfallMisses: s.scryfallMisses,
    uploadedAt: s.uploadedAt ?? Date.now(),
    importHistory: s.importHistory,
    lists: s.lists,
  };
}

function remapDeckAllocations(newCards: EnrichedCard[]): void {
  // Decks, then physical cubes, so a reimport orphans neither and a deck
  // never takes a copy a cube holds.
  remapAllAllocations(newCards);
}

/**
 * Binder analogue of remapDeckAllocations: re-resolve every binder's pins /
 * exclusions / manual order from their durable natural-key shadow against the
 * new collection.
 * `prevCards` is the collection BEFORE this mutation (still needed to backfill
 * legacy binders that predate the shadow). No-ops cleanly — only writes
 * `binders` when something actually changed, preserving the array reference so
 * the sync subscriber doesn't see a phantom mutation.
 */
function remapBinderRefs(prevCards: EnrichedCard[], newCards: EnrichedCard[]): void {
  const { binders } = useCollectionStore.getState();
  if (binders.length === 0) return;
  if (isPullPartial()) return oweBinderRemap();
  const result = reconcileBinderRefs(binders, newCards, prevCards);
  if (!result.changed) return;
  carryDerived('binder', binders, result.binders);
  useCollectionStore.setState({ binders: result.binders });
}

// What Undo reads to put deleted binders and lists back where they were.
const binderOrder = createOrderMemory();
const listOrder = createOrderMemory();

const binderIdsInOrder = (binders: BinderDef[]) =>
  [...binders].sort((a, b) => a.position - b.position).map((b) => b.id);
const listIdsInOrder = (lists: ListDef[]) =>
  [...lists].sort((a, b) => a.order - b.order).map((l) => l.id);

/**
 * Undo for deleteBinder/deleteBinders/deleteAllBinders: put each removed binder
 * back (pins, exclusions, manual order and every other field intact, since the
 * whole `BinderDef` was captured) among the CURRENT binders, then renumber.
 */
function restoreBinders(removed: BinderDef[]): void {
  const current = useCollectionStore.getState().binders;
  const byId = new Map([...removed, ...current].map((b) => [b.id, b]));
  const order = binderOrder.restore(
    binderIdsInOrder(current),
    removed.map((b) => b.id)
  );
  const now = Date.now();
  useCollectionStore.setState({
    binders: order.map((id, i) => {
      const b = byId.get(id)!;
      return b.position === i ? b : { ...b, position: i, updatedAt: now };
    }),
  });
  // A public binder comes back private (the delete unpublished it); say so.
  void noticeRestoredPrivate('binder', removed);
}

/**
 * Call both remap helpers in the correct order whenever the collection
 * cards array changes wholesale (import / delete / restore / clear).
 * `prev` is the cards array BEFORE the mutation; `next` is after.
 */
function remapCollectionDependents(prev: EnrichedCard[], next: EnrichedCard[]): void {
  remapDeckAllocations(next);
  remapBinderRefs(prev, next);
}

/** Open a binder from a toast action: select its tab, then route to it. */
function openBinder(binderId: string): void {
  useCollectionStore.getState().setActiveTab(binderId);
  appNavigate(`/collection/binders/${binderId}`);
}

/**
 * Surface binder auto-moves that a price refresh caused (T21 / E5). Binders are
 * rule-based, so a price crossing a threshold silently moves a card in or out —
 * this tells the user it happened. Per-move toasts (coalescing identical ones)
 * up to the viewport cap; beyond that, a single digest so a big refresh doesn't
 * silently drop moves off the top of the stack. Info tone; moves INTO a binder
 * carry a "View binder" action to the destination.
 */
function notifyBinderMoves(moves: BinderMove[]): void {
  if (moves.length === 0) return;

  if (moves.length > MAX_VISIBLE_TOASTS) {
    toast.show({
      message: `Prices updated. ${countCards(moves.length)} moved between binders.`,
      tone: 'info',
      actionLabel: 'View',
      onAction: () => appNavigate('/collection/binders'),
    });
    return;
  }

  for (const move of moves) {
    const message = formatBinderMoveMessage(move);
    const dest = move.toBinder;
    if (dest) {
      toast.show({
        message,
        tone: 'info',
        actionLabel: 'View binder',
        onAction: () => openBinder(dest.id),
      });
    } else {
      // Left a binder for the Uncategorized remainder — no destination to open,
      // so keep it a plain toast (which also lets identical moves coalesce).
      toast.show({ message, tone: 'info' });
    }
  }
}

/**
 * Persists only the lists kind. Used by list-only mutators so they don't
 * fan out to cards + importHistory unnecessarily (those are unchanged and
 * the per-row diff in persistKind would skip them anyway, but we avoid the
 * redundant IDB reads entirely). Mirrors the lazy-import pattern used by
 * the collection subscriber so the store→sync cycle stays broken.
 */
async function persistListsOnly(lists: ReadonlyArray<{ id: string }>): Promise<void> {
  try {
    const sync = await import('@/lib/sync');
    await sync.persistListsState(lists);
  } catch (err) {
    logger.warn('[store] Failed to persist lists:', err);
  }
}

/** `restoreBinders` for lists; each `ListDef` comes back with its entries. */
function restoreLists(removed: ListDef[]): void {
  const current = useCollectionStore.getState().lists;
  const byId = new Map([...removed, ...current].map((l) => [l.id, l]));
  const order = listOrder.restore(
    listIdsInOrder(current),
    removed.map((l) => l.id)
  );
  useCollectionStore.setState({ lists: order.map((id, i) => ({ ...byId.get(id)!, order: i })) });
  void persistListsOnly(useCollectionStore.getState().lists);
  // A public list comes back private (the delete unpublished it); say so.
  void noticeRestoredPrivate('list', removed);
}

/**
 * Undo for removeListEntry (and the list-entry half of moveListEntryToCollection):
 * reinsert `entry` at its captured index within its list — clamped, since the
 * list may have gained/lost entries since the toast fired. `cards`, when
 * given, replaces the collection in the same `setState` (moveListEntryToCollection's
 * undo needs cards and the entry restored atomically).
 */
function restoreListEntry(
  listId: string,
  entry: ListEntry,
  entryIndex: number,
  cards?: EnrichedCard[]
): void {
  const lists = useCollectionStore.getState().lists.map((l) => {
    if (l.id !== listId) return l;
    const entries = [...l.entries];
    const at = entryIndex < 0 ? entries.length : Math.min(entryIndex, entries.length);
    entries.splice(at, 0, entry);
    return { ...l, entries, updatedAt: Date.now() };
  });
  useCollectionStore.setState(cards !== undefined ? { lists, cards } : { lists });
  void persistListsOnly(useCollectionStore.getState().lists);
}

export const useCollectionStore = create<CollectionState>()(
  persist(
    (set, get) => ({
      cards: [],
      fileName: '',
      scryfallHits: 0,
      scryfallMisses: 0,
      uploadedAt: null,
      unresolvedNames: [],
      fetchErrors: [],
      detectedFormat: '',
      importHistory: [],
      hydrating: true,
      isLoading: false,
      isRefreshingPrices: false,
      priceRefreshProgress: null,
      pricesEverLoaded: false,
      error: null,
      activeTab: 'uncategorized',
      editingBinder: null,
      editingBinderSeed: null,
      search: '',

      // Persisted defaults
      binders: [],
      lists: [],

      // Card actions
      hydrateCards: async () => {
        try {
          const stored = await loadCollection();
          if (stored) {
            set({
              cards: stored.cards,
              fileName: stored.fileName,
              scryfallHits: stored.scryfallHits,
              scryfallMisses: stored.scryfallMisses,
              uploadedAt: stored.uploadedAt,
              importHistory: stored.importHistory,
              lists: stored.lists,
            });
          }
        } catch (err) {
          const msg = userMessage(
            err,
            "Couldn't load your saved collection on this device. Reload the page to try again."
          );
          set({ error: msg });
        } finally {
          set({ hydrating: false });
          const cards = get().cards;
          if (cards.length > 0) {
            remapDeckAllocations(cards);
          }
        }
      },

      importCards: async (response, fileName, mode, options) => {
        const uploadedAt = Date.now();
        const importId = newImportId();
        const existing = get().cards;
        const existingHistory = get().importHistory;
        // Imported cost basis arrives with no currency attached (ManaBox /
        // Moxfield exports don't say which one their purchase-price column is
        // in). The viewer's display currency is the best signal available for
        // what they paid in, so stamp it — absent reads as USD, which would
        // silently drop a EUR user's whole imported basis from the roll-up (see
        // `lib/collection/cost-basis.ts`). USD stays absent, since that IS the default.
        const basisCurrency = getCurrency();
        const stamped = response.cards.map((c) => ({
          ...c,
          importId,
          ...(c.acquiredPrice !== undefined && basisCurrency !== 'USD'
            ? { acquiredCurrency: basisCurrency }
            : {}),
        }));
        const collectionMode = mode === 'binder' ? 'merge' : mode;
        const newCards = collectionMode === 'merge' ? mergeCards(existing, stamped) : stamped;
        // A 'replace' import over a non-empty collection silently discards the
        // prior cards/history — snapshot it so we can offer an Undo. (First
        // imports and merges add rather than destroy, so they need none.)
        const replacedSnapshot =
          collectionMode === 'replace' && existing.length > 0
            ? captureCollectionSnapshot(get())
            : null;
        const entry: ImportHistoryEntry = {
          id: importId,
          name: fileName,
          count: response.cards.length,
          format: response.detectedFormat,
          addedAt: uploadedAt,
          ...(options?.isSample ? { isSample: true } : {}),
        };
        const importHistory =
          collectionMode === 'merge' && existing.length > 0 ? [...existingHistory, entry] : [entry];

        const stateUpdate: Partial<CollectionState> = {
          cards: newCards,
          fileName,
          scryfallHits: response.scryfallHits,
          scryfallMisses: response.scryfallMisses,
          unresolvedNames: response.unresolvedNames,
          fetchErrors: response.fetchErrors,
          detectedFormat: response.detectedFormat,
          uploadedAt,
          importHistory,
          error: null,
        };

        if (mode === 'binder' && options?.binderName) {
          const copyIds = stamped.map((c) => c.copyId);
          const now = Date.now();
          const binder: BinderDef = {
            id: newBinderId(),
            name: options.binderName,
            position: get().binders.length,
            filterGroups: [{ filter: {} }],
            sorts: [],
            pocketSize: options.binderLayout?.pocketSize ?? null,
            doubleSided: options.binderLayout?.doubleSided ?? false,
            fixedCapacity: options.binderLayout?.fixedCapacity ?? null,
            ...(options.binderLayout?.tradeable ? { tradeable: true } : {}),
            color: options.binderColor ?? '#6366f1',
            // Imported binders hold exactly the imported copies — 'manual' so
            // the empty filterGroups can't vacuum unrelated collection cards.
            mode: 'manual',
            pinnedCopyIds: copyIds,
            manualOrder: copyIds,
            createdAt: now,
            updatedAt: now,
          };
          stateUpdate.binders = [...get().binders, binder];
          stateUpdate.activeTab = binder.id;
        }

        set(stateUpdate);

        // Re-resolve binder pins/exclusions from their durable key shadow. This
        // is the headline recovery path: re-uploading a CSV after a cache/sync
        // loss mints new copyIds, and this re-binds the user's pins to the
        // equivalent new copies instead of silently dropping them.
        remapCollectionDependents(existing, newCards);

        try {
          // detachPush: resolve once the rows are on the device. A big import
          // is a many-request server push; it finishes in the background and
          // reports through the sync layer (header pill, push progress, toast)
          // so the panel can hand the collection back right away.
          await saveCollection(
            buildStored({
              cards: newCards,
              fileName,
              scryfallHits: response.scryfallHits,
              scryfallMisses: response.scryfallMisses,
              uploadedAt,
              importHistory,
              lists: get().lists,
            }),
            { detachPush: true }
          );
        } catch (err) {
          logger.warn('[store] Failed to persist collection:', err);
          // Only claim total loss when the CARDS row itself failed; a failure
          // limited to imports/lists means the cards are safely stored (F25).
          const failed = err instanceof SaveCollectionError ? err.kinds : ['cards'];
          set({
            error: failed.includes('cards')
              ? "Cards imported but couldn't be saved locally. They'll be lost if you refresh."
              : `Cards imported, but some data (${failed.join(', ')}) couldn't be saved locally.`,
          });
        }
        if (replacedSnapshot) {
          toast.show({
            message: 'Collection replaced on import.',
            tone: 'success',
            actionLabel: 'Undo',
            onAction: () => {
              void get().restoreCollectionSnapshot(replacedSnapshot);
            },
          });
        }
        return importId;
      },

      deleteImports: async (ids) => {
        if (ids.length === 0) return;
        const snap = captureCollectionSnapshot(get());
        const idSet = new Set(ids);
        const s = get();
        const remainingCards = s.cards.filter((c) => !c.importId || !idSet.has(c.importId));
        const remainingHistory = s.importHistory.filter((h) => !idSet.has(h.id));
        const removedCount = s.cards.length - remainingCards.length;
        set({
          cards: remainingCards,
          importHistory: remainingHistory,
          // Drop top-level metadata that referred to a since-removed import.
          ...(remainingHistory.length === 0
            ? {
                fileName: '',
                scryfallHits: 0,
                scryfallMisses: 0,
                uploadedAt: null,
                unresolvedNames: [],
                fetchErrors: [],
                detectedFormat: '',
              }
            : {}),
        });
        if (remainingCards.length < s.cards.length) {
          remapCollectionDependents(s.cards, remainingCards);
        }
        const wiped = remainingCards.length === 0 && remainingHistory.length === 0;
        try {
          if (wiped) {
            await clearCollection();
          } else {
            await saveCollection(buildStored({ ...get() }));
          }
        } catch (err) {
          logger.warn('[store] Failed to persist after deleteImports:', err);
          // A foreign tab (another tab took the device) writes nothing and reloads.
          if (!isForeignSession())
            set({
              error:
                "Cards removed in memory but couldn't be saved locally. They will reappear if you refresh the page.",
            });
        }
        if (removedCount > 0) {
          toast.show({
            message: `Removed ${removedCount} card${removedCount === 1 ? '' : 's'}`,
            tone: 'success',
            actionLabel: 'Undo',
            // Removing the last import wipes the lists too; any other leaves them.
            onAction: () => {
              void get()
                .restoreCollectionSnapshot(snap)
                .then(() => {
                  if (wiped) void noticeRestoredPrivate('list', snap.lists);
                });
            },
          });
        }
      },
      updateCard: async (copyId, updates) => {
        const s = get();
        const updated = s.cards.map((c) =>
          c.copyId === copyId ? { ...c, ...updates, copyId, updatedAt: Date.now() } : c
        );
        set({ cards: updated });
        try {
          await saveCollection(buildStored({ ...get() }));
        } catch (err) {
          logger.warn('[store] Failed to persist card update:', err);
        }
      },

      replaceAllCards: async (cards) => {
        const s = get();
        const newCopyIds = new Set(cards.map((c) => c.copyId));
        const lostCopy = s.cards.some((c) => !newCopyIds.has(c.copyId));
        set({ cards });
        if (lostCopy) {
          remapCollectionDependents(s.cards, cards);
        }
        try {
          await saveCollection(buildStored({ ...get() }));
        } catch (err) {
          logger.warn('[store] Failed to persist after replaceAllCards:', err);
          set({
            error:
              "Change saved in memory but couldn't be saved locally. It will be lost if you refresh the page.",
          });
        }
      },

      addCard: async (card, finish, extras) => {
        const qty = Math.max(1, Math.floor(extras?.quantity ?? 1));
        const now = Date.now();
        // A quick add (no extras object at all — the "+" on a search result)
        // gets the Add settings defaults; a picker add always passes its own
        // extras, even an empty-looking one for NM/English, so it's used
        // exactly as given and never re-defaulted here.
        const isQuickAdd = extras === undefined;
        const defaults = isQuickAdd ? useScannerSettings.getState() : null;
        // One resolution for the finish, shared with the add toast so the
        // toast always names what was saved.
        const landed = landedFinish(card, finish, isQuickAdd);
        const condition = extras?.condition ?? defaults?.defaultCondition;
        const language = extras?.language ?? defaults?.defaultLanguage;
        const rows = Array.from({ length: qty }, () => {
          const enriched = { ...scryfallToEnrichedCard(card, landed), updatedAt: now };
          if (condition && condition !== 'nm') enriched.condition = condition;
          if (language) enriched.language = language;
          if (extras?.proxy) enriched.proxy = true;
          return enriched;
        });
        // applyPrices is the proxy-to-$0 chokepoint; a real copy passes through.
        set({ cards: [...get().cards, ...applyPrices(rows)] });
        try {
          await saveCollection(buildStored({ ...get() }));
        } catch (err) {
          logger.warn('[store] Failed to persist after addCard:', err);
          set({
            error:
              "Card added in memory but couldn't be saved locally. It will be lost if you refresh the page.",
          });
        }
        return rows.map((r) => r.copyId);
      },

      refreshPrices: async (scryfallIds, opts) => {
        // Only a user-initiated refresh surfaces the progress pill; the silent
        // boot auto-refresh leaves `track` off so it never flashes on launch.
        const track = opts?.track ?? false;
        const s = get();
        if (s.cards.length === 0) return;

        const ids =
          scryfallIds && scryfallIds.length > 0
            ? Array.from(new Set(scryfallIds.filter(Boolean)))
            : Array.from(new Set(s.cards.map((c) => c.scryfallId).filter(Boolean)));
        if (ids.length === 0) return;

        const totalChunks = Math.ceil(ids.length / 1000);
        // Clear any banner left by a previous failed run: a refresh that now
        // succeeds must not leave the old error on screen. Nothing else cleared
        // it, so a one-off network blip's message persisted through every later
        // successful refresh until the user hit Dismiss.
        set({
          error: null,
          isRefreshingPrices: true,
          priceRefreshProgress: track ? { done: 0, total: totalChunks } : null,
        });
        try {
          // The server caps each request at 1000 printings, so page through the
          // collection in chunks. Without this, a large collection only ever
          // prices its first 1000 unique printings — and *which* 1000 depends on
          // array order, so two devices price different subsets and show $0 on
          // different cards. priceLimiter is 30 req/min, so even a ~20k-printing
          // collection (20 requests) stays well under the cap.
          const PRICE_CHUNK = 1000;
          // The server returns a price per FINISH for each printing (foil and
          // non-foil of the same printing differ); each value is already
          // fallback-resolved server-side. `usdFoil`/`usdEtched` are absent from
          // a pre-finish server — those cards just degrade to the non-foil
          // price. `eur*` are absent from a pre-EUR server — those entries stay
          // eur-less, which an EUR viewer counts as stale (see PriceEntry).
          type FinishPrices = Record<
            string,
            {
              usd: number;
              usdFoil?: number;
              usdEtched?: number;
              eur?: number;
              eurFoil?: number;
              eurEtched?: number;
              pricedAt: number;
            }
          >;
          // Fan a printing's per-finish prices out to finish-keyed cache entries.
          // A finish with no price in EITHER currency stays unkeyed so the card
          // keeps counting as stale rather than freezing at $0. A finish priced
          // in only one currency IS written (the other currency shows an honest
          // dash and retries on the next daily staleness pass).
          const fanOut = (src: FinishPrices): Record<string, PriceEntry> => {
            const e: Record<string, PriceEntry> = {};
            const put = (
              key: string,
              usd: number | undefined,
              eur: number | undefined,
              at: number
            ) => {
              if (!(usd ?? 0) && !(eur ?? 0)) return;
              e[key] = { usd: usd ?? 0, pricedAt: at };
              if (eur !== undefined) e[key].eur = eur;
            };
            for (const [id, p] of Object.entries(src)) {
              put(priceKey(id, 'nonfoil'), p.usd, p.eur, p.pricedAt);
              put(priceKey(id, 'foil'), p.usdFoil, p.eurFoil, p.pricedAt);
              put(priceKey(id, 'etched'), p.usdEtched, p.eurEtched, p.pricedAt);
            }
            return e;
          };
          // Fetch one chunk, retrying transient failures before giving up. Cold
          // price lookups take tens of seconds, so TWO classes of failure are
          // expected and recoverable — and BOTH must retry or a whole refresh
          // aborts on a blip:
          //   - the fetch rejects: a dropped connection on a flaky mobile link,
          //     the abort timeout, or the browser's own
          //     layer reusing a pooled keep-alive socket the server already
          //     half-closed;
          //   - the response is a transient gateway/server status
          //     (429/502/503/504): Fly cold-starting, mid-restart, or a redeploy,
          //     or an upstream Scryfall 5xx forwarded through.
          // The old code retried only the first and surfaced every HTTP error at
          // once — so a boot-time refresh on native (fired the instant the app
          // resumes, often against a still-cold backend) threw a bare 502 that
          // the always-warm web app rarely hit. /api/import already retries these
          // exact statuses; this brings price refresh in line. A non-transient
          // 4xx still fails fast — retrying a bad body just fails again.
          const sleep = (ms: number) =>
            ms <= 0 ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, ms));
          // True once a chunk brings an image stamp newer than this device had
          // (see card-image-versions): the stores re-apply them after the run.
          let imagesMoved = false;
          const fetchChunk = async (batch: string[]): Promise<FinishPrices> => {
            for (let attempt = 0; ; attempt++) {
              let res: { ok: boolean; status: number; body: unknown };
              try {
                // The body read is inside the timeout too: a stalled body
                // used to hang the refresh with the clock already stopped.
                res = await fetchWithAbortTimeout(
                  '/api/refresh-prices',
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scryfallIds: batch }),
                  },
                  PRICE_REQUEST_TIMEOUT_MS,
                  'Price refresh timed out.',
                  async (r) => ({
                    ok: r.ok,
                    status: r.status,
                    body: r.ok ? await r.json() : await r.json().catch(() => ({})),
                  })
                );
              } catch (err) {
                if (attempt >= PRICE_RETRY_DELAYS_MS.length) throw err;
                await sleep(PRICE_RETRY_DELAYS_MS[attempt]);
                continue;
              }
              if (res.ok) {
                const json = res.body as {
                  prices: FinishPrices;
                  releasedAt?: Record<string, string>;
                  imageVersions?: Record<string, string>;
                };
                // Per-printing release dates ride along on this response (see
                // the route). They need none of the reconciliation prices do —
                // immutable, device-local, absent-means-unknown — so they land
                // in their own cache here and the rest of this flow ignores
                // them. Absent from a pre-release-date server: those cards just
                // keep dating from their set/drop.
                if (json.releasedAt) setReleaseDates(json.releasedAt);
                if (json.imageVersions && setImageVersions(json.imageVersions)) imagesMoved = true;
                return json.prices;
              }
              const body = res.body as { error?: string };
              const err = new Error(
                body.error || "The price service isn't responding. Try again in a moment."
              );
              if (
                !PRICE_RETRYABLE_STATUS.has(res.status) ||
                attempt >= PRICE_RETRY_DELAYS_MS.length
              )
                throw err;
              await sleep(PRICE_RETRY_DELAYS_MS[attempt]);
            }
          };

          // Snapshot binder membership BEFORE any price is applied this run: the
          // auto-move diff compares against this pristine "before".
          const beforeCards = get().cards;
          // A publish re-renders and re-routes the whole collection, and writing
          // the price cache rewrites all of it, so a run does each once. A first
          // fill does both per chunk: nothing shows a price until then.
          const firstFill = !beforeCards.some((c) => c.pricedAt);
          const prices: FinishPrices = {};
          let waiting: FinishPrices = {};
          const cacheWaiting = () => {
            setPrices(fanOut(waiting));
            waiting = {};
          };
          const publishWaiting = () => {
            if (Object.keys(waiting).length === 0) return;
            cacheWaiting();
            set({ cards: applyPrices(get().cards) });
          };
          // A page closed mid-run keeps the chunks already fetched.
          const page = typeof window === 'undefined' ? undefined : window;
          page?.addEventListener('pagehide', cacheWaiting);
          try {
            for (let i = 0; i < ids.length; i += PRICE_CHUNK) {
              const batchPrices = await fetchChunk(ids.slice(i, i + PRICE_CHUNK));
              Object.assign(prices, batchPrices);
              Object.assign(waiting, batchPrices);
              if (firstFill) publishWaiting();
              if (track)
                set({ priceRefreshProgress: { done: i / PRICE_CHUNK + 1, total: totalChunks } });
            }
          } catch (err) {
            // A later chunk's network drop must not discard the prices already
            // fetched: that left a whole collection stuck at $0 on a flaky link.
            publishWaiting();
            throw err;
          } finally {
            page?.removeEventListener('pagehide', cacheWaiting);
          }

          // Prices are device-local reference data — write them to the on-device
          // price cache (NOT the sync path) and re-merge onto the in-memory
          // cards. No enqueue, no server push, no IDB-synced-row write: a price
          // refresh must not touch sync at all (that was the ~12k-row re-push
          // churn + the boot OOM).
          const requested = new Set(ids);
          const now = Date.now();
          const entries = fanOut(prices);
          // For requested copies the server returned no price for, carry over a
          // POSITIVE last-known value (keyed by their own finish) with a fresh
          // pricedAt so a transient server miss doesn't flash $0. Prefer the
          // prior cache entry (it keeps BOTH currencies); a card with no entry
          // at all falls back to its carried legacy row price, which predates
          // EUR support and is therefore a USD number — never write it under
          // EUR. A copy whose current price is $0 (never priced, or the server
          // cache was cold when this device last refreshed) is deliberately
          // left UNSEEDED: stamping it fresh would mark it "not stale" and
          // freeze it at $0 forever, so it must stay stale and get retried on
          // the next refresh.
          for (const c of get().cards) {
            const id = c.scryfallId;
            if (!id || !requested.has(id)) continue;
            const key = priceKey(id, c.finish);
            if (key in entries) continue;
            const prev = getPrice(id, c.finish);
            if (prev && (prev.usd > 0 || (prev.eur ?? 0) > 0)) {
              entries[key] = { ...prev, pricedAt: now };
            } else if (!prev && !c.proxy && !holdsPriceOverride(c) && getCurrency() === 'USD') {
              // What the card reads once `entries` apply: a foil with no price
              // of its own reads the non-foil one.
              const usd = entries[id]?.usd ?? c.purchasePrice ?? 0;
              if (usd > 0) entries[key] = { usd, pricedAt: now };
            }
          }
          setPrices(entries);
          const afterCards = applyPrices(get().cards);
          set({ cards: afterCards });
          // Lazy: the module imports this store back.
          if (imagesMoved)
            void import('@/lib/cards/refresh-image-versions')
              .then((m) => m.applyImageVersionsToStores())
              .catch((err) => logger.warn('[images] apply after price refresh failed:', err));

          // Rule-based binders re-route silently when a price crosses a
          // threshold — diff membership old↔new and tell the user what moved.
          // Allocations are passed through so the diff matches the live view
          // (copies hidden via hideDeckAllocated don't "move"). Device-local,
          // no sync touched.
          const allocated = new Set(
            buildAllocationMap(useDecksStore.getState().decks, useCubeStore.getState().saved).keys()
          );
          // Decorate with oracle tags so moves into/out of a tag-ruled binder
          // are detected (no-op unless a binder uses one). Tags are name-derived
          // and price-invariant, so this only matters when a tag binder's
          // membership hinges on routing priority against a price-ruled binder.
          const moveBinders = get().binders;
          let beforeForMoves = beforeCards;
          let afterForMoves = afterCards;
          if (bindersUseTags(moveBinders)) {
            await ensureCardTags();
            beforeForMoves = decorateWithTags(beforeCards);
            afterForMoves = decorateWithTags(afterCards);
          }
          notifyBinderMoves(
            computeBinderMoves(beforeForMoves, afterForMoves, moveBinders, {
              allocatedCopyIds: allocated,
            })
          );

          // E76 value pulse: log today's total value into the device-local
          // history (one point per day, never synced). Piggybacks this tick
          // because prices move at most daily — never a server cron. Best
          // effort: a missing/blocked IndexedDB must not fail the refresh.
          // The refresh's own market move rides along, so the day's point can
          // tell a price change from an import (the headline delta splits them).
          // A $0 total is a refresh that priced nothing, not a worthless
          // collection, and the log reads $0 as "the collection was deleted"
          // (sinceLastReset), so it would wipe the trend off every surface.
          const refreshedTotal = afterCards.reduce((sum, c) => sum + (c.purchasePrice ?? 0), 0);
          // Half a pulled collection: the prices are cached, nothing is recorded.
          if (isPullPartial()) return;
          if (refreshedTotal > 0) {
            recordValueSnapshot(
              refreshedTotal,
              Date.now(),
              computeMarketMove(beforeCards, afterCards)
            ).catch(() => {});
          }
          // E133 value movers: same tick, same before/after pair the binder
          // diff uses — per-card deltas into the device-local movers log.
          recordDailyMovers(computeMovers(beforeCards, afterCards)).catch(() => {});
          // T117 price-target alerts: same tick — prices just landed in the
          // cache, so this is the one place a crossing can be detected.
          notifyPriceTargetHits(filterNewPriceTargetHits(findPriceTargetHits(get().lists)));
          // E1102: owned-card spike / dip alerts, off until switched on in Settings.
          notifyOwnedPriceAlerts(
            findOwnedPriceAlerts(beforeCards, afterCards, useOwnedAlertStore.getState().settings)
          );
        } catch (err) {
          const msg = userMessage(err, "Couldn't refresh prices. Try again in a moment.");
          logger.warn('[store] refreshPrices failed:', err);
          set({ error: msg });
          // Re-throw so callers can tell success from failure. SettingsPage's
          // handler shows a truthful success/error toast; the lone background
          // caller (autoRefreshStalePrices) swallows it. Without this, a failed
          // refresh resolved cleanly and lit the "Prices refreshed." toast.
          throw err instanceof Error ? err : new Error(msg);
        } finally {
          set({ isRefreshingPrices: false, priceRefreshProgress: null });
        }
      },

      reapplyCardPrices: () => {
        set({ cards: applyPrices(get().cards) });
      },

      autoRefreshStalePrices: async () => {
        // B3-02: wrap the whole body so every exit path below — no cards,
        // already refreshing, offline, nothing stale, throttled, or a
        // completed refresh — marks pricing "resolved" for this boot. Until
        // then, a $0 card is "haven't checked yet," not a confirmed price.
        try {
          const s = get();
          if (s.isRefreshingPrices) return;
          if (s.cards.length === 0) {
            // Boot-time catch-all for a collection emptied somewhere the local
            // subscriber below can't see — most importantly a DELETE that arrived
            // as a sync tombstone from another device, which lands under the
            // applyingServer guard. Records $0 (no-op on a never-used log) and
            // stops: there is nothing to price.
            void recordCollectionSnapshot(0).catch(() => {});
            return;
          }
          // …and the same catch-all for a collection that came BACK. The store
          // subscriber records cards as they arrive, but skips a $0 total (cards
          // whose prices aren't applied yet), and prices restored fresh from the
          // device cache make the refresh below return early, so neither one
          // writes. Without this, a log left at
          // $0 by a delete (or by this function's own empty branch firing in the
          // window before the first pull lands) stays $0 until a price goes stale
          // a day later, and the hero reports $0 for a collection you can see.
          // App.tsx re-fires this when the collection becomes non-empty, which is
          // what makes it a correction rather than a boot-order gamble.
          const total = s.cards.reduce((sum, c) => sum + (c.purchasePrice ?? 0), 0);
          // A $0 total here is an unpriced collection, not a worthless one —
          // logging it would poison today's point; the refresh below fills the
          // prices in and records the real one.
          if (total > 0 && !isPullPartial()) {
            void recordCollectionSnapshot(total).catch(() => {});
          }

          // Never reach for the network when we know we're offline. (navigator is
          // absent in the node test env; treat that as "online" so logic is testable.)
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

          const now = Date.now();
          // Only the printings priced over a day ago or never priced: one card
          // without a price date must not re-ask for the whole collection.
          const stale = stalePrintingIds(s.cards, PRICE_STALE_MS, now);
          if (stale.length === 0) return;

          // Device-local attempt throttle: skip if we already tried recently, so a
          // failed/offline run (or a quick remount) can't hammer the endpoint.
          try {
            const last = Number(localStorage.getItem(PRICE_REFRESH_LS_KEY)) || 0;
            if (now - last < PRICE_REFRESH_RETRY_MS) return;
            localStorage.setItem(PRICE_REFRESH_LS_KEY, String(now));
          } catch {
            // localStorage unavailable (private mode / SSR) — fall through and
            // still refresh; the in-flight isRefreshingPrices guard prevents overlap.
          }

          // A fresh device that just synced has a whole collection of unpriced
          // ($0) cards; show the progress pill on that first fill so it reads as
          // "Refreshing prices" instead of a silent wall of $0 (the thing that
          // looked broken). Routine daily staleness — where most cards are
          // already priced — stays silent so the pill never flashes on a normal
          // launch.
          const noPrices = s.cards.every((c) => !((c.purchasePrice ?? 0) > 0));

          // Background best-effort: refreshPrices re-throws on failure, but a
          // stale-price auto-refresh the user never asked for must stay silent —
          // swallowing the rejection is not enough, because refreshPrices has
          // already written the message into `error`, which CollectionPage renders
          // as a banner. On native that surfaced the raw OkHttp exception string
          // ('Unable to resolve host "spellcontrol.com"…') on launch whenever the
          // radio hadn't finished re-associating before the boot refresh fired.
          // Un-set what we swallow; the next stale check (or a manual refresh,
          // which DOES surface its error) retries.
          try {
            await get().refreshPrices(stale, { track: noPrices });
          } catch {
            set({ error: null });
          }
        } finally {
          set({ pricesEverLoaded: true });
        }
      },

      clearCards: async () => {
        const snap = captureCollectionSnapshot(get());
        const prevCards = get().cards;
        set({
          cards: [],
          fileName: '',
          scryfallHits: 0,
          scryfallMisses: 0,
          uploadedAt: null,
          unresolvedNames: [],
          fetchErrors: [],
          detectedFormat: '',
          importHistory: [],
          error: null,
        });
        // Empties each binder's resolved pinnedCopyIds but RETAINS the durable
        // pinnedKeys, so re-importing the same collection restores the pins
        // rather than clearing them forever.
        remapCollectionDependents(prevCards, []);
        try {
          await clearCollection();
        } catch (err) {
          logger.warn('[store] Failed to clear cache:', err);
          set({
            error:
              "Collection cleared in memory but couldn't be cleared locally. It may reappear if you refresh the page.",
          });
        }
        // Offer one-shot undo of this hard-to-reverse wipe.
        if (snapshotHasContent(snap)) {
          toast.show({
            message: 'Collection cleared.',
            tone: 'success',
            actionLabel: 'Undo',
            // The wipe deleted every list, so a public one comes back private.
            onAction: () => {
              void get()
                .restoreCollectionSnapshot(snap)
                .then(() => noticeRestoredPrivate('list', snap.lists));
            },
          });
        }
      },

      setLoading: (loading) => set({ isLoading: loading }),
      setError: (err) => set({ error: err }),

      buildBackupSnapshot: () => {
        const s = get();
        const collection: StoredCollection | null =
          s.cards.length > 0
            ? {
                cards: s.cards,
                fileName: s.fileName,
                scryfallHits: s.scryfallHits,
                scryfallMisses: s.scryfallMisses,
                uploadedAt: s.uploadedAt ?? Date.now(),
                importHistory: s.importHistory,
                lists: s.lists,
              }
            : null;
        return { collection, binders: s.binders };
      },

      restoreFromBackup: async (backup) => {
        const collection = backup.collection;
        const uploadedAt = collection?.uploadedAt ?? Date.now();
        const restoredHistory: ImportHistoryEntry[] = collection?.importHistory ?? [];
        const prevCards = get().cards;

        // v2 backups carry decks; v1 (and the binder-scoped exports, which
        // stay v1) omit the field, meaning "leave decks alone". When present,
        // replace wholesale like cards/binders below — the store's own decks
        // subscriber (persistDecksState) pushes the change normally, same
        // last-write-wins semantics as every other restored kind. Set BEFORE
        // remapCollectionDependents so its remapAllocations call remaps the
        // restored decks against the restored collection, not the old ones.
        if (backup.decks) {
          useDecksStore.setState({ decks: backup.decks });
        }

        // Cubes follow the same contract: absent = leave alone, present =
        // replace wholesale. The cube store's own subscriber
        // (persistCubesState) pushes the change through the normal sync path.
        // A working result that pointed at a cube the backup drops is cleared
        // so the view never claims a cube that no longer exists.
        if (backup.cubes) {
          const restored = backup.cubes;
          useCubeStore.setState((s) => ({
            saved: restored,
            ...(s.loadedId && !restored.some((c) => c.id === s.loadedId)
              ? { result: null, loadedId: null }
              : {}),
          }));
        }

        set({
          cards: collection?.cards ?? [],
          fileName: collection?.fileName ?? '',
          scryfallHits: collection?.scryfallHits ?? 0,
          scryfallMisses: collection?.scryfallMisses ?? 0,
          unresolvedNames: [],
          fetchErrors: [],
          detectedFormat: '',
          uploadedAt: collection ? uploadedAt : null,
          importHistory: restoredHistory,
          lists: collection?.lists ?? [],
          binders: backup.binders,
          activeTab: backup.binders[0]?.id ?? 'uncategorized',
          error: null,
        });

        remapCollectionDependents(prevCards, collection?.cards ?? []);

        if (collection) {
          try {
            // Same bulk path as importCards: on the device now, server push
            // in the background.
            await saveCollection(buildStored({ ...get() }), { detachPush: true });
          } catch (err) {
            logger.warn('[store] Failed to persist restored collection:', err);
            set({
              error:
                "Backup restored to memory but couldn't be saved locally. It will be lost if you refresh the page.",
            });
          }
        } else {
          try {
            await clearCollection();
          } catch (err) {
            logger.warn('[store] Failed to clear cache during restore:', err);
          }
        }
      },

      restoreCollectionSnapshot: async (snap) => {
        const prevCards = get().cards;
        set({
          cards: snap.cards,
          fileName: snap.fileName,
          scryfallHits: snap.scryfallHits,
          scryfallMisses: snap.scryfallMisses,
          unresolvedNames: snap.unresolvedNames,
          // Snapshots predate/omit the retry bucket — a restored collection has
          // no pending degraded import to retry.
          fetchErrors: [],
          detectedFormat: snap.detectedFormat,
          uploadedAt: snap.uploadedAt,
          importHistory: snap.importHistory,
          lists: snap.lists,
          error: null,
        });
        // Deck allocations and binder pins re-derive deterministically from the
        // restored cards (binders keep their durable key shadow), so restoring
        // just the collection slice reproduces the prior deck/binder state —
        // same self-healing path as importCards / restoreFromBackup.
        remapCollectionDependents(prevCards, snap.cards);
        try {
          if (
            snap.cards.length === 0 &&
            snap.importHistory.length === 0 &&
            snap.lists.length === 0
          ) {
            await clearCollection();
          } else {
            await saveCollection(buildStored({ ...get() }));
          }
        } catch (err) {
          logger.warn('[store] Failed to persist restored collection:', err);
          set({
            error:
              "Undo applied in memory but couldn't be saved locally. It will be lost if you refresh the page.",
          });
        }
      },

      // Binder card customization actions
      pinCardToBinder: (binderId, copyId) => {
        let added = false;
        const cards = get().cards;
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== binderId) return b;
            const existing = b.pinnedCopyIds ?? [];
            if (existing.includes(copyId)) return b;
            added = true;
            // Durable keys are the source of truth: append this copy's key and
            // re-derive ids. Never reconstructs keys from ids, so an existing
            // orphan-retained pin survives this mutation (the keysForIds bug).
            const { keys, ids } = addRef(b.pinnedKeys, existing, copyId, cards);
            // No mode change here. This used to flip a rules binder to manual
            // when the card broke its rules, which paused the rules and sent
            // every rule-matched card out of the binder (8 mana rocks left
            // "Mana rocks" to make room for one commander).
            return { ...b, pinnedCopyIds: ids, pinnedKeys: keys, updatedAt: Date.now() };
          }),
        }));
        return added;
      },

      removeCardFromBinder: (binderId, copyId, isRuleMatched) => {
        const cards = get().cards;
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== binderId) return b;
            if (isRuleMatched) {
              const excluded = b.excludedCopyIds ?? [];
              if (excluded.includes(copyId)) return b;
              // Exclude = add to the exclusion ref (same model as a pin).
              const { keys, ids } = addRef(b.excludedKeys, excluded, copyId, cards);
              return {
                ...b,
                excludedCopyIds: ids,
                excludedKeys: keys,
                updatedAt: Date.now(),
              };
            } else {
              // Drop this copy's slot from both the pin and manual-order refs:
              // one key occurrence each, every other key (incl. orphans) kept.
              const pin = removeRef(b.pinnedKeys, b.pinnedCopyIds, copyId, cards);
              const hasManual = (b.manualOrder?.length ?? 0) > 0 || (b.manualKeys?.length ?? 0) > 0;
              const man = hasManual ? removeRef(b.manualKeys, b.manualOrder, copyId, cards) : null;
              return {
                ...b,
                pinnedCopyIds: pin.ids,
                pinnedKeys: pin.keys,
                ...(man ? { manualOrder: man.ids, manualKeys: man.keys } : {}),
                updatedAt: Date.now(),
              };
            }
          }),
        }));
      },

      restoreExcludedCard: (binderId, copyId) => {
        const cards = get().cards;
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== binderId) return b;
            const { keys, ids } = removeRef(b.excludedKeys, b.excludedCopyIds, copyId, cards);
            return {
              ...b,
              excludedCopyIds: ids,
              excludedKeys: keys,
              updatedAt: Date.now(),
            };
          }),
        }));
      },

      acknowledgeBinderCard: (binderId, key, direction, card, counterpartBinderId) => {
        const opposite = direction === 'added' ? 'removed' : 'added';
        set((s) => ({
          binders: s.binders.map((b) => {
            const dir =
              b.id === binderId ? direction : b.id === counterpartBinderId ? opposite : undefined;
            if (!dir || !b.lastReviewedSnapshot) return b;
            return {
              ...b,
              lastReviewedSnapshot: acknowledgeInSnapshot(
                b.lastReviewedSnapshot,
                key,
                dir,
                card,
                referencedLegalityFormats(s.binders)
              ),
              updatedAt: Date.now(),
            };
          }),
        }));
      },

      setBinderMode: (binderId, mode) => {
        set((s) => ({
          binders: s.binders.map((b) =>
            b.id !== binderId ? b : { ...b, mode, updatedAt: Date.now() }
          ),
        }));
      },

      setBinderManualOrder: (binderId, order) => {
        const cards = get().cards;
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== binderId) return b;
            if (!order) {
              // Clearing manual order → drop the durable shadow with it.
              return { ...b, manualOrder: undefined, manualKeys: undefined, updatedAt: Date.now() };
            }
            // Capture the durable key shadow at order time so a custom
            // arrangement survives a collection round-trip before the next
            // reconcile. Order is preserved exactly; keys mirror it 1:1.
            const { keys, ids } = setOrderRefs(order, cards);
            return { ...b, manualOrder: ids, manualKeys: keys, updatedAt: Date.now() };
          }),
        }));
      },

      seedManualOrder: (binderId, currentCardIds) => {
        const cards = get().cards;
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== binderId) return b;
            const { keys, ids } = setOrderRefs(currentCardIds, cards);
            return { ...b, manualOrder: ids, manualKeys: keys, updatedAt: Date.now() };
          }),
        }));
      },

      // List actions
      createList: (name, rule, kind) => {
        const id =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `list-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const now = Date.now();
        const lists = get().lists;
        const def: ListDef = {
          id,
          name: clampListName(name) || 'Untitled',
          entries: [],
          order: lists.length,
          createdAt: now,
          updatedAt: now,
          ...(rule ? { rule } : {}),
          // Absent = want (back-compat with pre-kind lists), so only store
          // the non-default.
          ...(kind === 'tracking' ? { kind } : {}),
        };
        set({ lists: [...lists, def] });
        void persistListsOnly(get().lists);
        return id;
      },
      setListRule: (id, rule) => {
        set({
          lists: get().lists.map((l) => (l.id === id ? { ...l, rule, updatedAt: Date.now() } : l)),
        });
        void persistListsOnly(get().lists);
      },
      setListKind: (id, kind) => {
        set({
          lists: get().lists.map((l) =>
            l.id === id
              ? {
                  ...l,
                  ...(kind === 'tracking' ? { kind } : { kind: undefined }),
                  updatedAt: Date.now(),
                }
              : l
          ),
        });
        void persistListsOnly(get().lists);
      },
      renameList: (id, name) => {
        set({
          lists: get().lists.map((l) =>
            l.id === id ? { ...l, name: clampListName(name) || l.name, updatedAt: Date.now() } : l
          ),
        });
        void persistListsOnly(get().lists);
      },
      reorderLists: (orderedIds) => {
        const byId = new Map(get().lists.map((l) => [l.id, l]));
        const reordered = orderedIds
          .map((id, i) => {
            const l = byId.get(id);
            return l ? { ...l, order: i } : null;
          })
          .filter((l): l is ListDef => l !== null);
        set({ lists: reordered });
        void persistListsOnly(get().lists);
      },
      deleteList: (id) => {
        const removed = get().lists.find((l) => l.id === id);
        if (!removed) return;
        listOrder.remember(listIdsInOrder(get().lists));
        set({
          lists: get()
            .lists.filter((l) => l.id !== id)
            .map((l, i) => ({ ...l, order: i })),
        });
        void persistListsOnly(get().lists);
        toast.show({
          message: `Deleted ${removed.name}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreLists([removed]),
        });
      },
      deleteLists: (ids) => {
        const idSet = new Set(ids);
        const removed = get().lists.filter((l) => idSet.has(l.id));
        if (removed.length === 0) return;
        listOrder.remember(listIdsInOrder(get().lists));
        set({
          lists: get()
            .lists.filter((l) => !idSet.has(l.id))
            .map((l, i) => ({ ...l, order: i })),
        });
        void persistListsOnly(get().lists);
        toast.show({
          message: `Deleted ${removed.length} list${removed.length === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreLists(removed),
        });
      },
      deleteAllLists: () => {
        const removed = get().lists;
        if (removed.length === 0) return;
        listOrder.remember(listIdsInOrder(get().lists));
        set({ lists: [] });
        void persistListsOnly([]);
        toast.show({
          message: `Deleted ${removed.length} list${removed.length === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreLists(removed),
        });
      },
      addListEntry: async (listId, card, quantity) => {
        const entry = makeListEntry(card, quantity);
        set({
          lists: get().lists.map((l) =>
            l.id === listId ? { ...l, entries: [...l.entries, entry], updatedAt: Date.now() } : l
          ),
        });
        await persistListsOnly(get().lists);
      },
      addListEntries: async (listId, cards) => {
        const list = get().lists.find((l) => l.id === listId);
        if (!list) return { added: 0, skipped: 0 };
        // Dedup by printing+finish — the same identity the collection table
        // rolls duplicate copies into. finish is always set on a ListEntry, so
        // the nonfoil fallback only guards malformed legacy data.
        const keyOf = (e: Pick<ListEntry, 'scryfallId' | 'finish'>) =>
          `${e.scryfallId}:${e.finish ?? 'nonfoil'}`;
        const seen = new Set(list.entries.map(keyOf));
        const fresh: ListEntry[] = [];
        let skipped = 0;
        for (const { card, quantity } of cards) {
          const entry = makeListEntry(card, quantity ?? 1);
          const k = keyOf(entry);
          if (seen.has(k)) {
            skipped += 1;
            continue;
          }
          seen.add(k);
          fresh.push(entry);
        }
        if (fresh.length === 0) return { added: 0, skipped };
        set({
          lists: get().lists.map((l) =>
            l.id === listId ? { ...l, entries: [...l.entries, ...fresh], updatedAt: Date.now() } : l
          ),
        });
        await persistListsOnly(get().lists);
        return { added: fresh.length, skipped };
      },
      updateListEntry: async (listId, entryId, patch) => {
        set({
          lists: get().lists.map((l) =>
            l.id === listId
              ? {
                  ...l,
                  updatedAt: Date.now(),
                  entries: l.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
                }
              : l
          ),
        });
        await persistListsOnly(get().lists);
      },
      removeListEntry: async (listId, entryId) => {
        const list = get().lists.find((l) => l.id === listId);
        const entryIndex = list?.entries.findIndex((e) => e.id === entryId) ?? -1;
        const entry = entryIndex === -1 ? undefined : list!.entries[entryIndex];
        if (!entry) return;
        set({
          lists: get().lists.map((l) =>
            l.id === listId
              ? { ...l, entries: l.entries.filter((e) => e.id !== entryId), updatedAt: Date.now() }
              : l
          ),
        });
        await persistListsOnly(get().lists);
        toast.show({
          message: `Removed ${entry.name}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreListEntry(listId, entry, entryIndex),
        });
      },
      moveListEntryToCollection: async (listId, entryId) => {
        const list = get().lists.find((l) => l.id === listId);
        const entryIndex = list?.entries.findIndex((e) => e.id === entryId) ?? -1;
        const entry = entryIndex === -1 ? undefined : list!.entries[entryIndex];
        if (!entry) return;
        const newOwned = entryToCards(entry);
        const newIds = new Set(newOwned.map((c) => c.copyId));
        const cards = [...get().cards, ...newOwned];
        set({
          cards,
          lists: get().lists.map((l) =>
            l.id === listId
              ? { ...l, entries: l.entries.filter((e) => e.id !== entryId), updatedAt: Date.now() }
              : l
          ),
        });
        remapDeckAllocations(cards);
        await get().persistCollection();
        toast.show({
          message: `Moved ${entry.name} to your collection`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => {
            // The move minted brand-new copyIds (lib/collection/lists.ts:entryToCards), so
            // undo can drop exactly those — unambiguous even if the user has
            // since done other things to the collection. Re-running the same
            // remap this action ran forward re-resolves any deck/cube slot
            // that bound to one of them back to its prior state (the remap is
            // a pure re-resolve against the live collection, not a ratchet).
            const revertedCards = useCollectionStore
              .getState()
              .cards.filter((c) => !newIds.has(c.copyId));
            restoreListEntry(listId, entry, entryIndex, revertedCards);
            remapDeckAllocations(revertedCards);
            void useCollectionStore.getState().persistCollection();
          },
        });
      },
      persistCollection: async () => {
        try {
          await saveCollection(buildStored({ ...get() }));
        } catch (err) {
          logger.warn('[store] Failed to persist collection:', err);
          set({
            error:
              "Change saved in memory but couldn't be saved locally. It will be lost if you refresh the page.",
          });
        }
      },

      // Binder actions
      loadSampleBinders: async (importResponse) => {
        // When an importResponse is supplied, add the bundled starter pack
        // alongside the binders (tagged isSample in history). Otherwise the
        // caller already has a real collection and only wants the binder defs.
        if (importResponse) {
          const mode: ImportMode = get().cards.length > 0 ? 'merge' : 'replace';
          await get().importCards(importResponse, SAMPLE_IMPORT_LABEL, mode, { isSample: true });
        }

        const now = Date.now();
        const startPosition = get().binders.length;
        const created: BinderDef[] = SAMPLE_BINDERS.map((tpl, i) => ({
          ...tpl.input,
          id: newBinderId(),
          position: startPosition + i,
          createdAt: now,
          updatedAt: now,
        }));
        set((s) => ({
          binders: [...s.binders, ...created],
          activeTab: created[0]?.id ?? s.activeTab,
        }));
        return created.map((b) => b.id);
      },

      createBinder: (input) => {
        const now = Date.now();
        const created: BinderDef = {
          ...input,
          id: newBinderId(),
          position: get().binders.length,
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({ binders: [...s.binders, created], activeTab: created.id }));
        track('binder_created');
        return created;
      },

      createBinders: (inputs) => {
        if (inputs.length === 0) return [];
        const now = Date.now();
        const startPosition = get().binders.length;
        const created: BinderDef[] = inputs.map((input, i) => ({
          ...input,
          id: newBinderId(),
          position: startPosition + i,
          createdAt: now,
          updatedAt: now,
        }));
        set((s) => ({
          binders: [...s.binders, ...created],
          activeTab: created[0]?.id ?? s.activeTab,
        }));
        for (let i = 0; i < created.length; i++) track('binder_created');
        return created;
      },

      updateBinder: (id, input) => {
        set((s) => ({
          binders: s.binders.map((b) => {
            if (b.id !== id) return b;
            const next: BinderDef = { ...b, ...input, id: b.id, updatedAt: Date.now() };
            // Rule edits are intent, not drift: if a rules-mode binder's
            // filterGroups changed, the new membership IS the new baseline —
            // clear the snapshot so BinderDriftBanner's auto-baseline effect
            // re-stamps current membership on next view, instead of diffing
            // against rules that no longer apply.
            const isRulesMode = (input.mode ?? b.mode) !== 'manual';
            if (
              isRulesMode &&
              input.filterGroups !== undefined &&
              JSON.stringify(input.filterGroups) !== JSON.stringify(b.filterGroups)
            ) {
              next.lastReviewedSnapshot = undefined;
            }
            return next;
          }),
        }));
      },

      markBinderReviewed: (id, snapshot) => {
        set((s) => ({
          binders: s.binders.map((b) =>
            b.id === id ? { ...b, lastReviewedSnapshot: snapshot, updatedAt: Date.now() } : b
          ),
        }));
      },

      deleteBinder: (id) => {
        const removed = get().binders.find((b) => b.id === id);
        if (!removed) return;
        binderOrder.remember(binderIdsInOrder(get().binders));
        set((s) => {
          const now = Date.now();
          const remaining = s.binders
            .filter((b) => b.id !== id)
            .sort((a, b) => a.position - b.position)
            .map((b, i) => (b.position === i ? b : { ...b, position: i, updatedAt: now }));
          const newActive = s.activeTab === id ? remaining[0]?.id || 'uncategorized' : s.activeTab;
          return { binders: remaining, activeTab: newActive };
        });
        // A single delete no longer confirms first (T157: one item you can
        // undo doesn't ask twice), so the toast carries the consequence the
        // confirm dialog used to state — its cards fall back to your other
        // binders, not just that the binder is gone.
        toast.show({
          message: `Deleted ${removed.name} and moved its cards to other binders`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreBinders([removed]),
        });
      },

      deleteBinders: (ids) => {
        const idSet = new Set(ids);
        const removed = get().binders.filter((b) => idSet.has(b.id));
        if (removed.length === 0) return;
        binderOrder.remember(binderIdsInOrder(get().binders));
        set((s) => {
          const now = Date.now();
          const remaining = s.binders
            .filter((b) => !idSet.has(b.id))
            .sort((a, b) => a.position - b.position)
            .map((b, i) => (b.position === i ? b : { ...b, position: i, updatedAt: now }));
          const newActive = idSet.has(s.activeTab)
            ? remaining[0]?.id || 'uncategorized'
            : s.activeTab;
          return { binders: remaining, activeTab: newActive };
        });
        toast.show({
          message: `Deleted ${removed.length} binder${removed.length === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreBinders(removed),
        });
      },

      deleteAllBinders: () => {
        const removed = get().binders;
        if (removed.length === 0) return;
        binderOrder.remember(binderIdsInOrder(get().binders));
        set({ binders: [], activeTab: 'uncategorized' });
        toast.show({
          message: `Deleted ${removed.length} binder${removed.length === 1 ? '' : 's'}`,
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => restoreBinders(removed),
        });
      },

      moveBinder: (id, direction) => {
        set((s) => {
          const sorted = [...s.binders].sort((a, b) => a.position - b.position);
          const idx = sorted.findIndex((b) => b.id === id);
          if (idx === -1) return s;
          const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
          if (targetIdx < 0 || targetIdx >= sorted.length) return s;
          [sorted[idx], sorted[targetIdx]] = [sorted[targetIdx], sorted[idx]];
          const now = Date.now();
          const renumbered = sorted.map((b, i) =>
            b.position === i ? b : { ...b, position: i, updatedAt: now }
          );
          return { binders: renumbered };
        });
      },

      moveBinderAbove: (id, targetId) => {
        set((s) => {
          if (id === targetId) return s;
          const sorted = [...s.binders].sort((a, b) => a.position - b.position);
          const moving = sorted.find((b) => b.id === id);
          if (!moving || !sorted.some((b) => b.id === targetId)) return s;
          const rest = sorted.filter((b) => b.id !== id);
          const at = rest.findIndex((b) => b.id === targetId);
          rest.splice(at, 0, moving);
          const now = Date.now();
          return {
            binders: rest.map((b, i) =>
              b.position === i ? b : { ...b, position: i, updatedAt: now }
            ),
          };
        });
      },

      setActiveTab: (tab) => set({ activeTab: tab }),
      setEditingBinder: (id, seed) => set({ editingBinder: id, editingBinderSeed: seed ?? null }),

      setSearch: (s) => set({ search: s }),
    }),
    {
      name: 'spellcontrol',
      version: 15,
      storage: createJSONStorage(() => safeLocalStorage),
      // Synced data — including binders — lives in the per-entity IDB
      // (`entity-store`) and is rehydrated by `lib/sync/index.ts`. Nothing in this
      // store needs zustand-persist anymore; partialize returns an empty
      // object so the persist middleware writes nothing on mutation. The
      // middleware stays in place so any future UI-only field added to
      // `partialize` is one line of work, not a restructure.
      partialize: () => ({}),
    }
  )
);

/**
 * Sync subscriber for binder changes only. Cards / lists / importHistory are
 * persisted via the explicit `persistCollection()` call inside every mutator
 * that touches them (the legacy whole-blob path now routes through the per-
 * entity entity-store under the hood — see `lib/sync/local-cards.ts`). Binders,
 * however, are mutated by sync helpers (`pinCardToBinder`, `setBinderMode`,
 * etc.) that don't run `persistCollection`, so we still need a subscriber
 * to fan binder changes into the per-row sync layer.
 *
 * `isApplyingServer()` short-circuits the path while sync.ts is writing
 * server-sourced state back into the store; otherwise we'd loop server
 * changes back to ourselves.
 */
useCollectionStore.subscribe((state, prev) => {
  if (state.binders === prev.binders) return;
  // Check the guard synchronously: subscribers fire synchronously during the
  // sync driver's setState, where the flag is set — but it would already be
  // reset by the time an async import('@/lib/sync') resolved, which let pulled
  // state get re-persisted and re-pushed. Lazy-import only the persist call to
  // break the cycle (sync.ts imports the stores back). Errors must not bubble —
  // a missing IDB (tests) or network-down push must never crash the mutation;
  // the sync driver retries on next focus / online.
  if (isApplyingServer()) return;
  void import('@/lib/sync').then((sync) => sync.persistBindersState(state.binders)).catch(() => {});
});

/**
 * Keep today's value point honest whenever the collection changes locally.
 *
 * The price-refresh tick is the log's only other writer, and it runs only when
 * a price is stale — so a collection emptied, re-imported, or edited against a
 * warm price cache never triggers one, and the newest point stays frozen at
 * whatever the last refresh saw. That's the home hero valuing a collection you
 * deleted, and (once the $0 point lands) valuing the one you re-imported at $0
 * until a price goes stale a day later.
 *
 * A subscriber rather than a hook in `persistCollection()` because the widest
 * path to empty — `clearCards()` — writes through `clearCollection()` and never
 * calls `persistCollection` at all. Every local change is a `set({ cards })`, so
 * watching them is the one place they all pass through.
 *
 * Server-applied changes are recorded too, so cards another device added or
 * removed re-value today's point while this tab is open (rehydrate applies the
 * device's prices before the cards reach the store, so the total is real). The
 * one exception is a server-applied EMPTY: `sync.ts`'s `resetInMemoryStores()`
 * blanks `cards` on logout/account-switch, and that is NOT the collection being
 * emptied. A $0 point reads as a full delete (`sinceLastReset`) and would hide
 * the trend of a collection that still exists. The boot-time catch-all in
 * `autoRefreshStalePrices` is what covers the real deletions this skips, and
 * logout clears the log outright (`stopSyncAndWipeLocal`).
 */
useCollectionStore.subscribe((state, prev) => {
  if (state.cards === prev.cards) return;
  // refreshPrices re-sets `cards` once per price chunk and records its own
  // snapshot at the end — one point per refresh, not one per chunk.
  if (state.isRefreshingPrices) return;
  // Half a pulled collection is not what it's worth.
  if (isPullPartial()) return;
  if (state.cards.length === 0) {
    if (prev.cards.length === 0 || isApplyingServer()) return;
    void recordCollectionSnapshot(0).catch(() => {});
    return;
  }
  const total = state.cards.reduce((sum, c) => sum + (c.purchasePrice ?? 0), 0);
  // Cards but no value = prices aren't applied yet (mid-boot hydrate, or a cold
  // price cache). Logging that $0 would poison today's point; the refresh that
  // fills the prices in records the real one.
  if (total <= 0) return;
  void recordCollectionSnapshot(total).catch(() => {});
});
