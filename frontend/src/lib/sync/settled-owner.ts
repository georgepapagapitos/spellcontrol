/**
 * The account this tab's sync has settled the device's rows on (E1125): set
 * by `startSync` once any owner-mismatch wipe has run, cleared by every wipe
 * and by the expired-session lock. Until it names the signed-in account, the
 * device may still hold another account's data (the last one's games waiting
 * to post, its game history), so nothing may send or show it as this one's.
 *
 * Zero imports, so the play store and the auth store can read and subscribe
 * without importing the driver.
 */
let owner: string | null = null;
const listeners = new Set<() => void>();

export function settledOwner(): string | null {
  return owner;
}

export function setSettledOwner(next: string | null): void {
  if (next === owner) return;
  owner = next;
  for (const fn of listeners) fn();
}

export function onSettledOwner(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
