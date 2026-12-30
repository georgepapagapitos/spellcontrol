/**
 * The device's rows read into the in-memory stores. Split out of the driver
 * (`index.ts`) to keep it under its size ceiling. Late-imports the collection
 * store to break a circular dependency (stores import the driver for the
 * persist helpers).
 */
import { freshenCollectionImages, freshenDeckImages } from '@/lib/cards/card-image-versions';
import { reconcileBinderRefs } from '@/lib/binder/binder-refs';
import { applyPrices } from '@/lib/collection/card-prices';
import { useCubeStore } from '@/store/cube';
import { useDecksStore, type Deck } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import { setApplyingServer } from './applying-server';
import { readSyncedRows, type SyncedRows } from './boot-read';
import { baseRevFor } from './card-rows';
import * as estore from './entity-store';
import { carryDerived, replaceHeld } from './held-rows';
import { afterStoresRead, noteStoresReread } from './own-echo';
import {
  isPullMarkedPartial,
  isPullPartial,
  noteStoresRead,
  takeBinderRemapOwed,
  unhydratedIds,
} from './partial-pull';
import { watchForEdits } from './store-rows';

type AnyRecord = Record<string, unknown>;

/** Extract the non-null data payloads from a set of IDB rows. */
function liveData(rows: estore.StoredRow[]): AnyRecord[] {
  return rows.map((r) => r.data).filter((d): d is AnyRecord => d != null && typeof d === 'object');
}

/** Read every live row from IDB and set it onto the appropriate Zustand store. */
export async function rebuildStores(
  /** True once the caller's account or generation is gone: write nothing. */
  stale: () => boolean,
  readAhead: (() => Promise<SyncedRows | null>) | undefined,
  keepEdits: boolean | undefined,
  /** Gets `kind:id` of every row still at rev 0, while they are in hand. */
  noteUnsynced: (keys: Set<string>) => void
): Promise<void> {
  const untouched = keepEdits ? await watchForEdits() : undefined;
  // Asked for before the rows: a write in between shows as one since this read.
  const marksRead = estore.readWriterMarks().catch(() => null);
  // Read on both sides of the rows: another tab's pull may start meanwhile.
  const markedBefore = isPullMarkedPartial();
  // Play history is no longer read here: a finished game's record is the
  // server's `game_results` row (store/play.ts loadHistory), not a per-user
  // synced entity. The 'game' kind stays in the store/schema for old rows.
  const byKind: Record<estore.SyncedKind, estore.StoredRow[]> =
    (await readAhead?.()) ?? (await readSyncedRows());
  const marks = await marksRead;
  const {
    card: cards,
    import: imports,
    list: lists,
    binder: binders,
    deck: decks,
    cube: cubes,
  } = byKind;

  // Note the rows still at rev 0 while they are in hand (see
  // hydratedUnsyncedIds) — the same rows a separate scan would have re-read.
  const unsynced = new Set<string>();
  for (const kind of estore.SYNCED_KINDS) {
    for (const r of byKind[kind]) if (estore.isLocalOnly(r)) unsynced.add(`${kind}:${r.id}`);
  }
  noteUnsynced(unsynced);

  // Card rows are stored WITHOUT price (it lives device-local, see card-prices).
  // Merge the live price back on before the cards reach the in-memory store, so
  // every downstream consumer (display, sort, binder routing) sees a price.
  // Image URLs move onto the newest stamp this device knows the same way, so a
  // card stored before Scryfall replaced its preview photo shows the scan (see
  // card-image-versions). In memory only, like the price.
  const cardData = freshenCollectionImages(
    applyPrices(
      liveData(cards) as unknown as Array<{
        scryfallId: string;
        purchasePrice?: number;
        pricedAt?: number;
        imageNormal?: string;
      }>
    )
  );
  const importData = liveData(imports);
  const listData = liveData(lists);
  const binderData = liveData(binders);
  const deckData = freshenDeckImages(
    liveData(decks) as unknown as Deck[]
  ) as unknown as AnyRecord[];
  const cubeData = liveData(cubes);

  const { useCollectionStore } = await import('@/store/collection');
  // A wipe ran while the rows were read: they belong to the last account.
  if (stale()) return;
  if (untouched && !(await untouched())) return;

  // Both before the setState: the double-claim heals it triggers ask. The
  // stores are about to hold everything IDB holds.
  noteStoresRead(markedBefore || isPullMarkedPartial());
  unhydratedIds.clear();

  setApplyingServer(true);
  try {
    // Casts: rows are stored with a typed shape on write (see persistKind),
    // but the read path passes through `unknown` for IDB hygiene. The state
    // setters take a partial of their state shape, so a `Parameters<…>[0]`
    // structural cast lets us hand off the concrete arrays without giving
    // them their original element type back here.
    useCollectionStore.setState({
      cards: cardData,
      importHistory: importData,
      lists: listData,
      binders: binderData,
      hydrating: false,
    } as unknown as Parameters<typeof useCollectionStore.setState>[0]);
    useDecksStore.setState({ decks: deckData, hydrated: true } as unknown as Parameters<
      typeof useDecksStore.setState
    >[0]);
    useCubeStore.setState({ saved: cubeData } as unknown as Parameters<
      typeof useCubeStore.setState
    >[0]);
  } finally {
    setApplyingServer(false);
  }
  const inStores = {
    // the stores' own objects: untouched rows compare by reference
    card: cardData,
    import: importData,
    list: listData,
    binder: binderData,
    deck: deckData,
    cube: cubeData,
  } as Record<estore.SyncedKind, object[]>;
  const deckRevs = new Map(decks.map((r) => [r.id, baseRevFor(r)]));
  for (const kind of estore.SYNCED_KINDS) {
    const rows = byKind[kind].filter((r) => r.data && typeof r.data === 'object'); // as liveData
    replaceHeld(
      kind,
      rows.map((r, i) => [r.id, inStores[kind][i]] as const),
      kind === 'deck' ? deckRevs : undefined
    );
  }
  noteStoresReread(marks);

  // Release allocatedCopyId pointers orphaned by the collection/decks state
  // just applied above (E133) — without this, a stale pointer sits until the
  // next LOCAL collection mutation happens to trigger the same remap via
  // store/collection.ts's remapCollectionDependents. Runs after the
  // applyingServer guard has cleared (not inside the try/finally above) so
  // any release this performs is a genuine local correction that gets pushed
  // like any other decks-store write — same reasoning as the cross-deck
  // double-claim self-heal in store/decks.ts's subscriber. Mirrors
  // remapDeckAllocations's own decks-then-cubes ordering (store/collection.ts)
  // so a cube can't claim a copy a deck just reclaimed.
  // Never from part of a pull: a deck whose card rows are still on their way
  // would be unbound, or re-bound to another copy, and pushed (E1171).
  if (!isPullPartial() && takeBinderRemapOwed()) {
    const { binders } = useCollectionStore.getState();
    const result = reconcileBinderRefs(binders, cardData as unknown as EnrichedCard[], []);
    if (result.changed) {
      carryDerived('binder', binders, result.binders);
      useCollectionStore.setState({ binders: result.binders });
    }
  }
  // Same structural cast as the setState calls above: cardData's static
  // type is narrowed by applyPrices's generic to the price-relevant fields
  // only, but the underlying objects are full EnrichedCard rows.
  afterStoresRead(cardData as unknown as EnrichedCard[], deckData.length, cubeData.length);
}
