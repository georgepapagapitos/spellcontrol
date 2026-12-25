// Guard (E1229): the budget lane's swaps for a euro deck are priced and ranked
// in euros. Dollar figures are set the other way round, so reading them shows.
import { describe, it, expect } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import type { RecommendedCard } from './deckAnalyzer';
import { COACH_CARDS } from './__fixtures__/coach-cards.fixtures';
import { buildCostPlan } from './costAnalyzer';

const card = (name: string, usd: string, eur?: string): ScryfallCard => ({
  ...COACH_CARDS[name],
  prices: { usd, eur },
});
const rec = (name: string, price: string) =>
  ({ name, price, inclusion: 30, cmc: 3, primaryType: 'Instant' }) as RecommendedCard;

describe('buildCostPlan in euros', () => {
  const deck = [card('Beast Within', '1.00', '20.00'), card('Doom Blade', '50.00')];
  const plan = buildCostPlan(deck, 'Krenko, Mob Boss', undefined, [rec('Murder', '2.00')], {
    currency: 'EUR',
  });

  it('reads euro prices and says so on each row', () => {
    expect(plan.spellRows).toMatchObject([
      { currentName: 'Beast Within', currentPrice: 20, savings: 18, currency: 'EUR' },
    ]);
    // Doom Blade has no euro price: left alone, and not counted as $50.
    expect(plan.currentTotal).toBe(20);
  });

  it('leaves a dollar plan reading dollars', () => {
    const usd = buildCostPlan(deck, 'Krenko, Mob Boss', undefined, [rec('Murder', '2.00')]);
    expect(usd.spellRows.map((r) => [r.currentName, r.currentPrice, r.currency])).toEqual([
      ['Doom Blade', 50, undefined],
    ]);
  });
});
