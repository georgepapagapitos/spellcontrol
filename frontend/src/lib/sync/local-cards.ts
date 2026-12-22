/**
 * Compatibility shim over the per-entity sync layer.
 *
 * Pre-rewrite this module owned its own IndexedDB database (`spellcontrol`,
 * one object store `collection` keyed by a single record) and the sync layer
 * round-tripped the whole blob. After the per-row sync rewrite, the storage
 * and the wire-sync both live in `lib/sync/index.ts` (and its `entity-store` +
 * `mutation-queue` helpers). The types stay here so existing consumers
 * (UploadPanel, backup builder, reimport helper, store mutators, etc.) keep
 * compiling unchanged.
 *
 * `saveCollection` delegates to the `persistXxxState` helpers — those diff
 * the new in-memory shape against the local IDB, write the delta back, AND
 * enqueue per-row sync mutations. That last step is the critical one: it's
 * how a local change (add card, clear collection, etc.) reaches the server
 * and propagates to the user's other devices.
 */

import * as estore from './entity-store';
import { addHeld } from './held-rows';
import * as sync from './';
import type { EnrichedCard, ListDef } from '@/types/index';

export interface ImportHistoryEntry {
  /**
   * Stable identifier for this import. Cards added by the import are stamped
   * with the same id so a user can delete just this batch later.
   */
  id: string;
  /** Source file name or "pasted-list". */
  name: string;
  /** Number of cards added by this individual import. */
  count: number;
  /** Detected parser format (manabox / archidekt / mtga / plain / etc). */
  format: string;
  /** Wall-clock time of the import (ms). */
  addedAt: number;
  /** Marks imports added via the "try a sample set" buttons. */
  isSample?: boolean;
}

export interface StoredCollection {
  fileName: string;
  cards: EnrichedCard[];
  scryfallHits: number;
  scryfallMisses: number;
  uploadedAt: number;
  importHistory: ImportHistoryEntry[];
  /** User-defined lists of unowned cards. */
  lists: ListDef[];
}

/**
 * Persist a collection snapshot. Writes the delta to the local entity-store
 * (so a refresh sees the same state immediately) AND enqueues per-row
 * upserts + tombstones to the sync queue — the diff against IDB is what
 * computes the deletions when a row disappears from the snapshot. Once
 * online, the sync driver drains the queue to the server, which is how a
 * change made on this device propagates to every other device.
 *
 * Each persistXxxState helper handles one entity kind end-to-end (IDB write
 * + queue enqueue + debounced push). The legacy callers pass the whole
 * StoredCollection blob; we decompose it into the per-kind helpers here.
 */
/** Thrown by {@link saveCollection} when one or more entity kinds failed to
 *  persist; `kinds` names exactly which (so the caller can report accurately
 *  instead of claiming the whole import was lost). */
export class SaveCollectionError extends Error {
  constructor(readonly kinds: string[]) {
    super(`Couldn't save ${kinds.join(', ')} on this device.`);
    this.name = 'SaveCollectionError';
  }
}

/**
 * Resolves once the collection store has loaded its local rows.
 *
 * Every write below diffs the snapshot it is handed against IDB and tombstones
 * whatever is missing. A snapshot built from a store that has not hydrated yet
 * is EMPTY, so persisting it deletes the whole collection — and enqueues the
 * deletes for every other device. That is not hypothetical: the trade sweep
 * once raced the IndexedDB hydrate on mount and wiped a 49-card collection
 * down to the single card it had just received. Gating here covers every
 * mutator at once rather than each caller remembering to.
 *
 * The store is loaded dynamically because it imports this module (same reason
 * sync.ts reaches the store the same way).
 */
export async function waitForCollectionHydration(): Promise<void> {
  const { useCollectionStore } = await import('@/store/collection');
  if (!useCollectionStore.getState().hydrating) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = useCollectionStore.subscribe((s) => {
      if (!s.hydrating) {
        unsubscribe();
        resolve();
      }
    });
  });
}

/**
 * @param opts `detachPush` resolves once the rows are in IDB, leaving the
 *   server push to finish in the background (see sync.PersistOptions). Used by
 *   the bulk import so the panel stops blocking on a many-request push.
 */
export async function saveCollection(
  data: StoredCollection,
  opts?: sync.PersistOptions
): Promise<void> {
  await waitForCollectionHydration();
  // allSettled (not Promise.all): a single kind's failure must not mask that
  // the others persisted — otherwise the caller wrongly reports total loss.
  const results = await Promise.allSettled([
    sync.persistCardsState(data.cards, opts),
    sync.persistImportsState(data.importHistory, opts),
    sync.persistListsState(data.lists, opts),
  ]);
  const kinds = ['cards', 'imports', 'lists'];
  const failed = results
    .map((r, i) => (r.status === 'rejected' ? kinds[i] : null))
    .filter((k): k is string => k !== null);
  if (failed.length > 0) throw new SaveCollectionError(failed);
}

/**
 * Read the local cache. Returns null when there's nothing stored — e.g.
 * a fresh install, or a logged-out / wiped device. Synthesizes the legacy
 * blob shape from the per-entity rows so consumers that destructured
 * `{ cards, importHistory, lists }` keep working unchanged.
 */
export async function loadCollection(): Promise<StoredCollection | null> {
  const [cards, imports, lists] = await Promise.all([
    estore.getAllLive('card'),
    estore.getAllLive('import'),
    estore.getAllLive('list'),
  ]);
  // The store takes these rows, so a later save may delete from among them.
  for (const [kind, found] of [
    ['card', cards],
    ['import', imports],
    ['list', lists],
  ] as const) {
    addHeld(
      kind,
      found.map((r) => r.id)
    );
  }
  if (cards.length === 0 && imports.length === 0 && lists.length === 0) return null;
  return {
    fileName: '',
    cards: cards.map((r) => r.data) as EnrichedCard[],
    scryfallHits: 0,
    scryfallMisses: 0,
    uploadedAt: Date.now(),
    importHistory: imports.map((r) => r.data) as ImportHistoryEntry[],
    lists: lists.map((r) => r.data) as ListDef[],
  };
}

/**
 * Empty the collection (cards, imports, lists). For an authed user this
 * enqueues a tombstone for every removed row, so the deletion propagates
 * to every other device on its next pull. For a guest, the tombstones sit
 * in the local queue until they sign in and the queue drains.
 *
 * Implemented by handing empty arrays to the per-kind helpers — they diff
 * vs IDB and tombstone the difference, exactly matching the contract of
 * `saveCollection` with empty `cards`/`importHistory`/`lists`.
 */
export async function clearCollection(): Promise<void> {
  // Signed in: the server empties the account in one statement per table. A
  // per-row delete queue can only remove what THIS device happens to hold, and
  // that can be a fraction of the account — see clearCollectionRemote.
  if (await sync.clearCollectionRemote()) return;
  // Guest: no account, so the local entity-store is the whole truth.
  await Promise.all([
    sync.persistCardsState([]),
    sync.persistImportsState([]),
    sync.persistListsState([]),
  ]);
}
