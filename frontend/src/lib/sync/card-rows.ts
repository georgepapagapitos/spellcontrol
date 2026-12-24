/**
 * Pure helpers for the sync driver's card rows: the price fields that never
 * become synced data, the base rev a write builds on, and a card's
 * printing-group identity (E129). Split out of the driver (`index.ts`) to keep
 * it under its size ceiling.
 */
import {
  getPrice,
  setPrices,
  priceKey,
  holdsPriceOverride,
  type PriceEntry,
} from '@/lib/collection/card-prices';
import type * as estore from './entity-store';
import type * as queue from './mutation-queue';

/**
 * Card shape as far as the sync layer cares: an id (copyId) + optional importId,
 * plus scryfallId + the price fields we strip before a card ever becomes a
 * synced row. Prices are global reference data held device-locally (see
 * card-prices.ts), so they must never enter the sync queue / IDB-synced row —
 * otherwise a daily price refresh re-pushes the whole collection.
 */
export type EnrichedCardish = {
  copyId: string;
  importId?: string;
  scryfallId?: string;
  finish?: string;
  purchasePrice?: number;
  pricedAt?: number;
  proxy?: boolean;
  priceOverride?: number;
};

/** Return a copy of a card's data with the device-local price fields removed. */
export function stripCardPrice<T extends { purchasePrice?: number; pricedAt?: number }>(
  card: T
): Omit<T, 'purchasePrice' | 'pricedAt'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { purchasePrice, pricedAt, ...rest } = card;
  return rest;
}

export function baseRevFor(row: estore.StoredRow | undefined): number {
  if (!row) return 0;
  return row.syncedRev ?? (row.rev > 0 ? row.rev : 0);
}

/**
 * Card-only (E129): a row's printing+finish identity, used to detect a
 * cross-device cardinality change (add/delete) for the same printing before
 * committing it — see buildOutbound. `finish` defaults to 'nonfoil' for the
 * rare pre-finish-field row.
 */
export function cardGroupIdentity(data: unknown): queue.CardGroup | undefined {
  const d = data as { scryfallId?: string; finish?: string } | null;
  return d?.scryfallId ? { scryfallId: d.scryfallId, finish: d.finish ?? 'nonfoil' } : undefined;
}
export function cardGroupKeyStr(g: queue.CardGroup): string {
  return `${g.scryfallId}::${g.finish}`;
}

/**
 * Seed the device-local price cache from cards about to be persisted, BEFORE
 * their price is stripped for the synced row. This is the single chokepoint that
 * keeps every card-entry path (import, add, move-from-list, restore, …) showing
 * the right price after a reload — otherwise a freshly added card's price would
 * be stripped from the synced row with no device-local copy, and read $0 on the
 * next hydrate. Only positive prices are seeded: a placeholder $0 (e.g. a
 * cache-miss card from a prior hydrate) must stay unseeded so it keeps counting
 * as stale and gets a real price on the next refresh, rather than freezing at $0.
 *
 * A card does not say which currency its `purchasePrice` is in. It is either
 * what `applyPrices` read from the cache (the display currency, with the
 * cache's own `pricedAt`) or a Scryfall USD price with a later one. So a price
 * is written only where the cache has nothing as new, and only ever as `usd`:
 * a save must not put a euro figure there, or drop the stored `eur`, which keeps
 * its own age. A manual override and a proxy are about one copy, never the
 * printing.
 */
export function seedCardPrices(cards: ReadonlyArray<EnrichedCardish>): void {
  const entries: Record<string, PriceEntry> = {};
  for (const c of cards) {
    const { scryfallId, finish, purchasePrice: usd, pricedAt } = c;
    if (!scryfallId || typeof usd !== 'number' || !(usd > 0)) continue;
    if (c.proxy || holdsPriceOverride(c)) continue;
    // Key by printing+finish so a foil copy's price doesn't overwrite the
    // non-foil entry for the same printing (and vice versa).
    const key = priceKey(scryfallId, finish);
    const exact = entries[key] ?? getPrice(scryfallId, finish);
    // What `applyPrices` would read for this copy: a foil or etched copy with
    // no entry of its own reads the non-foil one.
    const read = exact ?? getPrice(scryfallId);
    // A row stamped with an entry's `eurAt` got its figure from that euro price.
    if (pricedAt !== undefined && (pricedAt === exact?.eurAt || pricedAt === read?.eurAt)) continue;
    // `pricedAt` 0 is a euro figure alone, which no dollar figure is older than.
    if (read && read.pricedAt !== 0 && !((pricedAt ?? 0) > read.pricedAt)) continue;
    // The same figure again says nothing new about how old it is.
    if (exact?.usd === usd) continue;
    // A foil or etched copy gets its own entry even where the non-foil one holds
    // a euro price: reading that one would show the wrong finish's price.
    entries[key] = {
      ...exact,
      usd,
      pricedAt: pricedAt ?? Date.now(),
      ...(exact?.eur !== undefined ? { eurAt: exact.eurAt ?? exact.pricedAt } : {}),
    };
  }
  setPrices(entries);
}

/**
 * Card-only (E129): confirmed (server-known) member count per printing+finish
 * group, computed once per persist so a brand-new copyId only gets tagged for
 * the reject-stale check when it's joining an ALREADY-owned group. A
 * first-time bulk import creates thousands of brand-new groups with zero
 * pre-existing members — none of those need (or can cheaply afford) the
 * server round-trip a check costs, and skipping them keeps import perf
 * unchanged.
 */
export function confirmedGroupCounts(local: estore.StoredRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of local) {
    if (baseRevFor(row) <= 0) continue;
    const g = cardGroupIdentity(row.data);
    if (!g) continue;
    const k = cardGroupKeyStr(g);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}
