// @vitest-environment node
//
// The per-page stall timer on a sync pull (E1166), through the real `pullSync`
// with `fetch` stubbed: a request that never answers fails, a slow page that
// keeps arriving does not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pullPage, PULL_STALL_TIMEOUT_MS } from './pull-page';

const PAGE = { rows: [], cursor: 7, hasMore: false };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A response whose body arrives as `parts`, `gapMs` apart, then optionally stops. */
function streamed(parts: string[], gapMs: number, stallAfter = false): Response {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (i >= parts.length) {
        if (stallAfter) return new Promise<void>(() => sleep(10 * PULL_STALL_TIMEOUT_MS));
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pullPage', () => {
  it('fails a request that never answers, and aborts it', async () => {
    const fetchMock = hungFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = pullPage(0, true).then(
      () => 'resolved',
      (e: Error) => e.message
    );
    await vi.advanceTimersByTimeAsync(PULL_STALL_TIMEOUT_MS - 1);
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal!;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatch(/stalled/);
    expect(signal.aborted).toBe(true);
  });

  it('fails a request that never answers even when fetch ignores the abort', async () => {
    // pending() is test-file scoped; a deferred we settle ourselves after the
    // stall reads the same and proves the late body is never returned.
    let answer!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (answer = r)))
    );
    const result = pullPage(0, true).then(
      (p) => p,
      (e: Error) => e
    );
    await vi.advanceTimersByTimeAsync(PULL_STALL_TIMEOUT_MS);
    answer(new Response(JSON.stringify({ rows: [], cursor: 99, hasMore: false })));
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBeInstanceOf(Error);
  });

  it('does not fire on a slow page that answers in time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(PULL_STALL_TIMEOUT_MS - 1000);
        return new Response(JSON.stringify(PAGE), { status: 200 });
      })
    );
    const result = pullPage(0, true);
    await vi.advanceTimersByTimeAsync(PULL_STALL_TIMEOUT_MS - 1000);
    await expect(result).resolves.toEqual(PAGE);
  });

  it('does not fire on a big page that keeps arriving, however long it takes', async () => {
    // Five minutes of body, a chunk every 20 s: slower in total than any fixed
    // deadline, never silent for the stall window.
    const json = JSON.stringify({ ...PAGE, rows: Array.from({ length: 15 }, (_, i) => ({ i })) });
    const parts = json.match(/.{1,8}/gs)!.slice(0, 15);
    parts.push(json.slice(parts.join('').length));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(PULL_STALL_TIMEOUT_MS - 1000);
        return streamed(parts, 20_000);
      })
    );
    let settled: unknown = 'pending';
    const result = pullPage(0, true).then(
      (p) => (settled = p),
      (e: Error) => (settled = e)
    );
    await vi.advanceTimersByTimeAsync(PULL_STALL_TIMEOUT_MS - 1000 + parts.length * 20_000);
    await result;
    expect(settled).toEqual(JSON.parse(json));
  });

  it('fails a body that stops arriving partway', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamed(['{"rows":[', '{"i":1}'], 1000, true))
    );
    const result = pullPage(0, true).then(
      () => 'resolved',
      (e: Error) => e.message
    );
    // Two chunks land 1 s apart, then nothing: it fails a stall window after
    // the last one, not after the request began.
    await vi.advanceTimersByTimeAsync(2000 + PULL_STALL_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatch(/stalled/);
  });
});
