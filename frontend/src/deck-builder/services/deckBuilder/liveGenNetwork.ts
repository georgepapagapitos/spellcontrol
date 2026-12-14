// What one live-harness row (deckGenerator.live.test.ts) asked the network
// for: HTTP cache hits and misses, and every URL whose LAST answer in the row
// was a failure (a thrown fetch, a 5xx, a 429 the client gave up on), to the
// public APIs.
//
// Both clients retry a 429 or 503 on their own, so a failure that a retry
// later answered is weather, not a degraded build. Only a URL still failing
// when the row ends means the generator built from less data than it asked
// for: the E1141 stress matrix counts those rows as network fallbacks, keeps
// their findings out of its verdict, and calls the run invalid past a
// threshold (scripts/live-matrix-lib.mjs).

export interface RowNetwork {
  /** Requests answered from LIVE_GEN_HTTP_CACHE. */
  cacheHits: number;
  /** Requests that went to the network. */
  cacheMisses: number;
  /** URLs whose last answer in the row was a failure, as "<status> <url>". */
  failures: string[];
}

const isPublic = (url: string) => /^https?:\/\//.test(url);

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
   * The answer a URL got: a status, or 'network' for a thrown fetch. A
   * relative URL is the app's own backend proxy (/api/cards/named,
   * /api/edhrec/page/...), which the harness does not run: the clients try it
   * first and fall back to the public API by design, so it is never a fallback.
   */
  answer(url: string, status: number | 'network'): void {
    if (!isPublic(url)) return;
    if (status === 'network' || status === 429 || status >= 500) {
      this.failing.set(url, `${status} ${url}`);
    } else {
      this.failing.delete(url);
    }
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
