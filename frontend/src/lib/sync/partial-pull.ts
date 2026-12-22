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
import { loadOwner } from './owner-key';

const KEY = 'spellcontrol-sync-partial';
const BINDERS_OWED_KEY = 'spellcontrol-sync-binder-remap-owed';

/** True when the last read of IndexedDB into the stores was mid-pull. */
let storesPartial = false;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* no localStorage: the cursor isn't saved either, so every pull is whole */
  }
}

/** Set before a page's rows are written, cleared once the last page's are. */
export function markPullPartial(): void {
  write(KEY, loadOwner() ?? '');
}
export function clearPullPartial(): void {
  write(KEY, null);
}
/** Whether a pull for the account holding this device is unfinished. */
export function isPullMarkedPartial(): boolean {
  return read(KEY) !== null && read(KEY) === (loadOwner() ?? '');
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
 * finish the pull before this one has re-read, so both halves count.
 */
export function isPullPartial(): boolean {
  return storesPartial || isPullMarkedPartial();
}
/** A collection edit skipped binder pin re-resolution; run it when the pull ends. */
export function oweBinderRemap(): void {
  write(BINDERS_OWED_KEY, '1');
}
export function takeBinderRemapOwed(): boolean {
  const owed = read(BINDERS_OWED_KEY) !== null;
  write(BINDERS_OWED_KEY, null);
  return owed;
}
