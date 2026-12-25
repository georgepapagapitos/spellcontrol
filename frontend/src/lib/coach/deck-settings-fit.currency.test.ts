// Guard (E1229): a cap or budget set in euros is compared with euro prices, not
// dollar ones; an owned card costs nothing; a deck over its budget is still
// offered the swaps that lower it. Real cards; the two currencies' figures are
// set per case so that reading the wrong one gives the opposite answer.
import { describe, it, expect } from 'vitest';
import type { GapAnalysisCard, ScryfallCard } from '@/deck-builder/types';
import { COACH_CARDS } from '@/deck-builder/services/deckBuilder/__fixtures__/coach-cards.fixtures';
import { fromCostSwapRow, fromGapCard, fromSubstituteRow } from './deck-change';
import type { CostSwapRow } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import {
  coachDeckSettings,
  cheaperSwapCheck,
  fitsSettings,
  gapFitBeforePricing,
  settingsBreak,
  settingsChecker,
  swapFits,
  type CoachDeckSettings,
  type SettingsFitDeck,
} from './deck-settings-fit';
import { poolThatFits } from './refine-pool-fit';

const card = (name: string, usd: string | null, eur: string | null): ScryfallCard => ({
  ...COACH_CARDS[name],
  prices: { usd: usd ?? undefined, eur: eur ?? undefined },
});

/** The settings of a deck built in `currency` with these money fields. */
const settingsOf = (money: {
  currency?: 'USD' | 'EUR';
  maxCardPrice?: number;
  deckBudget?: number;
  ignoreOwnedBudget?: boolean;
}): CoachDeckSettings =>
  coachDeckSettings({
    generationContext: {
      selectedThemes: [],
      targetBracket: 'all',
      landCount: 37,
      collectionMode: false,
      customization: money,
    },
  })!;

const deckOf = (cards: ScryfallCard[], owned: string[] = []): SettingsFitDeck => ({
  cards,
  isOwned: (n) => owned.includes(n),
  full: true,
});

const gap = (name: string, price: string | null, priceCurrency?: 'EUR'): GapAnalysisCard => ({
  name,
  price,
  priceCurrency,
  inclusion: 40,
  synergy: 0,
  typeLine: COACH_CARDS[name].type_line,
});

const addCard = (c: ScryfallCard) => ({
  id: c.name,
  type: 'add' as const,
  lane: 'similar' as const,
  name: c.name,
  card: c,
});

describe('a euro cap', () => {
  const s = settingsOf({ currency: 'EUR', maxCardPrice: 5 });
  const deck = deckOf([]);

  it("reads the card's euro price", () => {
    expect(settingsBreak(addCard(card('Sol Ring', '9.00', '3.00')), s, deck)).toBeNull();
    expect(settingsBreak(addCard(card('Sol Ring', '3.00', '9.00')), s, deck)).toBe(
      'over-card-price'
    );
  });

  it('treats a card with no euro price as unknown, not as its dollar figure', () => {
    expect(settingsBreak(addCard(card('Sol Ring', '1.00', null)), s, deck)).toBe('unpriced');
  });

  it('treats a row priced in dollars as unknown', () => {
    expect(settingsBreak(fromGapCard(gap('Sol Ring', '1.00'), 'unowned'), s, deck)).toBe(
      'unpriced'
    );
    expect(settingsBreak(fromGapCard(gap('Sol Ring', '4.00', 'EUR'), 'unowned'), s, deck)).toBe(
      null
    );
  });

  it('leaves a dollar cap reading dollars', () => {
    const usd = settingsOf({ maxCardPrice: 5 });
    expect(settingsBreak(addCard(card('Sol Ring', '3.00', '9.00')), usd, deck)).toBeNull();
    expect(settingsBreak(addCard(card('Sol Ring', '9.00', '3.00')), usd, deck)).toBe(
      'over-card-price'
    );
  });
});

