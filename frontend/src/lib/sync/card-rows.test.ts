import { describe, it, expect, beforeEach } from 'vitest';
import { seedCardPrices, type EnrichedCardish } from './card-rows';
import { applyPrices, getPrice, setPrices, _resetForTests } from '@/lib/collection/card-prices';
import { useCurrencyStore } from '@/lib/collection/currency';

const card = (over: Partial<EnrichedCardish & { priceOverrideCurrency: string }> = {}) => ({
  copyId: 'c1',
  scryfallId: 's1',
  finish: 'nonfoil',
  purchasePrice: 0,
  ...over,
});

/** What a save does, then what a reload shows. */
function saveAndReload<T extends ReturnType<typeof card>>(cards: T[]) {
  const live = applyPrices(cards);
  seedCardPrices(live);
  return applyPrices(
    live.map(({ purchasePrice: _p, pricedAt: _a, ...rest }) => ({ ...rest, purchasePrice: 0 }))
  ) as Array<{ purchasePrice: number; pricedAt?: number }>;
}

beforeEach(() => {
  localStorage.clear();
  _resetForTests();
  useCurrencyStore.setState({ currency: 'USD' });
});

describe.each(['USD', 'EUR'] as const)('seedCardPrices, %s viewer', (currency) => {
  const own = currency === 'EUR' ? 'eur' : 'usd';
  const value = { USD: 10, EUR: 9 }[currency];
  beforeEach(() => {
    useCurrencyStore.setState({ currency });
    setPrices({
      s1: { usd: 10, eur: 9, pricedAt: 100 },
      's1:foil': { usd: 30, eur: 27, pricedAt: 100 },
    });
  });

  it('a save leaves a cached price in both currencies', () => {
    const [after] = saveAndReload([card()]);
    expect(after).toMatchObject({ purchasePrice: value, pricedAt: 100 });
    expect(getPrice('s1')).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
  });

  it('foil, etched (read from the non-foil entry) and several copies', () => {
    const after = saveAndReload([
      card({ copyId: 'a', finish: 'foil' }),
      card({ copyId: 'b', finish: 'etched' }),
      card({ copyId: 'c' }),
      card({ copyId: 'd' }),
    ]);
    expect(after[0].purchasePrice).toBe({ USD: 30, EUR: 27 }[currency]);
    expect(after[1].purchasePrice).toBe(value);
    expect(getPrice('s1', 'etched')).toBeUndefined();
    expect(getPrice('s1', 'foil')).toEqual({ usd: 30, eur: 27, pricedAt: 100 });
  });

  it('a price override never enters the cache, set in either currency', () => {
    for (const priceOverrideCurrency of ['USD', 'EUR']) {
      saveAndReload([card({ priceOverride: 500, priceOverrideCurrency })]);
      expect(getPrice('s1')).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
      // Straight from the edit dialog: the override stamped on a fresh pricedAt.
      seedCardPrices([
        card({ priceOverride: 500, priceOverrideCurrency, purchasePrice: 500, pricedAt: 999 }),
      ]);
      expect(getPrice('s1')).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
    }
  });

  it('a proxy and a $0 card write nothing', () => {
    seedCardPrices([card({ proxy: true, purchasePrice: 7, pricedAt: 999 })]);
    seedCardPrices([card({ purchasePrice: 0, pricedAt: 999 })]);
    expect(getPrice('s1')).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
  });

  it('a newer Scryfall (USD) price updates usd and keeps eur', () => {
    seedCardPrices([card({ purchasePrice: 11, pricedAt: 200 })]);
    expect(getPrice('s1')).toEqual({ usd: 11, eur: 9, pricedAt: 200, eurAt: 100 });
    expect(getPrice('s1')?.[own]).toBe(currency === 'EUR' ? 9 : 11);
  });

  it('an older copy of a price does not roll the cache back', () => {
    seedCardPrices([card({ purchasePrice: 2, pricedAt: 50 })]);
    expect(getPrice('s1')).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
  });
});

describe('seedCardPrices, no cache entry', () => {
  it('seeds a new card as USD, which a EUR viewer reads as not yet priced', () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    seedCardPrices([card({ purchasePrice: 4, pricedAt: 100 })]);
    expect(getPrice('s1')).toEqual({ usd: 4, pricedAt: 100 });
    const [after] = applyPrices([card()]);
    expect(after.purchasePrice).toBe(0);
    expect((after as { pricedAt?: number }).pricedAt).toBeUndefined();
  });

  it('gives a new foil its own entry, not the non-foil euro price', () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    setPrices({ s1: { usd: 10, eur: 9, pricedAt: 100 } });
    seedCardPrices([card({ finish: 'foil', purchasePrice: 40, pricedAt: 200 })]);
    const [foil] = applyPrices([card({ finish: 'foil' })]);
    expect(foil.purchasePrice).toBe(0);
    expect((foil as { pricedAt?: number }).pricedAt).toBeUndefined();
    useCurrencyStore.setState({ currency: 'USD' });
    expect(applyPrices([card({ finish: 'foil' })])[0].purchasePrice).toBe(40);
  });

  it('keeps the age of the euro figure when a newer USD price arrives', () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    setPrices({ s1: { usd: 10, eur: 9, pricedAt: 100 } });
    seedCardPrices([card({ purchasePrice: 11, pricedAt: 200 })]);
    seedCardPrices([card({ purchasePrice: 12, pricedAt: 300 })]);
    expect(applyPrices([card()])[0]).toMatchObject({ purchasePrice: 9, pricedAt: 100 });
    useCurrencyStore.setState({ currency: 'USD' });
    expect(applyPrices([card()])[0]).toMatchObject({ purchasePrice: 12, pricedAt: 300 });
  });

  it('does not restamp a price it already holds', () => {
    setPrices({ s1: { usd: 10, pricedAt: 100 } });
    seedCardPrices([card({ purchasePrice: 10, pricedAt: 999 })]);
    expect(getPrice('s1')).toEqual({ usd: 10, pricedAt: 100 });
  });
});
