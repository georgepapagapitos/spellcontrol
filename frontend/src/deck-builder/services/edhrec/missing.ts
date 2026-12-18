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

/** Who the no-page copy is about: a partner pair has no page as a pair. */
export function noPageSubject(pair: boolean | undefined): string {
  return pair ? 'these commanders' : 'this commander';
}

function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** What EDHREC's S3 bucket answers for a page that doesn't exist. Mirrors
 *  `isS3Absent` in backend/src/edhrec/page-store.ts (missing.test.ts pins the
 *  two together): any other 403/404 (a WAF block, a CloudFront or captive-portal
 *  page) is a block, not "no page". */
export const S3_ABSENT = /<Code>\s*(AccessDenied|NoSuchKey)\s*<\/Code>/;

/**
 * Whether a failed answer says the page doesn't exist. Our backend marks its
 * pass-through of EDHREC's own answer `X-Edhrec-Cache: absent`, and checks the
 * body first. Any other 403/404 is read here only when its body is S3's "no
 * such key" (the browser's direct fallback to EDHREC). Everything else, an
 * untagged 403/404 from a proxy, a CloudFront block, is a failure to reach it.
 */
export async function isAbsentAnswer(response: Response): Promise<boolean> {
  if (response.status !== 403 && response.status !== 404) return false;
  if (response.headers.get('X-Edhrec-Cache') === 'absent') return true;
  // An unreadable body (already used, a stub) is not proof of absence.
  const body = await Promise.resolve()
    .then(() => response.text())
    .catch(() => '');
  return S3_ABSENT.test(body);
}

/**
 * The reason for a failed page fetch. `absent` is set by the client only for
 * EDHREC's own "no such page" ({@link isAbsentAnswer}); a status alone never
 * counts (E1174 review). A `{ redirect }` body is thrown by the client without
 * being followed, so asking again lands on the same redirect: no page at this
 * commander's slug either.
 */
export function edhrecMissingReason(err: unknown): EdhrecMissing {
  if (offline()) return 'offline';
  const e = err as { absent?: unknown; redirect?: unknown } | null | undefined;
  if (e?.absent === true || typeof e?.redirect === 'string') return 'no-page';
  return 'unreachable';
}

/** Offline with nothing cached, the client hands back an empty page instead of
 *  throwing; read that as offline, not as a page with nothing to suggest. */
export function isOfflineEmptyPage(page: { cardlists: { allNonLand: unknown[] } }): boolean {
  return offline() && page.cardlists.allNonLand.length === 0;
}
