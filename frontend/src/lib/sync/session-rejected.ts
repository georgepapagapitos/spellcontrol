/**
 * A sync request the server refused with 401 (E1125): the session may have
 * ended on the server while this tab still shows the account. The auth store
 * listens and re-checks `/me`, so the tab moves to the expired-session state
 * instead of retrying writes that can't land. A 401 is only a hint here: the
 * check decides, and a network failure, timeout or 5xx never gets this far.
 *
 * Zero imports, so the driver can report without importing the auth store
 * (which imports the driver).
 */
let listener: (() => void) | null = null;

export function onSessionRejected(fn: (() => void) | null): void {
  listener = fn;
}

/** Called from the driver's failure paths with whatever was thrown. */
export function noteSessionRejected(err: unknown): void {
  if ((err as { status?: unknown } | null)?.status === 401) listener?.();
}
