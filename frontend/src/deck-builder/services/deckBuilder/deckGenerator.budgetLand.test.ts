// E1147: a pricey nonbasic land kept a budget build over budget, because the
// budget pass could only cut a land that fixes two colors, and only to a basic.
// Full generateDeck on the settings-matrix universe: mono-green, its nonbasics
// vanilla green lands played in 41-70% of decks (staples), priced by rarity. A
// staple land goes only when it costs more than the budget's per-card share.
// On main the $10 build ended at $14.15 and the $25 build at $31.95, both with
// "No cheaper alternative for the remaining cards."
import './__fixtures__/settings-mocks';
import { describe, expect, it, beforeEach } from 'vitest';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { baseContext, customization } from './__fixtures__/settings-universe';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';

beforeEach(() => clearGenerationCache());

const build = (deckBudget: number) =>
  generateDeck({ ...baseContext(), customization: customization({ deckBudget }) });

const totalOf = (deck: Awaited<ReturnType<typeof build>>) =>
  Object.values(deck.categories)
    .flat()
    .reduce((n, c) => n + (parseFloat(getCardPrice(c, 'USD') ?? '') || 0), 0);

describe('the budget pass cuts a pricey land (E1147)', () => {
  it('a $10 build sheds the staple lands above its per-card share and comes in under budget', async () => {
    const deck = await build(10);
    expect(totalOf(deck)).toBeLessThanOrEqual(10);
    expect(
      (deck.budgetRepairs ?? []).filter((r) => r.cut.startsWith('Utility Land')).map((r) => r.cut)
    ).toEqual(['Utility Land 6', 'Utility Land 2']);
    expect(deck.budgetNote).toBe(
      'Deck totals $9.90. 2 substitutions kept it under your $10 budget.'
    );
  }, 60000);

  it('a $25 build keeps the staple lands at or under its per-card share, and says so', async () => {
    const deck = await build(25);
    expect(totalOf(deck)).toBeCloseTo(28.5, 2);
    expect(deck.budgetNote).toBe(
      "Deck totals $28.50, $3.50 over your $25 budget after 1 substitution. Every cheaper card left saves under $0.10 or breaks one of the deck's build rules. Utility Land 2 stays: a land in at least 40% of this commander's decks is cut only when it costs over $2.30."
    );
  }, 60000);
});
