/**
 * Device-local card price cache, keyed by Scryfall printing id (`scryfallId`).
 *
 * Card prices are GLOBAL reference data — the same for everyone, sourced from
 * Scryfall — NOT per-user data. They must therefore never ride the per-user
 * sync path. Previously prices lived on the synced `EnrichedCard` row, so a
 * daily price refresh of a ~12k collection re-uploaded every row to the server
 * and re-pulled it on every other device (the "constantly syncing" churn, and a
 * boot-time OOM). This module holds prices on-device instead: the synced card
 * row carries no price, and `applyPrices` merges the live value back onto cards
 * in memory for display / sort / binder routing.
 *
 * localStorage-backed — one keyed map, loaded once into memory at
 * boot and fully rewritten on refresh. The payload is small (unique printings ×
 * ~40 bytes ≈ well under the quota). If it ever janks on a huge library, move
 * to the device-local offline IDB (`spellcontrol-offline`), where the rest of
 * the reference data already lives. See [[project_offline_vs_sync_caches]].
 */

import { getCurrency } from './currency';

const LS_KEY = 'spellcontrol:card-prices';

export interface PriceEntry {
  /** USD market price; 0 when Scryfall has no price for this printing+finish. */
  usd: number;
  /**
   * EUR (Cardmarket) market price. `undefined` means the entry predates EUR
   * support and hasn't been re-fetched yet — an EUR viewer treats such a card
   * as never priced so the stale-refresh machinery backfills it. `0` means
   * fetched and Scryfall has no EUR price (an honest dash).
   */
  eur?: number;
  /**
   * Epoch ms when this entry was last sourced/checked. 0 means no dollar figure
   * is known: the entry holds a euro one only, and a dollar lookup passes it by.
   */
  pricedAt: number;
  /** When `eur` was sourced, where that is older than `pricedAt`: a save had a newer `usd` only. */
  eurAt?: number;
}

/**
 * Cache key for a printing's price. Price depends on FINISH (a foil and a
 * non-foil of the same printing have different prices), so foil/etched copies
 * get their own key. Non-foil stays the bare `scryfallId` — that's the legacy
 * key, so existing cached entries keep working and only foils need repopulating.
 */
export function priceKey(scryfallId: string, finish?: string): string {
  return finish && finish !== 'nonfoil' ? `${scryfallId}:${finish}` : scryfallId;
}

let cache = new Map<string, PriceEntry>();
let loaded = false;

// Change signal for the cache (useSyncExternalStore shape): a monotonically
// increasing version plus subscribers, bumped whenever setPrices stores
// something new. Lets a deck that is already on screen re-read prices when a
// background refresh lands, without any store or synced row changing.
let version = 0;
const listeners = new Set<() => void>();

export function subscribePrices(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getPricesVersion(): number {
  return version;
}

/** Load the cache from localStorage into memory. Idempotent; call once at boot. */
export function loadPrices(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) cache = new Map(Object.entries(JSON.parse(raw) as Record<string, PriceEntry>));
  } catch {
    cache = new Map();
  }
}

function persist(): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(Object.fromEntries(cache)));
  } catch {
    /* quota / unavailable — prices are a refreshable nicety, never critical */
  }
}

/** Merge fetched prices (keyed by scryfallId) into the device cache. */
export function setPrices(entries: Record<string, PriceEntry>): void {
  loadPrices();
  let changed = false;
  for (const [id, e] of Object.entries(entries)) {
    const cur = cache.get(id);
    if (
      cur &&
      cur.usd === e.usd &&
      cur.eur === e.eur &&
      cur.pricedAt === e.pricedAt &&
      cur.eurAt === e.eurAt
    )
      continue; // no-op
    cache.set(id, e);
    changed = true;
  }
  // Only touch localStorage when something actually changed — `persistCardsState`
  // re-seeds the whole collection's prices on every persist, and re-serializing
  // a large map on an unrelated mutation (e.g. renaming a binder) would jank.
  if (changed) {
    persist();
    version++;
    for (const fn of [...listeners]) fn();
  }
}

export function getPrice(scryfallId: string, finish?: string): PriceEntry | undefined {
  loadPrices();
  return cache.get(priceKey(scryfallId, finish));
}

/** Test-only: reset the in-memory cache + loaded flag. */
export function _resetForTests(): void {
  cache = new Map();
  loaded = false;
  version = 0;
  listeners.clear();
}

/**
 * True when a card's `purchasePrice` is its own manual override (E204), not a
 * market price: it must never enter the shared cache.
 */
export function holdsPriceOverride(c: { purchasePrice?: number; priceOverride?: number }): boolean {
  return c.priceOverride !== undefined && c.purchasePrice === c.priceOverride;
}

/** When the display currency's figure was sourced; undefined when it never was. */
function pricedAtIn(e: PriceEntry | undefined, currency: string): number | undefined {
  if (!e || currency !== 'EUR') return e?.pricedAt;
  return e.eur === undefined ? undefined : (e.eurAt ?? e.pricedAt);
}

/**
 * The entry a copy reads: its finish's own, else the non-foil one (a legacy
 * cache, or a finish not refreshed yet). A euro-only entry doesn't exist for a
 * dollar lookup.
 */
function entryIn(
  scryfallId: string,
  finish: string | undefined,
  currency: string
): PriceEntry | undefined {
  const usable = (e: PriceEntry | undefined) =>
    e && (currency === 'EUR' || e.pricedAt !== 0) ? e : undefined;
  return (
    usable(cache.get(priceKey(scryfallId, finish))) ??
    (finish && finish !== 'nonfoil' ? usable(cache.get(scryfallId)) : undefined)
  );
}

