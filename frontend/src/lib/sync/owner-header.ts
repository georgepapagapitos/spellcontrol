/**
 * Which account a request acts for, and what to do when the server says it is
 * not the one signed in (E1126).
 *
 * The session cookie names whoever is signed in NOW. A tab that kept account
 * A's rows (or A's screens) in memory while another tab signed in as B would
 * act as B, and the server could not tell. So every same-origin `/api/` request
 * names the account this tab settled the device on (`settledOwner`, set by
 * `startSync`, cleared by every wipe), and the server refuses a request whose
 * owner is not the cookie's: 412 with `code: 'owner_mismatch'` (backend
 * `owner-guard.ts`, `requireOwner`).
 *
 * That refusal means exactly what a stamp found foreign means: another tab
 * handed the device over. It takes the same road (`markForeignSession`): this
 * tab writes nothing more and reloads as whoever is signed in. Every driver
 * step already stops on `isForeignSession` through `isStale`, so none of them
 * reports a save failure, retries, reverts a delete or moves the pull cursor,
 * and a foreign tab raises no toast (`store/toasts.ts`).
 *
 * One place does it all, `installOwnerGuard()` (called once from `main.tsx`),
 * so a request added tomorrow carries the owner without anyone remembering to.
 * Requests with no settled owner (a guest, or a sign-in still settling) send no
 * header, which the server accepts as it always did. A guest's queued rows are
 * promoted by the push that follows sign-in, and that push names the account
 * that just signed in, which is the cookie's.
 *
 * It checks identity only: a stale tab of the same account that signed out and
 * back in names the right id and is not caught here (the device-session stamp
 * is what catches that one).
 *
 * Imports only `settled-owner` and `device-session`, so `lib/api` can use it.
 */
import { markForeignSession } from './device-session';
import { settledOwner } from './settled-owner';

export const OWNER_HEADER = 'X-SpellControl-Owner';
export const OWNER_MISMATCH_CODE = 'owner_mismatch';

/** The owner header for the account this tab acts for. Empty when none is settled. */
export function ownerHeaders(): Record<string, string> {
  const owner = settledOwner();
  return owner ? { [OWNER_HEADER]: owner } : {};
}

/**
 * The server refused a request as another account's. Thrown by a caller that
 * must tell this apart from a refusal of its payload (a game waiting to post
 * stays on the device; any other 4xx drops it). Deliberately has no `status`.
 */
export class OwnerMismatchError extends Error {
  readonly code = OWNER_MISMATCH_CODE;
  constructor() {
    super('This tab was signed in as a different account.');
    this.name = 'OwnerMismatchError';
  }
}

/** Whether a response is the server's owner mismatch (reads a clone). */
export async function isOwnerMismatchResponse(res: Response): Promise<boolean> {
  if (res.status !== 412) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  return body?.code === OWNER_MISMATCH_CODE;
}

let installed = false;

/** Wrap `fetch` once: name the owner on `/api/` requests, and go foreign on an owner_mismatch. */
export function installOwnerGuard(): void {
  if (installed || typeof globalThis.fetch !== 'function') return;
  installed = true;
  const send = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // Only relative `/api/` URLs: another origin never sees the header.
    if (typeof input !== 'string' || !input.startsWith('/api/')) return send(input, init);
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(ownerHeaders())) {
      if (!headers.has(name)) headers.set(name, value);
    }
    const res = await send(input, { ...init, headers });
    if (await isOwnerMismatchResponse(res)) markForeignSession();
    return res;
  };
}

/** Test-only: allow `installOwnerGuard` to wrap a fetch a test has just stubbed. */
export function _resetOwnerGuardForTests(): void {
  installed = false;
}
