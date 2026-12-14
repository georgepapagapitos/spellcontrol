// What one live-harness row (deckGenerator.live.test.ts) asked the network
// for: HTTP cache hits and misses, and every REQUEST whose last answer in the
// row was a failure, to the public APIs.
//
// A request is its method, URL and body: Scryfall's POST /cards/collection
// batches share one URL, so keying by URL would let batch 2's 200 erase batch
// 1's 500. Both clients retry a 429 or 503 by sending the same request again,
// so a failure that a retry later answered is weather, not a degraded build.
// Only a request still failing when the row ends means the generator built
// from less data than it asked for: the E1141 stress matrix counts those rows
// as network fallbacks, keeps their findings out of its verdict, and calls the
// run invalid past a threshold (scripts/live-matrix-lib.mjs).
//
// A failure is any answer that is not a definitive one (classifyAnswer): a
// thrown fetch, a 5xx, a 429, a Cloudflare 403, a 408 or 410. A 404 is a real
// "no such card or page", as is EDHREC's S3 403 for a page that does not
// exist, and a Scryfall 400 is a search the generator wrote wrong: those are
// product findings, not network weather.
//
// Attribution: the harness takes the ledger when a row ends. A fetch the
// generator started and never awaited (none is known today) would land in the
// next row's ledger; the row boundary is the best cheap attribution there is.

export interface RowNetwork {
  /** Requests answered from LIVE_GEN_HTTP_CACHE. */
  cacheHits: number;
  /** Requests that went to the network. */
  cacheMisses: number;
  /** Requests whose last answer in the row was a failure, as "<status> <url>". */
  failures: string[];
}

export type AnswerClass = 'ok' | 'definitive' | 'failure';

const isPublic = (url: string) => /^https?:\/\//.test(url);

/** EDHREC serves its JSON from S3, which answers a page that doesn't exist with 403. */
export function isMissingS3Page(url: string, body: string): boolean {
  return /^https:\/\/json\.edhrec\.com\//.test(url) && body.includes('<Code>AccessDenied</Code>');
}

/** Scryfall's 400 for a search it cannot parse: the query's fault, not the network's. */
export function isScryfallBadRequest(url: string, body: string): boolean {
  if (!/^https:\/\/api\.scryfall\.com\//.test(url)) return false;
  try {
    const parsed = JSON.parse(body) as { object?: string; code?: string };
    return parsed.object === 'error' && parsed.code === 'bad_request';
  } catch {
    return false;
  }
}

/**
 * What an answer means for the build. `body` is read only for a 400 or 403,
 * the statuses whose meaning depends on who sent them.
 */
export function classifyAnswer(url: string, status: number | 'network', body = ''): AnswerClass {
  if (status === 'network') return 'failure';
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404) return 'definitive';
  if (status === 403 && isMissingS3Page(url, body)) return 'definitive';
  if (status === 400 && isScryfallBadRequest(url, body)) return 'definitive';
  return 'failure';
}

export class NetworkLedger {
  private hits = 0;
  private misses = 0;
  private failing = new Map<string, string>();

  hit(): void {
    this.hits++;
  }

  /** A request that went to the network (the backend proxy is not counted). */
  miss(url: string): void {
    if (isPublic(url)) this.misses++;
  }

  /**
   * The answer a request got. `request` tells retries of one request apart
   * from different requests to the same URL (method, URL and body). A relative
   * URL is the app's own backend proxy (/api/cards/named,
   * /api/edhrec/page/...), which the harness does not run: the clients try it
   * first and fall back to the public API by design, so it is never a fallback.
   */
  answer(url: string, status: number | 'network', kind: AnswerClass, request = url): void {
    if (!isPublic(url)) return;
    if (kind === 'failure') this.failing.set(request, `${status} ${url}`);
    else this.failing.delete(request);
  }

  /** The row's ledger, clearing it for the next row. */
  take(): RowNetwork {
    const out = {
      cacheHits: this.hits,
      cacheMisses: this.misses,
      failures: [...this.failing.values()],
    };
    this.hits = 0;
    this.misses = 0;
    this.failing.clear();
    return out;
  }
}
