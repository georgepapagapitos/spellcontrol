// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { getOwnPrice, printingPrice } from './printing-prices';
import { useCurrencyStore } from './currency';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { publicCardToEnriched } from '@/lib/social/shared-filter';
import { finishUnitPrice } from '@/lib/scanner/scanner-feedback';
import { deckValue } from '@/lib/deck/deck-value';
import type { PublicCard } from '@/lib/social/shared-types';

const card = (prices: Record<string, string>) =>
  ({ id: 'p1', name: 'Sheoldred', set: 'dmu', prices }) as unknown as ScryfallCard;

const both = card({ usd: '80.00', usd_foil: '90.00', eur: '60.00', eur_foil: '70.00' });
const dollarsOnly = card({ usd: '80.00' });

const viewer = (currency: 'USD' | 'EUR') => useCurrencyStore.setState({ currency });
afterEach(() => viewer('USD'));

describe('a price is never borrowed from the other currency (E1225)', () => {
  it('reads the figure of the currency asked for', () => {
    expect(printingPrice(both.prices, 'nonfoil', 'EUR')).toBe(60);
    expect(printingPrice(both.prices, 'etched', 'EUR')).toBe(70);
    expect(printingPrice(both.prices, 'foil', 'USD')).toBe(90);
    expect(printingPrice(dollarsOnly.prices, 'nonfoil', 'EUR')).toBe(0);
    expect(getOwnPrice(dollarsOnly, 'EUR')).toBeNull();
    expect(getOwnPrice(card({ eur: '3.00' }), 'USD')).toBeNull();
    expect(finishUnitPrice(dollarsOnly.prices, 'nonfoil', 'EUR')).toBeNull();
  });

  it('gives a euro viewer a euro figure to show, and keeps dollars for a saved card', () => {
    viewer('EUR');
    expect(scryfallToEnrichedCard(both).purchasePrice).toBe(60);
    expect(scryfallToEnrichedCard(both, { priceIn: 'USD' }).purchasePrice).toBe(80);
    expect(scryfallToEnrichedCard(dollarsOnly).purchasePrice).toBe(0);
    expect(finishUnitPrice(both.prices, 'foil')).toBe(70);
  });

  it('totals a deck in one currency', () => {
    const deck = { commander: dollarsOnly, partnerCommander: null, cards: [] };
    expect(deckValue(deck, 'EUR')).toBe(0);
    expect(deckValue(deck, 'USD')).toBe(80);
  });

  it('marks a shared projection as priced in dollars unless this device built it', () => {
    const shared = { scryfallId: 'p1', name: 'Sheoldred', purchasePrice: 5 } as PublicCard;
    expect(publicCardToEnriched(shared).priceCurrency).toBe('USD');
    expect(publicCardToEnriched({ ...shared, priceCurrency: 'EUR' }).priceCurrency).toBe('EUR');
  });
});
