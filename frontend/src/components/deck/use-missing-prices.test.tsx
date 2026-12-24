// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const getCardsByNames = vi.fn();
const getCardPrice = vi.fn();
const getCachedCard = vi.fn();
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCardsByNames: (names: string[], _p?: unknown, _s?: unknown, opts?: object) =>
    getCardsByNames(names, opts),
  getCachedCard: (name: string) => getCachedCard(name),
  getCardPrice: (card: unknown, currency: string) => getCardPrice(card, currency),
}));
const viewer = { currency: 'USD' };
vi.mock('@/lib/collection/currency', () => ({ getCurrency: () => viewer.currency }));

import { useCardPriceLookup, useMissingCardPrices } from './use-missing-prices';

function cardsFor(names: string[]) {
  return new Map(names.map((n) => [n, { name: n }]));
}

describe('useMissingCardPrices', () => {
  beforeEach(() => {
    getCardsByNames.mockReset();
    getCardPrice.mockReset().mockReturnValue('4.20');
  });

  it('fetches nothing for an empty list', async () => {
    const { result } = renderHook(() => useMissingCardPrices([]));
    expect(getCardsByNames).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  it('maps prices by lower-cased name', async () => {
    getCardsByNames.mockResolvedValue(cardsFor(['Demonic Consultation']));
    const { result } = renderHook(() => useMissingCardPrices(['Demonic Consultation']));

    await waitFor(() => expect(result.current.size).toBe(1));
    expect(result.current.get('demonic consultation')).toBe(4.2);
  });

  it('dedupes case-insensitively so one card is asked for once', async () => {
    getCardsByNames.mockResolvedValue(cardsFor(['Sol Ring']));
    renderHook(() => useMissingCardPrices(['Sol Ring', 'sol ring', 'SOL RING']));

    await waitFor(() => expect(getCardsByNames).toHaveBeenCalled());
    expect(getCardsByNames.mock.calls[0][0]).toEqual(['Sol Ring']);
  });

  it('caps the request rather than asking for an unbounded list', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `Card ${i}`);
    getCardsByNames.mockResolvedValue(new Map());
    renderHook(() => useMissingCardPrices(many));

    await waitFor(() => expect(getCardsByNames).toHaveBeenCalled());
    expect(getCardsByNames.mock.calls[0][0]).toHaveLength(60);
  });

  it('drops unpriceable cards instead of recording NaN', async () => {
    getCardsByNames.mockResolvedValue(cardsFor(['Priceless Card']));
    getCardPrice.mockReturnValue(null);
    const { result } = renderHook(() => useMissingCardPrices(['Priceless Card']));

    await waitFor(() => expect(getCardsByNames).toHaveBeenCalled());
    expect(result.current.has('priceless card')).toBe(false);
  });

  it('does not show the previous list’s prices while a new list is loading', async () => {
    getCardsByNames.mockResolvedValue(cardsFor(['Sol Ring']));
    const { result, rerender } = renderHook(({ n }) => useMissingCardPrices(n), {
      initialProps: { n: ['Sol Ring'] },
    });
    await waitFor(() => expect(result.current.size).toBe(1));

    // Switch lists — the in-flight result is keyed to the old request, so the
    // hook reports nothing rather than a stale price against a new card.
    let resolve!: (v: Map<string, unknown>) => void;
    getCardsByNames.mockReturnValue(new Promise((r) => (resolve = r)));
    rerender({ n: ['Mana Crypt'] });
    expect(result.current.size).toBe(0);

    resolve(cardsFor(['Mana Crypt']));
    await waitFor(() => expect(result.current.get('mana crypt')).toBe(4.2));
  });

  it('shows no prices rather than surfacing a lookup failure', async () => {
    getCardsByNames.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useMissingCardPrices(['Sol Ring']));

    await waitFor(() => expect(getCardsByNames).toHaveBeenCalled());
    expect(result.current.size).toBe(0);
  });
});

// E1231: a throttled Scryfall held a batch for minutes, and the upgrade plan with it.
describe('useCardPriceLookup with a deadline', () => {
  beforeEach(() => {
    getCardsByNames.mockReset();
    getCardPrice.mockReset().mockReturnValue('4.20');
    getCachedCard.mockReset();
  });
  const names = ['Sol Ring', 'Mana Vault'];

  it('ends with what had arrived, ignores a late answer and asks again', async () => {
    vi.useFakeTimers();
    try {
      let answer: (v: Map<string, object>) => void = () => {};
      getCardsByNames.mockImplementation(() => new Promise((r) => (answer = r)));
      getCachedCard.mockImplementation((n: string) => (n === 'Sol Ring' ? { name: n } : undefined));
      const { result } = renderHook(() => useCardPriceLookup(names, 60, 1000));
      expect(result.current.loaded).toBe(false);
      act(() => void vi.advanceTimersByTime(1000));
      expect(result.current.loaded).toBe(true);
      expect(result.current.incomplete).toBe(true);
      expect([...result.current.prices.keys()]).toEqual(['sol ring']);
      await act(async () => answer(cardsFor(names)));
      expect(result.current.prices.size).toBe(1);

      act(() => result.current.retry());
      expect(result.current.loaded).toBe(false);
      await act(async () => answer(cardsFor(names)));
      expect(result.current.incomplete).toBe(false);
      expect(result.current.prices.size).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a lookup Scryfall gave up on is incomplete', async () => {
    getCardsByNames.mockImplementation((n: string[], opts: { onUnanswered: () => void }) => {
      opts.onUnanswered();
      return Promise.resolve(cardsFor(n.slice(0, 1)));
    });
    const { result } = renderHook(() => useCardPriceLookup(names, 60, 1000));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.incomplete).toBe(true);
  });
});

// E1225: the sheet prints the viewer's sign, so a dollar figure must not stand
// in for a missing euro one.
describe('useCardPriceLookup for a euro viewer', () => {
  it('has no price for a card that only has a dollar one', async () => {
    viewer.currency = 'EUR';
    try {
      getCardsByNames.mockReset();
      getCardsByNames.mockResolvedValue(
        new Map([['Sol Ring', { name: 'Sol Ring', prices: { usd: '1.50' } }]])
      );
      // As the real one: asked for euros, it falls back to dollars.
      getCardPrice
        .mockReset()
        .mockImplementation(
          (c: { prices: { eur?: string; usd?: string } }) => c.prices.eur ?? c.prices.usd ?? null
        );
      const { result } = renderHook(() => useCardPriceLookup(['Sol Ring']));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      expect(result.current.prices.size).toBe(0);
    } finally {
      viewer.currency = 'USD';
    }
  });
});
