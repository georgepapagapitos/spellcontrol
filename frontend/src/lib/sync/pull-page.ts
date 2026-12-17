import { pullSync, type SyncPullPage } from '@/lib/account/auth-api';

/**
 * How long one page of a pull may go without a byte arriving before the pull
 * gives up and fails (E1166). With no deadline, a GET /api/sync that never
 * answered held every index page on its loader and `retryAccountLoad`
 * waiting, because the first pull never settled.
 *
 * A stall timer, not a total deadline, because a page can be huge: the sync
 * route sends uncompressed JSON, and a deck row carries its cached analysis,
 * so the local test account's first page (669 rows, 50 decks) measured 28 MB.
 * On Chrome's "Slow 3G" profile (400 kbps, 2 s round trip) that page takes
 * about nine minutes, which no fixed deadline short enough to catch a hang
 * could allow. It does arrive steadily, though: the body streams in chunks of
 * about 64 KB (measured), one every second or two on that link. So the clock
 * restarts on the headers and on every chunk. The first byte is the longest
 * wait, since the server builds the whole page before sending it (about 0.5 s
 * for that 28 MB page locally). 30 s covers that query on a busy server plus
 * the 2 s round trip many times over; a gap that long mid-body is a dead
 * connection. Per page, so Retry resumes from the last page that landed.
 */
export const PULL_STALL_TIMEOUT_MS = 30_000;

/**
 * One page of the delta stream, failed after `PULL_STALL_TIMEOUT_MS` with no
 * progress. On a stall the request is aborted and this rejects, so the pull
 * fails like any other failed pull. The race matters as well as the abort:
 * nothing awaits the request's promise once the stall wins, so a response
 * that arrives late anyway (a fetch that ignores its signal) is never applied.
 */
export async function pullPage(since: number, fresh: boolean): Promise<SyncPullPage> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stall: () => void = () => {};
  const stalled = new Promise<never>((_, reject) => {
    stall = () => {
      controller.abort();
      reject(new Error(`sync pull stalled for ${PULL_STALL_TIMEOUT_MS}ms`));
    };
  });
  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(stall, PULL_STALL_TIMEOUT_MS);
  };
  kick();
  const request = pullSync(since, undefined, fresh, {
    signal: controller.signal,
    onProgress: kick,
  });
  // Once the stall wins, the aborted request still settles on its own.
  request.catch(() => {});
  try {
    return await Promise.race([request, stalled]);
  } finally {
    clearTimeout(timer);
  }
}
