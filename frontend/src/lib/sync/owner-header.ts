/**
 * Which account a request acts for, and what to do when the server says it is
 * not the one signed in (E1126).
 *
 * The session cookie names whoever is signed in NOW. A tab that kept account
 * A's rows in memory while another tab signed in as B would send them with B's
 * cookie, and the server could not tell. So a request that carries device-held
 * account data names the account this tab settled the device on
 * (`settledOwner`, set by `startSync`, cleared by every wipe), and the server
 * refuses a request whose owner is not the cookie's: 412 with
 * `code: 'owner_mismatch'` (backend `owner-guard.ts`).
 *
 * That refusal means exactly what a stamp found foreign means: another tab
 * handed the device over. It takes the same road (`markForeignSession`): this
 * tab writes nothing more and reloads as whoever is signed in. Every driver
 * step already stops on `isForeignSession` through `isStale`, so none of them
 * reports a save failure, retries, reverts a delete or moves the pull cursor.
 *
 * No owner (a guest, or a sign-in still settling) sends no header, which the
 * server accepts as it always did. A guest's queued rows are promoted by the
 * push that follows sign-in, and that push names the account that just signed
 * in, which is the cookie's.
 *
 * Imports only `settled-owner` and `device-session`, so `lib/api` can use it.
 */
import { markForeignSession } from './device-session';
import { settledOwner } from './settled-owner';

export const OWNER_HEADER = 'X-SpellControl-Owner';
export const OWNER_MISMATCH_CODE = 'owner_mismatch';

/** Spread into a request's `headers`. Empty when no account is settled. */
export function ownerHeaders(): Record<string, string> {
  const owner = settledOwner();
  return owner ? { [OWNER_HEADER]: owner } : {};
}

/**
 * Whether a refusal is the server's owner mismatch. If so this tab is now
 * foreign (and reloading), and the caller must treat the request as never
 * having been its to send: no failure copy, no retry.
 */
export function noteOwnerMismatch(status: number, code: unknown): boolean {
  if (status !== 412 || code !== OWNER_MISMATCH_CODE) return false;
  markForeignSession();
  return true;
}

/** `noteOwnerMismatch` for a caller that holds the Response and reads its own body. */
export async function noteOwnerMismatchResponse(res: Response): Promise<boolean> {
  if (res.status !== 412) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  return noteOwnerMismatch(res.status, body?.code);
}