describe('a euro budget', () => {
  // €6 deck (€30 in dollars' clothing, to show which is read).
  const cards = [card('Harmonize', '10.00', '2.00'), card('Murder', '20.00', '4.00')];
  const s = settingsOf({ currency: 'EUR', deckBudget: 8 });

  it('sums euro prices', () => {
    expect(settingsBreak(addCard(card('Sol Ring', '50.00', '1.50')), s, deckOf(cards))).toBeNull();
    expect(settingsBreak(addCard(card('Sol Ring', '0.10', '2.50')), s, deckOf(cards))).toBe(
      'over-budget'
    );
  });

  it('swaps by euro difference, and gives no credit for cutting an unpriced card', () => {
    const fit = fitsSettings(settingsChecker(s, deckOf(cards)))!;
    const incoming = fromGapCard(gap('Sol Ring', '5.00', 'EUR'), 'unowned');
    expect(swapFits(fit, incoming, cards[1])).toBe(true); // 6 - 4 + 5 = 7
    expect(swapFits(fit, incoming, cards[0])).toBe(false); // 6 - 2 + 5 = 9
    const unpriced = card('Doom Blade', '40.00', null);
    const fit2 = fitsSettings(settingsChecker(s, deckOf([...cards, unpriced])))!;
    expect(swapFits(fit2, incoming, unpriced)).toBe(false);
  });

  it('reads a budget swap row in euros', () => {
    const row = {
      currentName: 'Murder',
      suggestionName: 'Sol Ring',
      savings: 3,
      confidence: 'drop-in',
      currency: 'EUR',
    } as CostSwapRow;
    const capped = settingsOf({ currency: 'EUR', maxCardPrice: 0.5 });
    const deck = deckOf(cards);
    expect(fromCostSwapRow(row, 'unowned').priceCurrency).toBe('EUR');
    // €4 - €3 = €1, over a €0.50 cap.
    expect(settingsBreak(fromCostSwapRow(row, 'unowned'), capped, deck)).toBe('over-card-price');
  });
});

describe('an owned card with no price', () => {
  const s = settingsOf({ maxCardPrice: 1 });
  const substitute = {
    usedName: 'Sol Ring',
    wantedName: 'Arcane Signet',
    role: 'ramp',
    roleLabel: 'Ramp',
    typeLine: 'Artifact',
    cmc: 1,
  } as never;

  it('costs nothing to add, so a cap keeps it', () => {
    expect(settingsBreak(fromSubstituteRow(substitute), s, deckOf([]))).toBeNull();
  });

  it('stays in the AI refine pool under a cap', () => {
    const pool = poolThatFits(
      { gaps: [], synergy: [], substitutes: [substitute], hiddenGems: [], landUpgrades: [] },
      fitsSettings(settingsChecker(s, deckOf([], ['Sol Ring']))),
      new Set(['Sol Ring'])
    );
    expect(pool.substitutes).toHaveLength(1);
  });
});

describe('a deck over its total budget', () => {
  const cards = [card('Harmonize', '30.00', null), card('Murder', '1.00', null)];
  const s = settingsOf({ deckBudget: 20 });
  const deck = deckOf(cards);
  const check = settingsChecker(s, deck)!;
  const own = () => 'unowned' as const;

  it('keeps the gap rows that could replace a dearer card', () => {
    const fit = gapFitBeforePricing(check, own, cheaperSwapCheck(s, deck))!;
    expect(fit(gap('Sol Ring', '5.00'))).toBe(true);
    // Dearer than anything in the deck: no swap with it lowers the total.
    expect(fit(gap('Beast Within', '31.00'))).toBe(false);
  });

  it('still offers no plain add', () => {
    expect(check(fromGapCard(gap('Sol Ring', '5.00'), 'unowned'))).toBe('over-budget');
  });

  it('changes nothing for a deck within budget', () => {
    expect(cheaperSwapCheck(settingsOf({ deckBudget: 100 }), deck)).toBeUndefined();
  });
});
