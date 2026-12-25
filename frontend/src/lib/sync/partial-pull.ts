/**
 * Whether this device holds only part of what a pull was delivering (E1171).
 *
 * A pull lands page by page. Between pages, and after a later page fails or the
 * tab reloads, IndexedDB and the stores hold some rows of a change and not
 * others: a deck whose cards haven't arrived, a copy moved between two decks
 * with only one of the two rows in. Anything that derives a correction from
 * that and saves it (copy re-matching, the double-claim heals, binder pin
 * re-resolution) writes a change the person never made, so each asks here
 * first and waits for the pull to finish.
 *
 * The mark is in localStorage so it survives a reload and every tab sees it.
 * A leaf module: stores and the sync driver both import it.
 */
import { stripCardPrice } from './card-rows';
import { loadOwner } from './owner-key';

const KEY = 'spellcontrol-sync-partial';
const BINDERS_OWED_KEY = 'spellcontrol-sync-binder-remap-owed';

/** True when the last read of IndexedDB into the stores was mid-pull. */
let storesPartial = false;
/** The mark, when localStorage refuses the write: this tab's only copy. */
let unstored: string | null = null;

/**
 * `kind:id` of every row a pull has written to IndexedDB that the stores have
 * not been rebuilt from yet. A pull lands each page in IndexedDB first and the
 * stores catch up only when it ends, so in between a store snapshot is NOT the
 * account. persistKind tombstones only rows the tab held (held-rows.ts), so
 * these can't be deleted by their absence from one. Cleared by every
 * rehydration.
 *
 * The value is the row the stores held when the pull first wrote it (undefined
 * for one they didn't have). A derived write on a row with that content is
 * dropped: saving it would push the old version back over the newer one just
 * pulled, or re-create a row the pull deleted (E1171). A person's edit is told
 * apart by the tab's baseline (held-rows.ts) and drops the entry.
 */
export const unhydratedIds = new Map<string, unknown>();

/** A row's synced content: prices never leave the device, so they don't count. */
const content = (row: unknown) => JSON.stringify(stripCardPrice(row as { pricedAt?: number }));

export function stillAsPulledOver(key: string, row: unknown): boolean {
  const before = unhydratedIds.get(key);
  return before !== undefined && content(before) === content(row);
}

/**
 * A derived write (deck analysis, the oracle id backfill) changed store rows
 * without the person doing anything: a row still waiting for the rehydrate
 * stays unedited. `before` and `after` are the same list around the write.
 */
export function carryUnhydrated(
  kind: string,
  before: readonly object[],
  after: readonly object[]
): void {
  if (unhydratedIds.size === 0) return;
  after.forEach((row, i) => {
    if (row === before[i]) return;
    const { id, copyId } = row as { id?: string; copyId?: string };
    const key = `${kind}:${copyId ?? id}`;
    if (stillAsPulledOver(key, before[i])) unhydratedIds.set(key, row);
  });
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** False when storage refused (full, or blocked). */
function write(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Set before a page's rows are written, cleared once the last page's are. */
export function markPullPartial(): void {
  const owner = loadOwner() ?? '';
  // Kept in memory if storage is full: this tab still waits, though another
  // tab, or this one after a reload, can't know.
  unstored = write(KEY, owner) ? null : owner;
}
export function clearPullPartial(): void {
  write(KEY, null);
  unstored = null;
}
/** Whether a pull for the account holding this device is unfinished. */
export function isPullMarkedPartial(): boolean {
  const mark = unstored ?? read(KEY);
  return mark !== null && mark === (loadOwner() ?? '');
}
/** Recorded by every read of IndexedDB into the stores. */
export function noteStoresRead(partial: boolean): void {
  storesPartial = partial;
}
export function storesReadPartial(): boolean {
  return storesPartial;
}
/**
 * Plan and derive nothing from the stores while this is true. Another tab can
 * finish the pull before this one has re-read, and the last page is in
 * IndexedDB before the stores have it, so all three count.
 */
export function isPullPartial(): boolean {
  return storesPartial || unhydratedIds.size > 0 || isPullMarkedPartial();
}
/** A collection edit skipped binder pin re-resolution; run it when the pull ends. */
export function oweBinderRemap(): void {
  write(BINDERS_OWED_KEY, '1');
}
export function isBinderRemapOwed(): boolean {
  return read(BINDERS_OWED_KEY) !== null;
}
export function takeBinderRemapOwed(): boolean {
  const owed = isBinderRemapOwed();
  write(BINDERS_OWED_KEY, null);
  return owed;
}
