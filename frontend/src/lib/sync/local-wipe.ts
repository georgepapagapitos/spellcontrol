import { logger } from '@/lib/util/logger';
import * as queue from './mutation-queue';
import * as estore from './entity-store';
import { clearAnalysisCache } from '@/lib/deck-analysis/deck-analysis-cache';
import { clearMovers, clearValueHistory } from '@/lib/collection/value-history';
import { toast, useToastsStore } from '@/store/toasts';

/**
 * Set while a local wipe hasn't finished (a blocked IndexedDB, say), so the
 * last account's rows may still be on this device. Written BEFORE the wipe's
 * steps and removed only after all of them succeed, so a failed step or a
 * crash mid-wipe leaves it behind. Every hydrate retries the wipe first.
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
 * `localStorage.clear()` that keeps an unfinished wipe's marker, so the
 * reload that follows still retries the wipe before reading anything.
 */
export function clearStorageKeepingWipeMarker(): void {
  const pending = isWipePending();
  localStorage.clear();
  if (pending) localStorage.setItem(WIPE_PENDING_KEY, '1');
}

let noticeId: string | null = null;

/**
 * While a wipe is unfinished, say so and keep saying so: whatever is made on
 * this device now is deleted by the retry. Stays up until a wipe succeeds,
 * which removes it, or the person reloads.
 */
function reportWipe(ok: boolean): void {
  if (ok) {
    if (noticeId) toast.dismiss(noticeId);
    noticeId = null;
    return;
  }
  // Still up? The person may have dismissed it, or newer toasts shed it.
  if (noticeId && useToastsStore.getState().toasts.some((t) => t.id === noticeId)) return;
  noticeId = toast.show({
    message: "This device's saved data couldn't be cleared. Changes made now won't be kept.",
    tone: 'error',
    durationMs: 0,
    actionLabel: 'Reload',
    onAction: () => location.reload(),
  });
}

/**
 * The stored half of the sign-out / cross-user wipe (the in-memory half stays
 * in the driver). Every step runs even when an earlier one throws, so one
 * blocked store can't leave the others behind. Returns false, with the marker
 * still set and the notice up, if any step failed. `stamp` is the hand-over's
 * new device-session stamp, stored with the row wipe (`device-session.ts`); a
 * retry passes none and keeps the stored one.
 */
export async function wipePersistent(stamp?: string): Promise<boolean> {
  try {
    localStorage.setItem(WIPE_PENDING_KEY, '1');
  } catch {
    // No marker possible; on failure the driver keeps the owner key instead.
  }
  let ok = true;
  // The device's copy of each deck's analysis names the account's cards.
  const steps = [() => queue.clear(), () => estore.wipeAll(stamp), () => clearAnalysisCache()];
  for (const step of steps) {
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
  if (ok) {
    try {
      localStorage.removeItem(WIPE_PENDING_KEY);
    } catch {
      /* the next hydrate repeats a wipe that already succeeded: harmless */
    }
  }
  reportWipe(ok);
  return ok;
}
