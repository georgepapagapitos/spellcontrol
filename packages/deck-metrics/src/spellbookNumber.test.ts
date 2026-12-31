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
const REAL: Record<string, [number, string[]]> = {
  '2144-3729': [1, ['Myrkul, Lord of Bones', 'Ondu Spiritdancer']],
  '2167-5531-5702': [1, ['Lumra, Bellow of the Woods', 'Springheart Nantuko', 'Squandered Resources']],
  '1999-3363': [3, ['The One Ring', 'Master Transmuter']],
  '1084-4279-7192': [
    3,
    ['Yawgmoth, Thran Physician', 'Grave Venerations', 'Flourishing Defenses'],
  ],
  '3373-4624': [4, ['Astarion, the Decadent', 'Revival // Revenge']],
  '4011-4377-4935': [4, ['Walk the Aeons', 'Azusa, Lost but Seeking', 'Conduit of Worlds']],
  '5342-7450': [5, ['Pox Plague', 'Bloodletter of Aclazotz']],
};

function combo(comboId: string, over: Partial<DetectedCombo> = {}): DetectedCombo {
  const [spellbookBracket, cards] = REAL[comboId];
  return {
    comboId,
    cards,
    results: [],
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
    ['2144-3729', 2],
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

  it('a two-card combo left to the table raises nothing, and is still listed', () => {
    const est = estimate([combo('2144-3729')]);
    expect(est.hardFloors).toEqual([]);
    expect(est.breakdown.loopCombos).toEqual([REAL['2144-3729'][1]]);
    expect(est.breakdown.twoCardComboCount).toBe(0);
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

  it('names each number and only its own cards', () => {
    const est = estimate([combo('1999-3363'), combo('3373-4624'), combo('2144-3729')]);
    expect(est.hardFloors.map((f) => [f.bracket, f.reason, f.comboCards])).toEqual([
      [4, 'A combo that rules out Brackets 1 to 3', REAL['3373-4624'][1]],
      [3, 'A combo that rules out Brackets 1 and 2', REAL['1999-3363'][1]],
    ]);
  });

  it('floorsAtFourAlone and countsTowardComboFloor read the number', () => {
    expect(countsTowardComboFloor(combo('2144-3729'))).toBe(false);
    expect(countsTowardComboFloor(combo('1999-3363'))).toBe(true);
    expect(floorsAtFourAlone(combo('1999-3363'))).toBe(false);
    expect(floorsAtFourAlone(combo('4011-4377-4935'))).toBe(true);
  });

  it('a template combo the deck cannot be shown to meet still floors nothing', () => {
    const est = estimate([combo('3373-4624', { comboId: '3373-4624--9' })]);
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
