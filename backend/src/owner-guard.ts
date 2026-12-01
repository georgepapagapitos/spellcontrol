import type { NextFunction, Request, Response } from 'express';
import { requireAuth } from './auth';

/**
 * Owner check for routes that act for the signed-in account (E1126).
 *
 * The session cookie says WHO is signed in; it says nothing about whose data
 * the request carries or which account the person meant to act on. A tab that
 * kept account A's rows in memory while another tab signed in as B sends A's
 * rows (or A's clicks) with B's cookie, and a cookie-only check accepts them.
 * The client names the account it believes it is acting for in this header,
 * and the guard refuses a request whose header names someone else.
 *
 * - A request with no header passes, exactly as before. Tabs still running a
 *   bundle from before this guard keep syncing, and so does a guest whose
 *   queued rows are promoted at sign-in (the promoting push names the account
 *   that just signed in, which is the cookie's).
 * - A mismatch is 412 with `code: 'owner_mismatch'`. Nothing else on these
 *   routes answers 412, and the client keys on the code, so it can never be
 *   read as an expired session (401) or the storage cap (413).
 * - It checks identity only. A stale tab of the SAME account that signed out
 *   and back in names the right id and is not caught.
 *
 * `requireOwner` is `requireAuth` followed by the check: mount it where
 * `requireAuth` would go on any route that writes for the account. The
 * structural test in `owner-guard.test.ts` fails for a write route that still
 * uses bare `requireAuth` without a stated reason.
 */
export const OWNER_HEADER = 'x-spellcontrol-owner';
export const OWNER_MISMATCH_CODE = 'owner_mismatch';

/** Refuse a request whose named owner is not the authenticated user. */
export function requireOwnerMatch(req: Request, res: Response, next: NextFunction): void {
  const claimed = req.get(OWNER_HEADER);
  if (!claimed || claimed === req.user?.id) {
    next();
    return;
  }
  res.status(412).json({
    error: 'This tab was signed in as a different account. Reload to continue.',
    code: OWNER_MISMATCH_CODE,
  });
}

/** `requireAuth`, then the owner check, as one handler (so a route's own handler stays typed). */
export async function requireOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  // requireAuth answers 401 itself, or calls next() with no argument.
  await requireAuth(req, res, () => requireOwnerMatch(req, res, next));
}
