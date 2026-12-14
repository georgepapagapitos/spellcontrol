// E1147: a pricey nonbasic land kept a budget build over budget, because the
// budget pass could only cut a land that fixes two colors, and only to a basic.
// Full generateDeck on the settings-matrix universe (mono-green, its utility
// lands priced by rarity): at $25 the land pass seats a $3.50 and a $1.50 land,
// the spells can go no cheaper, and on main the deck ended at $31.95 with "No
// cheaper alternative for the remaining cards."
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
  it('a $25 build sheds its pricey lands for basics and comes in under budget', async () => {
    const deck = await build(25);
    expect(totalOf(deck)).toBeLessThanOrEqual(25);
    const landSwaps = (deck.budgetRepairs ?? []).filter((r) => r.added === 'Forest');
    expect(landSwaps.map((r) => r.cut)).toContain('Utility Land 6');
    expect(landSwaps.find((r) => r.cut === 'Utility Land 6')?.reason).toBe(
      'Saves $3.45: a basic in place of a pricier land, to fit your budget.'
    );
    expect(deck.categories.lands.map((c) => c.name)).not.toContain('Utility Land 6');
    expect(deck.budgetNote).toBe(
      'Deck totals $24.50. 5 substitutions kept it under your $25 budget.'
    );
  }, 60000);
});
