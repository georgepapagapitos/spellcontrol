// LIVE_GEN_HTTP_CACHE_MODE for the live harness's HTTP cache
// (deckGenerator.live.test.ts, LIVE_GEN_HTTP_CACHE=<dir>).
//
//   record (the default): a cache miss goes to the network and is saved.
//   replay: a cache miss never reaches the network. The fetch fails, the URL
//     is recorded against the row, and the row reports a HARD `errors`
//     violation naming it, so a panel run from a warmed cache either reads
//     only recorded data or says exactly what it was missing.
//
// A failed fetch alone would not fail the row: the generator treats a dead
// EDHREC or Scryfall answer as degraded data and still builds a deck.
import type { InvariantViolation } from './deckInvariants';

export type HttpCacheMode = 'record' | 'replay';

export function httpCacheMode(raw: string | undefined): HttpCacheMode {
  if (raw === undefined || raw === '' || raw === 'record') return 'record';
  if (raw === 'replay') return 'replay';
  throw new Error(`LIVE_GEN_HTTP_CACHE_MODE is "${raw}"; use record or replay`);
}

/** The URLs a row asked for that the cache did not hold. */
export class ReplayMisses {
  private urls: string[] = [];

  /** Record the miss and fail the fetch the way a dead network does. */
  miss(url: string): never {
    this.urls.push(url);
    throw new TypeError(`replay cache miss: ${url}`);
  }

  /** The row's misses as violations, clearing them for the next row. */
  take(): InvariantViolation[] {
    const urls = [...new Set(this.urls)];
    this.urls = [];
    return urls.map((url) => ({
      level: 'HARD',
      check: 'errors',
      detail: `replay cache miss: ${url}`,
    }));
  }
}
