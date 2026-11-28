import { logger } from '@/lib/util/logger';
import * as queue from './mutation-queue';
import * as estore from './entity-store';
import { clearAnalysisCache } from '@/lib/deck-analysis/deck-analysis-cache';
import { clearMovers, clearValueHistory } from '@/lib/collection/value-history';

/**
 * Set when a local wipe could not finish (a blocked IndexedDB, say), so the
 * last account's rows may still be on this device. Every hydrate retries the
 * wipe before reading anything, and it is cleared only once a wipe succeeds.
 */
const WIPE_PENDING_KEY = 'spellcontrol-sync-wipe-pending';

export function isWipePending(): boolean {
  try {
    return localStorage.getItem(WIPE_PENDING_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * The stored half of the sign-out / cross-user wipe (the in-memory half stays
 * in the driver). Every step runs even when an earlier one throws, so one
 * blocked store can't leave the others behind. Returns false, and leaves the
 * pending marker set, if any step failed.
 */
export async function wipePersistent(): Promise<boolean> {
  let ok = true;
  // The device's copy of each deck's analysis names the account's cards.
  for (const step of [() => queue.clear(), () => estore.wipeAll(), () => clearAnalysisCache()]) {
    try {
      await step();
    } catch (err) {
      ok = false;
      logger.warn('[sync] a local wipe step failed:', err);
    }
  }
  // So do the value log and its movers: without this the next account to sign
  // in on this device is greeted with the last one's collection value, trend
  // and price movers. Best effort, like the log's writes: a blocked IndexedDB
  // must not stop a logout.
  await Promise.all([clearValueHistory(), clearMovers()]).catch(() => {});
  try {
    if (ok) localStorage.removeItem(WIPE_PENDING_KEY);
    else localStorage.setItem(WIPE_PENDING_KEY, '1');
  } catch {
    /* localStorage unavailable: nothing to persist the retry in */
  }
  return ok;
}
