import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import { getOwnPrice } from '@/lib/collection/printing-prices';
import { getCachedCard, getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { getCurrency } from '@/lib/collection/currency';

/**
 * Market prices for the *missing* piece of each near-miss combo.
 *
 * These can't come from the collection: a combo is "one away" precisely
 * because that card ISN'T owned, so there's no local row carrying a price.
 * They have to be fetched.
 *
 * `getCardsByNames` batches internally, but the one-away list can still run to
 * a couple hundred rows, so this caps what it asks for.
 *
 * Hard cap at MAX_PRICED names, no virtualization-aware windowing.
 * Rows past the cap simply render without a price, which is the same as an
 * unpriced card and reads fine. Upgrade path if the list gets long enough to
 * matter: virtualize the list and price only the visible window.
 */
const MAX_PRICED = 60;

const EMPTY: Map<string, number> = new Map();

export function useMissingCardPrices(names: readonly string[]): Map<string, number> {
  return useCardPriceLookup(names).prices;
}

/**
 * Prices keyed by lowercased name, plus whether this list's lookup has
 * finished, so a caller that treats "no price" as meaningful (the upgrade
 * plan leaves unpriced cards out) can wait instead of reading a miss.
 *
 * `deadlineMs` bounds that wait: a throttled Scryfall can hold a batch for
 * minutes (E1231). Past it the lookup ends with the prices that did arrive and
 * `incomplete` set, and a late answer is ignored. `retry` asks again.
 */
export function useCardPriceLookup(
  names: readonly string[],
  max = MAX_PRICED,
  deadlineMs?: number
): { prices: Map<string, number>; loaded: boolean; incomplete: boolean; retry: () => void } {
  // Keyed by the request it belongs to, so switching lists yields nothing
  // rather than briefly showing the previous list's prices — and so the empty
  // and stale cases are DERIVED on the way out instead of needing a
  // synchronous setState inside the effect (which cascades renders).
  const [state, setState] = useState<{
    key: string;
    prices: Map<string, number>;
    incomplete: boolean;
  }>({ key: '', prices: EMPTY, incomplete: false });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Stable key so an unstable array identity doesn't refire the fetch.
  const wanted = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const n of names) {
      const key = n.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(n);
      if (out.length >= max) break;
    }
    return out;
  }, [names, max]);
  const key = `${attempt}#${wanted.join('|').toLowerCase()}`;

  useEffect(() => {
    if (wanted.length === 0) return;
    let over = false;
    let unanswered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const currency = getCurrency() === 'EUR' ? 'EUR' : 'USD';

    const settle = (
      cards: Iterable<[string, ScryfallCard | undefined]>,
      incomplete: boolean
    ): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      const next = new Map<string, number>();
      for (const [name, card] of cards) {
        const raw = card && getOwnPrice(card, currency);
        const value = raw == null ? NaN : Number(raw);
        if (Number.isFinite(value)) next.set(name.toLowerCase(), value);
      }
      setState({ key, prices: next, incomplete });
    };

    if (deadlineMs) {
      // What the lookup had resolved by now is in the card cache.
      timer = setTimeout(
        () =>
          settle(
            wanted.map((n) => [n, getCachedCard(n)]),
            true
          ),
        deadlineMs
      );
    }
    getCardsByNames(wanted, undefined, undefined, { onUnanswered: () => (unanswered = true) })
      .then((cards) => settle(cards, unanswered))
      // A price is a nice-to-have on a discovery list — a failed lookup
      // shows no price rather than an error the user can't act on.
      .catch(() => settle([], true));

    return () => {
      over = true;
      clearTimeout(timer);
    };
    // `key` is derived from `wanted`'s contents, so it covers both.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, deadlineMs]);

  const current = state.key === key;
  return {
    prices: current ? state.prices : EMPTY,
    loaded: wanted.length === 0 || current,
    incomplete: current && state.incomplete,
    retry,
  };
}
