import { logger } from '@/lib/util/logger';
import * as queue from './mutation-queue';
import * as estore from './entity-store';
import { clearAnalysisCache } from '@/lib/deck-analysis/deck-analysis-cache';
import { clearMovers, clearValueHistory } from '@/lib/collection/value-history';
import { TRADE_NOTES_KEY } from '@/lib/trade/trade-notes';
import { toast, useToastsStore } from '@/store/toasts';
import { isForeignSession } from './device-session';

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
 * A same-account sign-in after an expired session couldn't read the device's
 * rows back (E1127). The lock stays on over the hidden stores, so nothing is
 * written over them; this says so and offers the one thing that helps.
 */
export function reportLoadFailure(err: unknown): void {
  logger.error('[sync] could not load this device after signing back in:', err);
  toast.show({
    message: "This device's saved data couldn't be loaded. Reload to try again.",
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
 *
 * A tab another tab has already handed the device over from wipes nothing at
 * all (E1125): the rows, the queued guest work and the analysis cache belong
 * to whoever holds the device now. The row wipe runs first because it is the
 * step that checks, inside its own transaction; finding out there stops the
 * rest, sets no marker and shows no notice, since nothing is owed.
 */
export async function wipePersistent(stamp?: string): Promise<boolean> {
  if (isForeignSession()) return false;
  const markedBefore = isWipePending();
  try {
    localStorage.setItem(WIPE_PENDING_KEY, '1');
  } catch {
    // No marker possible; on failure the driver keeps the owner key instead.
  }
  let ok = true;
  try {
    await estore.wipeAll(stamp);
  } catch (err) {
    if (isForeignSession()) {
      if (!markedBefore) clearMarker();
      return false;
    }
    ok = false;
    logger.warn('[sync] a local wipe step failed:', err);
  }
  // The device's copy of each deck's analysis names the account's cards.
  for (const step of [() => queue.clear(), () => clearAnalysisCache()]) {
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
  // And what an unfinished trade still had to say names its cards and decks.
  try {
    localStorage.removeItem(TRADE_NOTES_KEY);
  } catch {
    /* no storage: nothing was kept */
  }
  if (ok) clearMarker();
  reportWipe(ok);
  return ok;
}

function clearMarker(): void {
  try {
    localStorage.removeItem(WIPE_PENDING_KEY);
  } catch {
    /* the next hydrate repeats a wipe that already succeeded: harmless */
  }
}
