/**
 * The account this tab's sync has settled the device's rows on (E1125): set
 * by `startSync` once any owner-mismatch wipe has run, cleared by every wipe
 * and by the expired-session lock. Until it names the signed-in account, the
 * device may still hold another account's data (the last one's games waiting
 * to post, its game history), so nothing may send or show it as this one's.
 *
 * Only the zero-import `device-session` beside it, so the play store and the
 * auth store can read and subscribe without importing the driver.
 */
import { isForeignSession } from './device-session';

let owner: string | null = null;
let postable = false;
const listeners = new Set<() => void>();

export function settledOwner(): string | null {
  return owner;
}

/**
 * Whether the games waiting on the device may post as `settledOwner()`. Only
 * a clean settle sets it: after a mismatch wipe that failed, the device may be
 * shown as the new account's (its stores were emptied) but nothing on it is
 * sent as theirs.
 */
export function settledOwnerMayPost(): boolean {
  // Never from a tab another tab has taken the device from (E1127).
  return postable && !isForeignSession();
}

export function setSettledOwner(next: string | null, mayPost = next !== null): void {
  if (next === owner && mayPost === postable) return;
  owner = next;
  postable = next !== null && mayPost;
  for (const fn of listeners) fn();
}

export function onSettledOwner(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
