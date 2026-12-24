/**
 * The wire side of a price refresh: one `/api/refresh-prices` request with its
 * retries, and the per-finish cache entries its answer makes. The collection
 * store decides which printings to ask for and when to publish them.
 */
import { priceKey, type PriceEntry } from './card-prices';
import { setReleaseDates } from '@/lib/cards/card-release-dates';
import { setImageVersions } from '@/lib/cards/card-image-versions';
import { fetchWithAbortTimeout } from '@/lib/api/fetch-utils';

// Per-chunk request cap. Cold price lookups fan out to Scryfall server-side and
// can take tens of seconds; without a ceiling a stalled request would hang the
// whole refresh forever. Matches the import path's TIMEOUT_MS.
const PRICE_REQUEST_TIMEOUT_MS = 120_000;
// Gateway/server statuses that are transient and worth retrying: Fly
// cold-start/restart or a redeploy (502/503/504) and rate limiting (429),
// or an upstream Scryfall 5xx forwarded through /api/refresh-prices. Mirrors
// /api/import's isRetryableStatus — a plain 4xx is the client's fault and
// still fails fast.
const PRICE_RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
// Backoff before each retry; gives a cold/restarting machine time to recover.
// Zero delays under test so the suite stays fast (same pattern as api.ts).
const PRICE_RETRY_DELAYS_MS: readonly number[] =
  import.meta.env.MODE === 'test' ? [0, 0] : [1500, 4000];

// The server returns a price per FINISH for each printing (foil and
// non-foil of the same printing differ); each value is already
// fallback-resolved server-side. `usdFoil`/`usdEtched` are absent from
// a pre-finish server — those cards just degrade to the non-foil
// price. `eur*` are absent from a pre-EUR server — those entries stay
// eur-less, which an EUR viewer counts as stale (see PriceEntry).
export type FinishPrices = Record<
  string,
  {
    usd: number;
    usdFoil?: number;
    usdEtched?: number;
    eur?: number;
    eurFoil?: number;
    eurEtched?: number;
    pricedAt: number;
  }
>;
// Fan a printing's per-finish prices out to finish-keyed cache entries.
// A finish with no price in EITHER currency stays unkeyed so the card
// keeps counting as stale rather than freezing at $0. A finish priced
// in only one currency IS written (the other currency shows an honest
// dash and retries on the next daily staleness pass).
export const fanOutPrices = (src: FinishPrices): Record<string, PriceEntry> => {
  const e: Record<string, PriceEntry> = {};
  const put = (key: string, usd: number | undefined, eur: number | undefined, at: number) => {
    if (!(usd ?? 0) && !(eur ?? 0)) return;
    e[key] = { usd: usd ?? 0, pricedAt: at };
    if (eur !== undefined) e[key].eur = eur;
  };
  for (const [id, p] of Object.entries(src)) {
    put(priceKey(id, 'nonfoil'), p.usd, p.eur, p.pricedAt);
    put(priceKey(id, 'foil'), p.usdFoil, p.eurFoil, p.pricedAt);
    put(priceKey(id, 'etched'), p.usdEtched, p.eurEtched, p.pricedAt);
  }
  return e;
};
// Fetch one chunk, retrying transient failures before giving up. Cold
// price lookups take tens of seconds, so TWO classes of failure are
// expected and recoverable — and BOTH must retry or a whole refresh
// aborts on a blip:
//   - the fetch rejects: a dropped connection on a flaky mobile link,
//     the abort timeout, or the browser's own
//     layer reusing a pooled keep-alive socket the server already
//     half-closed;
//   - the response is a transient gateway/server status
//     (429/502/503/504): Fly cold-starting, mid-restart, or a redeploy,
//     or an upstream Scryfall 5xx forwarded through.
// The old code retried only the first and surfaced every HTTP error at
// once — so a boot-time refresh on native (fired the instant the app
// resumes, often against a still-cold backend) threw a bare 502 that
// the always-warm web app rarely hit. /api/import already retries these
// exact statuses; this brings price refresh in line. A non-transient
// 4xx still fails fast — retrying a bad body just fails again.
const sleep = (ms: number) =>
  ms <= 0 ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, ms));
/** One request's prices, and whether it moved any image stamp on this device. */
export const fetchPriceChunk = async (
  batch: string[]
): Promise<{ prices: FinishPrices; imagesMoved: boolean }> => {
  let imagesMoved = false;
  for (let attempt = 0; ; attempt++) {
    let res: { ok: boolean; status: number; body: unknown };
    try {
      // The body read is inside the timeout too: a stalled body
      // used to hang the refresh with the clock already stopped.
      res = await fetchWithAbortTimeout(
        '/api/refresh-prices',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scryfallIds: batch }),
        },
        PRICE_REQUEST_TIMEOUT_MS,
        'Price refresh timed out.',
        async (r) => ({
          ok: r.ok,
          status: r.status,
          body: r.ok ? await r.json() : await r.json().catch(() => ({})),
        })
      );
    } catch (err) {
      if (attempt >= PRICE_RETRY_DELAYS_MS.length) throw err;
      await sleep(PRICE_RETRY_DELAYS_MS[attempt]);
      continue;
    }
    if (res.ok) {
      const json = res.body as {
        prices: FinishPrices;
        releasedAt?: Record<string, string>;
        imageVersions?: Record<string, string>;
      };
      // Per-printing release dates ride along on this response (see
      // the route). They need none of the reconciliation prices do —
      // immutable, device-local, absent-means-unknown — so they land
      // in their own cache here and the rest of this flow ignores
      // them. Absent from a pre-release-date server: those cards just
      // keep dating from their set/drop.
      if (json.releasedAt) setReleaseDates(json.releasedAt);
      if (json.imageVersions && setImageVersions(json.imageVersions)) imagesMoved = true;
      return { prices: json.prices, imagesMoved };
    }
    const body = res.body as { error?: string };
    const err = new Error(
      body.error || "The price service isn't responding. Try again in a moment."
    );
    if (!PRICE_RETRYABLE_STATUS.has(res.status) || attempt >= PRICE_RETRY_DELAYS_MS.length)
      throw err;
    await sleep(PRICE_RETRY_DELAYS_MS[attempt]);
  }
};
