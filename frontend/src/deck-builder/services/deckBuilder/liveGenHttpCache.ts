// LIVE_GEN_HTTP_CACHE_MODE for the live harness's HTTP cache
// (deckGenerator.live.test.ts, LIVE_GEN_HTTP_CACHE=<dir>).
//
//   record (the default): a cache miss goes to the network and is saved.
//   replay: a cache miss never reaches the network. The fetch fails, the URL
//     is recorded against the row, and the row reports a HARD `errors`
//     violation naming it, so a panel run from a warmed cache either reads
//     only recorded data or says exactly what it was missing. The network
//     ledger counts the miss as a failure too (liveGenNetwork.ts), so the
//     stress matrix lists that row's findings as degraded instead of blocking.
//     The app's relative /api proxy URLs are never misses: the harness runs no
//     backend, so they fail as they do live and the clients fall back.
//
// A failed fetch alone would not fail the row: the generator treats a dead
// EDHREC or Scryfall answer as degraded data and still builds a deck.
import type { InvariantViolation } from './deckInvariants';
import type { AnswerClass } from './liveGenNetwork';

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

/**
 * Whether an answer may be written to the cache: a definitive one (a 404, an
 * EDHREC S3 403 for a missing page, a Scryfall search-syntax 400) is as stable
 * as data, and a 2xx only when it is JSON. A 200 HTML page is a captive portal
 * or a challenge page, and caching it would replay a broken answer all week.
 * A failure (429, 5xx, a Cloudflare 403) is weather and is always retried live.
 */
export function cacheable(kind: AnswerClass, contentType: string | null): boolean {
  if (kind === 'definitive') return true;
  return kind === 'ok' && /\bjson\b/i.test(contentType ?? '');
}
