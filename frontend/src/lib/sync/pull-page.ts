import { pullSync, type SyncPullPage } from '@/lib/account/auth-api';

/**
 * How long a page's response headers may take (E1166). With no deadline, a
 * GET /api/sync that never answered held every index page on its loader and
 * `retryAccountLoad` waiting, because the first pull never settled.
 *
 * The server builds the whole page before its first byte: the UNION over the
 * entity tables, the live counts on the last page, then one JSON body,
 * compressed. A page ends at 2,000 rows or at about 4 MiB stored (about 9 MB
 * of JSON, since a deck row carries its cached analysis), except that one row
 * is always sent whatever its size. A page reaches its first byte in well
 * under a second locally; a shared-CPU Fly machine under load can be twenty
 * times slower. 120 s clears that with room and still ends a real hang in two
 * minutes. A header limit too tight would fail the same account on every
 * Retry.
 */
export const PULL_HEADERS_TIMEOUT_MS = 120_000;

/**
 * How long the body may then go without a chunk arriving. A stall window, not
 * a total deadline: one huge row can still make a page that takes minutes on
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
