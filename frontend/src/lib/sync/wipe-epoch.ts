/**
 * Wipe generation (E1124). Every local wipe bumps it. An async sync step that
 * started before a wipe (a push still in flight, a persist diff, a pull page,
 * a rehydrate) captures the value when it starts and writes nothing once it
 * has changed: no IDB rows, no store state, no unsynced ids, no error flags,
 * no toasts. Without it a push that failed after "Sign out anyway" put the
 * last account's rows back on the device and toasted the next person.
 *
 * Its own zero-dependency module, like `applying-server.ts`, so the modules
 * split out of the driver can read it without importing the driver back.
 */
let epoch = 0;

export function currentWipeEpoch(): number {
  return epoch;
}

export function bumpWipeEpoch(): void {
  epoch++;
}

/** True when a wipe has run since `captured` was read. */
export function isStale(captured: number): boolean {
  return captured !== epoch;
}
