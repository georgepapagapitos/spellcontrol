import { pullSync, type SyncPullPage } from '@/lib/account/auth-api';

/**
 * How long a page's response headers may take (E1166). With no deadline, a
 * GET /api/sync that never answered held every index page on its loader and
 * `retryAccountLoad` waiting, because the first pull never settled.
 *
 * The server builds the whole page before its first byte: the UNION over the
 * entity tables (LIMIT 2001), the live counts on the last page, then one
 * `res.json`. A page has a row cap but no byte cap, and a deck row carries
 * its cached analysis (about 550 KB), so the local test account's first page
 * (669 rows, 50 decks) is about 28 MB and reached its first byte in 0.4 to
 * 0.7 s. An account with 300 decks puts about 160 MB in one page, six times
 * the work, so 3 to 4 s at local speed. On a shared-CPU Fly machine under
 * load, figure ten to twenty times slower: 30 to 80 s. 120 s clears the top
 * of that range by half again and still ends a real hang in two minutes. A
 * header limit too tight would fail the same heavy account on every Retry.
 */
export const PULL_HEADERS_TIMEOUT_MS = 120_000;

/**
 * How long the body may then go without a chunk arriving. A stall window, not
 * a total deadline, because that same 28 MB page takes about nine minutes on
 * Chrome's "Slow 3G" profile (400 kbps), which no deadline short enough to
 * catch a hang could allow. The body arrives steadily, though, in chunks of
 * about 64 KB (measured), one every second or two on that link, so a 30 s gap
 * mid-body is a dead connection. Per page, so Retry resumes from the last page
 * that landed.
 */
export const PULL_STALL_TIMEOUT_MS = 30_000;

/**
 * One page of the delta stream: failed when the headers take longer than
 * `PULL_HEADERS_TIMEOUT_MS`, or the body goes `PULL_STALL_TIMEOUT_MS` without
 * a chunk. Either way the request is aborted and this rejects, so the pull
 * fails like any other failed pull. The race matters as well as the abort:
 * nothing awaits the request's promise once the timer wins, so a response
 * that arrives late anyway (a fetch that ignores its signal) is never applied.
 */
export async function pullPage(since: number, fresh: boolean): Promise<SyncPullPage> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail: (why: string) => void = () => {};
  const expired = new Promise<never>((_, reject) => {
    fail = (why) => {
      controller.abort();
      reject(new Error(`sync pull ${why}`));
    };
  });
  const arm = (ms: number, why: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => fail(why), ms);
  };
  arm(PULL_HEADERS_TIMEOUT_MS, `had no response after ${PULL_HEADERS_TIMEOUT_MS}ms`);
  // `pullSync` reports the headers and then each body chunk; every one
  // restarts the stall window.
  const request = pullSync(since, undefined, fresh, {
    signal: controller.signal,
    onProgress: () => arm(PULL_STALL_TIMEOUT_MS, `stalled for ${PULL_STALL_TIMEOUT_MS}ms`),
  });
  // Once a timer wins, the aborted request still settles on its own.
  request.catch(() => {});
  try {
    return await Promise.race([request, expired]);
  } finally {
    clearTimeout(timer);
  }
}
