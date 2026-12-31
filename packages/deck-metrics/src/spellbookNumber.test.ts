import { describe, expect, it } from 'vitest';
import {
  createTagLookup,
  estimateBracket,
  countsTowardComboFloor,
  floorsAtFourAlone,
  type DetectedCombo,
} from './index';

// Real variants from Commander Spellbook's feed (8.1.0, 2026-12-31): their ids,
// pieces and `bracket`, the lowest bracket that allows the combo or leaves it to
// a judgment call. That number is the whole floor; SpellControl's own card-count
// readings only apply to data that has no number.
const REAL: Record<string, [number, string[], string]> = {
  '2144-3729': [1, ['Myrkul, Lord of Bones', 'Ondu Spiritdancer'], 'Infinite creature tokens'],
  '2167-5531-5702': [
    1,
    ['Lumra, Bellow of the Woods', 'Springheart Nantuko', 'Squandered Resources'],
    'Infinite creature ETB',
  ],
  '1999-3363': [3, ['The One Ring', 'Master Transmuter'], 'Lock'],
  '1084-4279-7192': [
    3,
    ['Yawgmoth, Thran Physician', 'Grave Venerations', 'Flourishing Defenses'],
    'Destroy all creatures opponents control',
  ],
  '3373-4624': [
    4,
    ['Astarion, the Decadent', 'Revival // Revenge'],
    'Target opponent loses the game',
  ],
  '4011-4377-4935': [
    4,
    ['Walk the Aeons', 'Azusa, Lost but Seeking', 'Conduit of Worlds'],
    'Infinite turns',
  ],
  '5342-7450': [5, ['Pox Plague', 'Bloodletter of Aclazotz'], 'Near-infinite lifeloss'],
};

function combo(comboId: string, over: Partial<DetectedCombo> = {}): DetectedCombo {
  const [spellbookBracket, cards, result] = REAL[comboId];
  return {
    comboId,
    cards,
    results: [result],
    isComplete: true,
    missingCards: [],
    deckCount: 0,
    bracket: null,
    bracketTag: null,
    spellbookBracket,
    cardCount: cards.length,
    ...over,
  };
}

const estimate = (combos: DetectedCombo[], commanders: string[] = []) =>
  estimateBracket(
    combos.flatMap((c) => c.cards),
    combos,
    3,
    undefined,
    undefined,
    new Set(),
    createTagLookup({}),
    commanders
  );

describe("combos with Spellbook's number", () => {
  it.each([
    ['2144-3729', 4],
    ['2167-5531-5702', 2],
    ['1999-3363', 3],
    ['1084-4279-7192', 3],
    ['3373-4624', 4],
    ['4011-4377-4935', 4],
    ['5342-7450', 5],
  ])('%s floors the deck at %i', (id, bracket) => {
    const est = estimate([combo(id)]);
    expect(est.bracket).toBe(bracket);
    expect(est.hardFloors.map((f) => f.bracket)).toEqual(bracket > 2 ? [bracket] : []);
  });

  it('two cards that win or loop are Bracket 4, whatever Spellbook leaves to the table', () => {
    const est = estimate([combo('2144-3729')]);
    expect(est.hardFloors.map((f) => [f.bracket, f.reason])).toEqual([
      [4, 'A two-card combo: not for Brackets 1 to 3'],
    ]);
    expect(est.breakdown.twoCardComboCount).toBe(1);
  });

  // The tag the ingest carries over from before 8.1.
  it.each(['E', 'C'])(
    'a two-card pair once tagged %s and numbered 1 or 2 sets no floor',
    (bracketTag) => {
      const low = (spellbookBracket: number) =>
        estimate([combo('2144-3729', { bracketTag, spellbookBracket })]).hardFloors;
      expect(low(1)).toEqual([]);
      expect(low(2)).toEqual([]);
      expect(low(3).map((f) => f.bracket)).toEqual([4]);
      expect(low(4).map((f) => f.bracket)).toEqual([4]);
    }
  );

  it('a two-card pair with any other old tag still floors at 4', () => {
    expect(estimate([combo('2144-3729', { bracketTag: 'S' })]).bracket).toBe(4);
  });

  it.each([
    ['neither wins nor loops', { results: ["You can't lose the game", 'Draw three cards'] }],
    ['needs an unnamed card, met', { comboId: '2144-3729--9', templatesSatisfied: true }],
    ['is three cards', { cards: ['A', 'B', 'C'], cardCount: 3 }],
  ])('raises nothing when the line %s', (_label, over) => {
    const est = estimate([combo('2144-3729', over)]);
    expect(est.hardFloors).toEqual([]);
    expect(est.breakdown.loopCombos).toHaveLength(1);
  });

  it('two separate three-card lines raise nothing (no card-count reading)', () => {
    const other = combo('2167-5531-5702', { comboId: 'x', cards: ['A', 'B', 'C'] });
    expect(estimate([combo('2167-5531-5702'), other]).hardFloors).toEqual([]);
  });

  it('a commander in the line adds nothing to the number', () => {
    const id = '2167-5531-5702';
    const commander = ['Lumra, Bellow of the Woods'];
    expect(estimate([combo(id)], commander).hardFloors).toEqual([]);
    expect(floorsAtFourAlone(combo(id), commander)).toBe(false);
  });

  it('names each rule and only its own cards', () => {
    const est = estimate([combo('1999-3363'), combo('4011-4377-4935'), combo('2167-5531-5702')]);
    expect(est.hardFloors.map((f) => [f.bracket, f.reason, f.comboCards])).toEqual([
      [4, 'A combo that rules out Brackets 1 to 3', REAL['4011-4377-4935'][1]],
      [3, 'A combo that rules out Brackets 1 and 2', REAL['1999-3363'][1]],
    ]);
  });

  it('floorsAtFourAlone and countsTowardComboFloor read the number', () => {
    expect(countsTowardComboFloor(combo('2167-5531-5702'))).toBe(false);
    expect(countsTowardComboFloor(combo('1999-3363'))).toBe(true);
    expect(floorsAtFourAlone(combo('1084-4279-7192'))).toBe(false);
    expect(floorsAtFourAlone(combo('4011-4377-4935'))).toBe(true);
  });

  it('a template combo the deck cannot be shown to meet still floors nothing', () => {
    const est = estimate([combo('3373-4624', { comboId: '3373-4624--9', spellbookBracket: 4 })]);
    expect(est.hardFloors).toEqual([]);
  });
});

describe('a combo with no number reads as before', () => {
  const old = (id: string, over: Partial<DetectedCombo> = {}) =>
    combo(id, { spellbookBracket: null, ...over });

  it('a two-card combo floors at 4, unless tagged Exhibition or Core', () => {
    expect(estimate([old('2144-3729')]).bracket).toBe(4);
    expect(estimate([old('2144-3729', { bracketTag: 'C' })]).bracket).toBe(2);
  });

  it('a commander plus two cards floors at 4', () => {
    const est = estimate([old('2167-5531-5702')], ['Lumra, Bellow of the Woods']);
    expect(est.bracket).toBe(4);
  });
});
