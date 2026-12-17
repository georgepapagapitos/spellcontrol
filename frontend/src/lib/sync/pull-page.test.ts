// @vitest-environment node
//
// The per-page timers on a sync pull (E1166), through the real `pullSync` with
// `fetch` stubbed: headers get their own long window, the body a stall window
// per chunk. A request that never answers fails; a slow page that keeps
// arriving does not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pullPage, PULL_HEADERS_TIMEOUT_MS, PULL_STALL_TIMEOUT_MS } from './pull-page';

const PAGE = { rows: [], cursor: 7, hasMore: false };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A response whose body arrives as `parts`, `gapMs` apart, then optionally stalls. */
function streamed(parts: string[], gapMs: number, stallAfter = false): Response {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (i >= parts.length) {
        // A stalled body: the end is far past the stall window.
        if (stallAfter) await sleep(10 * PULL_STALL_TIMEOUT_MS);
        ctrl.close();
        return;
      }
      await sleep(gapMs);
      ctrl.enqueue(enc.encode(parts[i++]));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** A fetch that answers only when its signal aborts, the way a hung server does. */
function hungFetch(): ReturnType<typeof vi.fn> {
  return vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      })
  );
}

/** Settles to the page or the error message, so a test can read either. */
const outcome = (p: Promise<unknown>) =>
  p.then(
    (v) => v,
    (e: Error) => e.message
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pullPage', () => {
  it('fails at the header limit when no response ever arrives, and aborts the request', async () => {
    const fetchMock = hungFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = outcome(pullPage(0, true));
    // Well past the body's stall window: headers have their own, longer one.
    await vi.advanceTimersByTimeAsync(PULL_HEADERS_TIMEOUT_MS - 1);
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal!;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatch(/no response after 120000ms/);
    expect(signal.aborted).toBe(true);
  });

  it('fails a request that never answers even when fetch ignores the abort', async () => {
    // Settled by hand after the limit, to prove the late body is never returned.
    let answer!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (answer = r)))
    );
    const result = outcome(pullPage(0, true));
    await vi.advanceTimersByTimeAsync(PULL_HEADERS_TIMEOUT_MS);
    answer(new Response(JSON.stringify({ rows: [], cursor: 99, hasMore: false })));
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toMatch(/no response/);
  });

  it('waits for headers that take 100 s, as a heavy page on a busy server can', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(100_000);
        return new Response(JSON.stringify(PAGE), { status: 200 });
      })
    );
    const result = outcome(pullPage(0, true));
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await result).toEqual(PAGE);
  });

  it('does not fire on a big page that keeps arriving, however long it takes', async () => {
    // Slow headers, then five minutes of body with a chunk every 20 s: slower
    // in total than any fixed deadline, never silent for the stall window.
    const json = JSON.stringify({ ...PAGE, rows: Array.from({ length: 15 }, (_, i) => ({ i })) });
    const parts = json.match(/.{1,8}/gs)!.slice(0, 15);
    parts.push(json.slice(parts.join('').length));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(90_000);
        return streamed(parts, 20_000);
      })
    );
    const result = outcome(pullPage(0, true));
    await vi.advanceTimersByTimeAsync(90_000 + parts.length * 20_000);
    expect(await result).toEqual(JSON.parse(json));
  });

  it('fails a body that goes a stall window without a chunk', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(60_000);
        return streamed(['{"rows":[', '{"i":1}'], 1000, true);
      })
    );
    let settled = false;
    const result = outcome(pullPage(0, true)).finally(() => (settled = true));
    // Headers at 60 s, two chunks 1 s apart, then nothing: it fails a stall
    // window after the last chunk, long before the header limit would.
    await vi.advanceTimersByTimeAsync(62_000 + PULL_STALL_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatch(/stalled for 30000ms/);
  });
});