/** True while a card's manual override is in the display currency, so it applies. */
function overrideApplies(
  c: { priceOverride?: number; priceOverrideCurrency?: string },
  currency: string
): boolean {
  return c.priceOverride !== undefined && (c.priceOverrideCurrency ?? 'USD') === currency;
}

/**
 * The printings among `cards` whose market price is missing or older than
 * `maxAgeMs`: what a background refresh has to ask for.
 *
 * A card's `pricedAt` answers that, except for a proxy or a manually priced
 * copy: `applyPrices` gives those none, though their printing is priced in the
 * cache like any other, so their age is read there.
 */
export function stalePrintingIds(
  cards: ReadonlyArray<{
    scryfallId: string;
    finish?: string;
    pricedAt?: number;
    proxy?: boolean;
    priceOverride?: number;
    priceOverrideCurrency?: string;
  }>,
  maxAgeMs: number,
  now: number
): string[] {
  loadPrices();
  const currency = getCurrency();
  const ids = new Set<string>();
  for (const c of cards) {
    if (!c.scryfallId) continue;
    let { pricedAt } = c;
    if (c.proxy || overrideApplies(c, currency)) {
      pricedAt = pricedAtIn(entryIn(c.scryfallId, c.finish, currency), currency);
    }
    if (now - (pricedAt ?? 0) > maxAgeMs) ids.add(c.scryfallId);
  }
  return [...ids];
}

/**
 * Return cards with `purchasePrice`/`pricedAt` filled from the device-local
 * cache, in the app-wide display currency. The synced card row carries NO
 * price, so this is what gives an in-memory card a usable price for display /
 * sort / routing. The lookup is FINISH-AWARE (a foil reads the foil price):
 *   - exact finish hit (`scryfallId:finish` for foil/etched) → use it;
 *   - else the bare-`scryfallId` non-foil entry (legacy cache, or a foil whose
 *     finish-specific price hasn't been refreshed yet) → use it as a stopgap;
 *   - else the card's own carried price (legacy synced row from before prices
 *     moved off-row) → keep it;
 *   - otherwise → 0 (Scryfall has no current price → honest $0).
 * With EUR active, an entry that predates EUR support (no `eur` field) is
 * treated as never priced — `pricedAt` comes back undefined so the
 * stale-refresh machinery re-fetches it rather than freezing it at €0.
 * `purchasePrice` is ALWAYS a number on the way out, so reducers/formatters
 * never see `undefined`/`NaN`. A new array is returned only when something
 * changed, so a no-op merge keeps the reference and downstream `useMemo`s skip.
 *
 * A `proxy: true` card is force-priced to 0 regardless of what the cache
 * holds — it isn't the real printing, so it has no market value, and every
 * consumer (collection total, movers, budget/binder price rules, price
 * filters) reads `purchasePrice` off the cards this function returns, so
 * guarding here is the single chokepoint. This never touches `acquiredPrice`
 * (cost basis) — a proxy can genuinely have cost the user money to print.
 *
 * A `priceOverride` (E204 — a manual market-price correction for a copy
 * Scryfall prices wrong or not at all: altered, signed, graded, misprint, an
 * obscure foreign printing) wins over BOTH the live cache and the proxy
 * default above — it's checked first. An explicit per-copy value is more
 * specific than a blanket default; a proxy the user has explicitly priced
 * (an alter someone paid real money for) should show what they said, not
 * silently zero back out. The override only applies while
 * `priceOverrideCurrency` (absent = USD) matches the active display
 * currency — there's no FX conversion in this app, so a currency-mismatched
 * override is left unapplied here (falls through to the real market price)
 * rather than showing a wrong-currency number as if it were live;
 * `PriceOverrideBadge` is what tells the user it's set but dormant.
 */
export function applyPrices<
  T extends {
    scryfallId: string;
    finish?: string;
    purchasePrice?: number;
    pricedAt?: number;
    proxy?: boolean;
    priceOverride?: number;
    priceOverrideCurrency?: string;
  },
>(cards: T[]): T[] {
  loadPrices();
  const wantEur = getCurrency() === 'EUR';
  const activeCurrency = wantEur ? 'EUR' : 'USD';
  let mutated = false;
  const out = cards.map((c) => {
    if (overrideApplies(c, activeCurrency)) {
      if (c.purchasePrice === c.priceOverride && c.pricedAt === undefined) return c;
      mutated = true;
      return { ...c, purchasePrice: c.priceOverride as number, pricedAt: undefined };
    }
    if (c.proxy) {
      if (c.purchasePrice === 0 && c.pricedAt === undefined) return c;
      mutated = true;
      return { ...c, purchasePrice: 0, pricedAt: undefined };
    }
    const e = entryIn(c.scryfallId, c.finish, activeCurrency);
    let price: number;
    let pricedAt: number | undefined;
    if (!e && (cache.has(priceKey(c.scryfallId, c.finish)) || cache.has(c.scryfallId))) {
      // A euro-only entry, read for dollars: the row's own figure may be euros.
      price = 0;
      pricedAt = undefined;
    } else if (!e) {
      price = c.purchasePrice ?? 0;
      pricedAt = c.pricedAt;
    } else if (wantEur && e.eur === undefined) {
      price = 0;
      pricedAt = undefined;
    } else {
      price = wantEur ? (e.eur as number) : e.usd;
      pricedAt = pricedAtIn(e, activeCurrency);
    }
    if (c.purchasePrice === price && c.pricedAt === pricedAt) return c;
    mutated = true;
    return { ...c, purchasePrice: price, pricedAt };
  });
  return mutated ? out : cards;
}
