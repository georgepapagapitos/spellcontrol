import type { NextFunction, Request, Response } from 'express';
import { requireAuth } from './auth';

/**
 * Owner check for routes that take device-held account data (E1126).
 *
 * The session cookie says WHO is signed in; it says nothing about whose data
 * the request carries. A tab that kept account A's rows in memory while another
 * tab signed in as B sends A's rows with B's cookie, and a cookie-only check
 * accepts them. The client names the account it believes it is acting for in
 * this header, and the guard refuses a request whose header names someone else.
 *
 * - A request with no header passes, exactly as before. Tabs still running a
 *   bundle from before this guard keep syncing, and so does a guest whose
 *   queued rows are promoted at sign-in (the promoting push names the account
 *   that just signed in, which is the cookie's).
 * - A mismatch is 412 with `code: 'owner_mismatch'`. Nothing else on these
 *   routes answers 412, and the client keys on the code, so it can never be
 *   read as an expired session (401) or the storage cap (413).
 *
 * `ownerAuth` is `requireAuth` followed by the check, for a route that takes
 * device-held account data: mount it where `requireAuth` would go.
 */
export const OWNER_HEADER = 'x-spellcontrol-owner';
export const OWNER_MISMATCH_CODE = 'owner_mismatch';

export function requireOwnerMatch(req: Request, res: Response, next: NextFunction): void {
  const raw = req.headers[OWNER_HEADER];
  const claimed = Array.isArray(raw) ? raw[0] : raw;
  if (claimed === undefined || claimed === '' || claimed === req.user?.id) {
    next();
    return;
  }
  res.status(412).json({
    error: 'This tab was signed in as a different account. Reload to continue.',
    code: OWNER_MISMATCH_CODE,
  });
}

/** `requireAuth`, then the owner check, as one handler (so a route's own handler stays typed). */
export async function ownerAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  await requireAuth(req, res, (err?: unknown) => {
    if (err) next(err);
    else requireOwnerMatch(req, res, next);
  });
}
