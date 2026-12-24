/**
 * The pull after an edit hands the tab its own rows back. When every row it
 * delivered is what the stores show, there is nothing to rebuild (E1209):
 * rebuilding reads all six kinds and replaces every list and object, so every
 * screen redraws. Anything else rebuilds as before. Nothing about what is
 * stored, sent or decided changes here.
 */
import { applyPrices } from '@/lib/collection/card-prices';
import * as estore from './entity-store';
import { baseRevFor } from './card-rows';
import { holdAsRead, sameStoredRow } from './held-rows';
import {
  isBinderRemapOwed,
  isPullMarkedPartial,
  isPullPartial,
  storesReadPartial,
  unhydratedIds,
} from './partial-pull';
import { storeLists, storeRows } from './store-rows';

/** Past this many rows, comparing them costs what the rebuild would save. */
const COMPARE_MAX = 500;

/** A rebuild prices a stored card from the device's cache: would it differ? */
function sameShownPrice(stored: object, shown: object): boolean {
  const [read] = applyPrices([stored as Priced]);
  const has = shown as Priced;
  return read.purchasePrice === has.purchasePrice && read.pricedAt === has.pricedAt;
}
type Priced = Parameters<typeof applyPrices>[0][number];

/**
 * Another tab has spoken since the stores last read IndexedDB. It may have
 * written rows this tab's pull is not handed (its own pull can put a server
 * row over an edit made here), and only a whole read finds those.
 */
let heardOtherTab = false;
export function noteOtherTab(): void {
  heardOtherTab = true;
}
/** Call as a whole read starts: what was written before it is in it. */
export function noteStoresReread(): void {
  heardOtherTab = false;
}

/**
 * Call before a pull's first page. The answer says, after its last, whether
 * the stores already show `delivered`; true also records those rows as read.
 * Undefined, or false, means rebuild.
 */
export async function watchStores(): Promise<
  ((delivered: ReadonlySet<string>) => Promise<boolean>) | undefined
> {
  // A correction is waiting for a whole read of the account: it needs one.
  if (isPullPartial() || isBinderRemapOwed()) return undefined;
  const before = await storeLists();

  return async (delivered) => {
    const keys = [...new Set([...delivered, ...unhydratedIds.keys()])];
    if (heardOtherTab || keys.length > COMPARE_MAX) return false;
    const shown = await storeRows(estore.SYNCED_KINDS);
    const read: [estore.SyncedKind, string, object | undefined, number | undefined][] = [];
    for (const key of keys) {
      const at = key.indexOf(':');
      const kind = key.slice(0, at) as estore.SyncedKind;
      const id = key.slice(at + 1);
      if (!estore.SYNCED_KINDS.includes(kind)) continue;
      const stored = await estore.getById(kind, id);
      const data = stored && stored.deletedAt == null ? (stored.data as object) : undefined;
      const row = shown.get(key) as object | undefined;
      if (data === undefined || row === undefined) {
        if (data !== row) return false;
      } else if (!sameStoredRow(kind, data, row)) return false;
      else if (kind === 'card' && !sameShownPrice(data, row)) return false;
      read.push([kind, id, row, kind === 'deck' && row ? baseRevFor(stored) : undefined]);
    }
    const now = await storeLists();
    // An edit made while the pull ran had its corrections held back (the
    // double-claim heals): only a rebuild runs them again.
    if (estore.SYNCED_KINDS.some((kind) => now[kind] !== before[kind])) return false;
    if (heardOtherTab || storesReadPartial() || isPullMarkedPartial() || isBinderRemapOwed()) {
      return false;
    }
    for (const [kind, id, row, rev] of read) {
      holdAsRead(kind, id, row, rev);
      unhydratedIds.delete(`${kind}:${id}`);
    }
    return true;
  };
}
