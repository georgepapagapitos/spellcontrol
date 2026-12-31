import { describe, it, expect, vi } from 'vitest';
import type { DetectedCombo, TargetBracket } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';

vi.mock('@/deck-builder/services/tagger/client', () => ({
  hasTag: () => false,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
  getCardRole: () => null,
}));

import { computeDownshiftPlan } from './bracketFit';
import { estimateBracket } from './bracketEstimator';
import { comboFitsBracket, comboKeepsBracket } from './deckGeneration/comboBracketRule';
import { fromComboCompletion } from '@/lib/coach/deck-change';
import { raisedBecause } from '@/lib/deck-analysis/power-words';

// The app's side of Spellbook 8.1's `bracket` (E1266), with real variants from
// its feed: the number says which brackets a combo is out of, and nothing else
// SpellControl used to read (two cards, the commander, several lines) does.
function combo(cards: string[], spellbookBracket: number, result = 'Lock'): DetectedCombo {
  return {
    comboId: cards.join('|'),
    cards,
    results: [result],
    isComplete: true,
    missingCards: [],
    deckCount: 100,
    bracket: null,
    bracketTag: null,
    spellbookBracket,
    cardCount: cards.length,
  };
}
const TABLE = combo(['Skirk Prospector', 'Goblin Warchief', 'Krenko, Mob Boss'], 1);
const TWO = combo(['Heliod, Sun-Crowned', 'Walking Ballista'], 1, 'Infinite damage');
const LOCK = combo(['The One Ring', 'Master Transmuter'], 3);
const SURE = combo(
  ['Astarion, the Decadent', 'Revival // Revenge'],
  4,
  'Target opponent loses the game'
);
const MLD = combo(['Pox Plague', 'Bloodletter of Aclazotz'], 5);
const deck = { deckNames: ['Forest'], gameChangerNames: new Set<string>(), commanderNames: [] };

describe('generation: a combo joins up to its number', () => {
  it.each([
    [TABLE, 1, true],
    [TABLE, 2, true],
    [TABLE, 3, true],
    [TWO, 2, false],
    [TWO, 3, false],
    [TWO, 4, true],
    [LOCK, 2, false],
    [LOCK, 3, true],
    [SURE, 3, false],
    [SURE, 4, true],
    [MLD, 4, false],
    [MLD, 5, true],
  ] as const)('%#: target %s', (c, target, fits) => {
    expect(comboFitsBracket(c, target as TargetBracket, [])).toBe(fits);
    expect(comboKeepsBracket(target as TargetBracket, deck, [], [c])).toBe(fits);
  });
});

describe('Bracket Fit cuts only combos whose number is over the target', () => {
  const plan = (combos: DetectedCombo[], target: 2 | 3 | 4) => {
    const allCardNames = [...combos.flatMap((c) => c.cards), 'Forest'];
    return computeDownshiftPlan(
      {
        estimation: estimateBracket(allCardNames, combos, 3, undefined, undefined, new Set()),
        allCardNames,
        detectedCombos: combos,
        oneAwayCombos: [],
        gameChangerNames: new Set(),
        gapAnalysis: [],
        targetPool: null,
        cardInclusionMap: {},
        roleTargets: {},
        averageCmc: 3,
      } as never,
      target
    );
  };

  it('cuts a two-card combo Spellbook leaves to the table, at target 3', () => {
    expect(plan([TWO], 3).moves[0].reason).toBe('Brackets 1 to 3 allow no two-card combos.');
  });

  it('keeps a Bracket 3 lock at target 3 and cuts the sure two-card combo', () => {
    const moves = plan([LOCK, SURE], 3).moves;
    expect(moves).toHaveLength(1);
    expect(SURE.cards).toContain(moves[0].name);
    expect(moves[0].reason).toBe('Brackets 1 to 3 allow no two-card combos.');
  });

  it('cuts a Bracket 5 combo at target 4', () => {
    expect(plan([MLD], 4).moves.map((m) => m.signal)).toEqual(['combo']);
  });
});

describe('Coach and the Power tab', () => {
  const match = (spellbookBracket: number, produces: string[] = []) =>
    ({
      combo: {
        id: 'c',
        produces,
        popularity: 1,
        spellbookBracket,
        cards: LOCK.cards.map((cardName, i) => ({ oracleId: `o${i}`, cardName, quantity: 1 })),
      },
      presentOracleIds: ['o0'],
      missingOracleIds: ['o1'],
    }) as unknown as ComboMatch;

  it('warns about a two-card completion only when it sets a floor', () => {
    const warned = (n: number, produces?: string[]) =>
      fromComboCompletion(match(n, produces), LOCK.cards[1]).whyFactors?.some((f) =>
        f.text.includes('Mind your bracket')
      );
    expect(warned(1)).toBe(false);
    expect(warned(1, ['Infinite mana'])).toBe(true);
    expect(warned(3)).toBe(true);
  });

  it('says the rule that decides is a Spellbook reading', () => {
    const est = estimateBracket(LOCK.cards, [LOCK], 3, undefined, undefined, new Set());
    expect(raisedBecause(est)).toBe(
      'Commander Spellbook rules a combo here out of Brackets 1 and 2.'
    );
  });
});
