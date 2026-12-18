/**
 * Why an analysis has no EDHREC page (E1174). Each reason gets its own copy,
 * because only one of them can be fixed by asking again:
 *
 * - `no-page`: EDHREC has no page for this commander (not indexed yet, brand
 *   new, an unusual partner pair). Retry can never succeed, so none is offered.
 * - `unreachable`: a network error, a 5xx, a timeout. Retry may work.
 * - `offline`: the browser reports no connection. The page loads once it's back.
 */
export type EdhrecMissing = 'no-page' | 'unreachable' | 'offline';

/** What a surface shows for the EDHREC part of an analysis: a reason it is
 *  missing, or `loading` while a re-fetch of a missing page runs (a Retry, or
 *  the automatic one on each visit), so the stale reason never flashes. */
export type EdhrecGap = EdhrecMissing | 'loading';

function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * The reason for a failed page fetch. 403/404 is EDHREC's own "no such page":
 * the backend passes one through only when it is EDHREC's S3 answer, never a
 * block (backend/src/edhrec/page-store.ts). A `{ redirect }` body is thrown by
 * the client without being followed, so asking again lands on the same
 * redirect: no page at this commander's slug either.
 */
export function edhrecMissingReason(err: unknown): EdhrecMissing {
  if (offline()) return 'offline';
  const e = err as { status?: unknown; redirect?: unknown } | null | undefined;
  if (e?.status === 403 || e?.status === 404 || typeof e?.redirect === 'string') return 'no-page';
  return 'unreachable';
}

/** Offline with nothing cached, the client hands back an empty page instead of
 *  throwing; read that as offline, not as a page with nothing to suggest. */
export function isOfflineEmptyPage(page: { cardlists: { allNonLand: unknown[] } }): boolean {
  return offline() && page.cardlists.allNonLand.length === 0;
}
