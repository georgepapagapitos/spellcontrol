/**
 * Wipe generation (E1124). Every local wipe bumps it. An async sync step that
 * started before a wipe (a push still in flight, a persist diff, a pull page,
 * a rehydrate) captures the value when it starts and writes nothing once it
 * has changed: no IDB rows, no store state, no unsynced ids, no error flags,
 * no toasts. Without it a push that failed after "Sign out anyway" put the
 * last account's rows back on the device and toasted the next person.
 *
 * Two more states count as stale for every step (E1125):
 *  - another tab handed the device over (`device-session`), so nothing this
 *    tab holds in memory may be written;
 *  - this tab is locked: the session expired with changes the account doesn't
 *    have yet, and until someone signs in or the device is cleared nothing is
 *    read or written. Locking and unlocking both bump the generation, so a
 *    step that started on either side of the change stays fenced.
 *
 * Its own module, like `applying-server.ts`, so the modules split out of the
 * driver can read it without importing the driver back.
 */
import { isForeignSession } from './device-session';

let epoch = 0;
let locked = false;

export function currentWipeEpoch(): number {
  return epoch;
}

export function bumpWipeEpoch(): void {
  epoch++;
}

/** True when a wipe has run since `captured` was read, or writing is off. */
export function isStale(captured: number): boolean {
  return captured !== epoch || locked || isForeignSession();
}

/**
 * `isStale` without the lock: a wipe since `captured`, or another tab took
 * the device over. For the one read that must run while a lock is still on,
 * `startSync` rebuilding the stores before it lifts the lock.
 */
export function isWiped(captured: number): boolean {
  return captured !== epoch || isForeignSession();
}

export function lockWrites(): void {
  locked = true;
  epoch++;
}

export function unlockWrites(): void {
  if (!locked) return;
  locked = false;
  epoch++;
}

export function areWritesLocked(): boolean {
  return locked;
}
