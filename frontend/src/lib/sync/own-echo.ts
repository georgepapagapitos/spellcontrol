/**
 * The pull after an edit hands the tab its own rows back. When the stores still
 * show what IndexedDB holds, rebuilding them would read all six kinds and
 * replace every list and object, so every screen would redraw (E1209). This
 * proves that instead, and then does only what a rebuild would have added:
 * list order, device prices and copy claims. Anything it can't prove rebuilds.
 * Nothing about what is stored, sent or decided changes here.
 *
 * The proof does not rest on messages between tabs:
 * - no other tab has written any synced store since the stores were read
 *   (writer-marks.ts, recorded in the writing transaction itself);
 * - for a tab on an older build, which records nothing: every unsent row and
 *   every row newer than the pull's cursor matches the stores, and so does
 *   each kind's row count.
 */
import { freshenCollectionImages, freshenDeckImages } from '@/lib/cards/card-image-versions';
import { applyPrices } from '@/lib/collection/card-prices';
import { remapAllAllocations } from '@/lib/cube/remap-cube-allocations';
import { useCubeStore } from '@/store/cube';
import { useDecksStore } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import { setApplyingServer } from './applying-server';
import { baseRevFor } from './card-rows';
import * as estore from './entity-store';
import { anyForgotten, holdAsRead, rowId, sameStoredRow } from './held-rows';
import { isBinderRemapOwed, isPullPartial, unhydratedIds } from './partial-pull';
import { storeLists } from './store-rows';
import { othersWrote } from './writer-marks';

/** Past this many rows, comparing them costs what the rebuild would save. */
const COMPARE_MAX = 500;

/** The writer records as of the stores' last whole read; null before one. */
let readAt: estore.WriterMarks | null = null;
/** The stores were just rebuilt from rows read no earlier than `marks`. */
export function noteStoresReread(marks: estore.WriterMarks | null): void {
  readAt = marks;
}
/** The stores were emptied: they are no read of the device. */
export function forgetStoresRead(): void {
  readAt = null;
}

/**
 * Whether another tab has written a synced store since the stores were read. Its
 * edit is then on the device and not here, and no pull need deliver it: it may
 * still be unsent. A save made from these stores would write over it.
 */
export async function movedByOthers(): Promise<boolean> {
  if (!readAt) return false;
  const now = await estore.readWriterMarks();
  return estore.SYNCED_KINDS.some((kind) => othersWrote(readAt?.[kind], now[kind]));
}

/**
 * What follows every read of the device into the stores: copy claims that the
 * cards no longer back are re-matched, and saved like any other deck write.
 */
export function afterStoresRead(cards: EnrichedCard[], decks: number, cubes: number): void {
  if (decks > 0 || cubes > 0) remapAllAllocations(cards);
  // Stored image URLs can predate a Scryfall re-scan: ask for current image
  // stamps (self-throttled to daily). Lazy: the module imports the stores.
  if (cards.length > 0 || decks > 0) {
    void import('@/lib/cards/refresh-image-versions')
      .then((m) => m.refreshImageVersions())
      .catch(() => {});
  }
}

/** A rebuild prices a stored card from the device's cache: would it differ? */
function sameShownPrice(stored: object, shown: object): boolean {
  const [read] = applyPrices([stored as Priced]);
  const has = shown as Priced;
  return read.purchasePrice === has.purchasePrice && read.pricedAt === has.pricedAt;
}
type Priced = Parameters<typeof applyPrices>[0][number];

/** A rebuild lists rows in IndexedDB's key order, and claims go by that order. */
function inKeyOrder<T extends object>(kind: estore.SyncedKind, rows: T[]): T[] {
  const id = (row: T) => rowId(kind, row);
  if (rows.every((row, i) => i === 0 || id(rows[i - 1]) < id(row))) return rows;
  return [...rows].sort((a, b) => (id(a) < id(b) ? -1 : 1));
}

/** Give the stores what a rebuild would, replacing only a list that differs. */
async function settleStores(): Promise<void> {
  const { useCollectionStore } = await import('@/store/collection');
  const held = useCollectionStore.getState();
  const lists = {
    cards: inKeyOrder('card', freshenCollectionImages(applyPrices(held.cards))),
    importHistory: inKeyOrder('import', held.importHistory),
    lists: inKeyOrder('list', held.lists),
    binders: inKeyOrder('binder', held.binders),
  };
  const heldDecks = useDecksStore.getState().decks;
  const decks = inKeyOrder('deck', freshenDeckImages(heldDecks));
  const heldCubes = useCubeStore.getState().saved;
  const cubes = inKeyOrder('cube', heldCubes);

  const changed = Object.fromEntries(
    Object.entries(lists).filter(([key, list]) => list !== held[key as keyof typeof lists])
  );
  setApplyingServer(true);
  try {
    if (Object.keys(changed).length > 0) useCollectionStore.setState(changed);
    if (decks !== heldDecks) useDecksStore.setState({ decks });
    if (cubes !== heldCubes) useCubeStore.setState({ saved: cubes });
  } finally {
    setApplyingServer(false);
  }
  afterStoresRead(lists.cards, decks.length, cubes.length);
}

/**
 * Call before a pull's first page, with its cursor. The answer says, after its
 * last, whether the stores already show the device; true also leaves them as a
 * rebuild would. Undefined, or false, means rebuild.
 */
export async function watchStores(sinceRev: number): Promise<(() => Promise<boolean>) | undefined> {
  // A correction is waiting for a whole read of the account: it needs one.
  if (!readAt || isPullPartial() || isBinderRemapOwed()) return undefined;
  const before = await storeLists();

  return async () => {
    const found = await estore.readForEcho(sinceRev, [...unhydratedIds.keys()], COMPARE_MAX);
    const now = await storeLists();
    // Nothing below awaits until the stores are proven, so no edit slips in.
    const marks = readAt;
    if (!found || !marks || anyForgotten() || isBinderRemapOwed()) return false;
    for (const { kind, mark, live } of found.kinds) {
      // Another tab wrote, or an older one added or deleted a row.
      if (othersWrote(marks[kind], mark) || live !== now[kind]!.length) return false;
      // An edit made while the pull ran had its corrections held back (the
      // double-claim heals): only a rebuild runs them again.
      if (now[kind] !== before[kind]) return false;
    }

    const shown = new Map<string, Map<string, object>>();
    const read: Parameters<typeof holdAsRead>[] = [];
    for (const { kind, id, row: stored } of found.rows) {
      let rows = shown.get(kind);
      if (!rows) shown.set(kind, (rows = new Map(now[kind]!.map((r) => [rowId(kind, r), r]))));
      const data = stored && stored.deletedAt == null ? (stored.data as object) : undefined;
      const row = rows.get(id);
      if (data === undefined || row === undefined) {
        if (data !== row) return false;
      } else if (!sameStoredRow(kind, data, row)) return false;
      else if (kind === 'card' && !sameShownPrice(data, row)) return false;
      read.push([kind, id, row, kind === 'deck' && row ? baseRevFor(stored) : undefined]);
    }

    for (const entry of read) holdAsRead(...entry);
    // The stores show every row a pull wrote, as after a rebuild.
    unhydratedIds.clear();
    await settleStores();
    return true;
  };
}
