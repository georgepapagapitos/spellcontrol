/**
 * A floor that states a rule states Wizards' rule, at the bracket they publish
 * it (E1239). The limits are read from the announcement's own lines
 * (calibration/fixtures/official-brackets.json). A floor the text has no rule
 * for says it is SpellControl's reading.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  estimateBracket,
  HARDCODED_GAME_CHANGERS,
  PERMANENT_FAST_MANA_GAME_CHANGERS,
  type BracketEstimation,
  type DetectedCombo,
  type TagLookup,
} from './index';

const official = JSON.parse(
  fs.readFileSync(
    new URL('../calibration/fixtures/official-brackets.json', import.meta.url),
    'utf8'
  )
) as { brackets: Record<string, string[]> };

const WORDS: Record<string, number> = { three: 3, six: 6 };

function limits(bracket: number) {
  const lines = official.brackets[String(bracket)].join('. ');
  const upTo = (re: RegExp) => WORDS[re.exec(lines)?.[1] ?? ''];
  return {
    gameChangers: /No Game Changers/.test(lines)
      ? 0
      : (upTo(/Up to (\w+) Game Changers/) ?? Infinity),
    fastMana: /No (fast-mana )?Game Changers/.test(lines)
      ? 0
      : (upTo(/up to (\w+) of them can be fast mana/) ?? Infinity),
    massLandDenial: /No mass land denial/.test(lines) ? 0 : Infinity,
    twoCardCombos: /No two-card combos/.test(lines) ? 0 : Infinity,
    extraTurnCards: /No intent to take multiple extra turns/.test(lines) ? 1 : Infinity,
  };
}
type Limit = keyof ReturnType<typeof limits>;

/** The lowest bracket the text allows this many of, never under the baseline 2. */
const lowestAllowing = (rule: Limit, n: number) => [2, 3, 4, 5].find((b) => n <= limits(b)[rule])!;

const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);
const tags: TagLookup = {
  hasTag: (name, tag) => tag === 'tutor' && name.startsWith('Tutor'),
  getCardRole: (name) => (name.startsWith('Tutor') ? 'cardDraw' : null),
  isMassLandDenial: (name) => name.startsWith('Denial'),
  isExtraTurn: (name) => name.startsWith('Turn'),
};
const combo = (id: string, cards: string[]): DetectedCombo => ({
  comboId: id,
  cards,
  results: ['Infinite damage'],
  isComplete: true,
  missingCards: [],
  deckCount: 1,
  bracket: 4,
  bracketTag: 'R',
  cardCount: cards.length,
});
const estimate = (
  cards: string[],
  combos: DetectedCombo[] = [],
  commanders: string[] = []
): BracketEstimation =>
  estimateBracket(
    cards,
    combos,
    3,
    undefined,
    undefined,
    new Set(HARDCODED_GAME_CHANGERS),
    tags,
    commanders
  );
const floorOfCards = (cards: string[], combos: DetectedCombo[] = []) =>
  Math.max(2, ...estimate(cards, combos).hardFloors.map((f) => f.bracket));

const fast = [...PERMANENT_FAST_MANA_GAME_CHANGERS];
const slowGameChangers = [...HARDCODED_GAME_CHANGERS].filter(
  (n) => !PERMANENT_FAST_MANA_GAME_CHANGERS.has(n) && !n.includes('//')
);

describe('hard floors follow the official text', () => {
  it.each([1, 2, 3, 4, 6, 7])('%i Game Changers', (n) => {
    expect(floorOfCards(slowGameChangers.slice(0, n))).toBe(lowestAllowing('gameChangers', n));
  });

  it.each([1, 3, 4])('%i fast mana Game Changers', (n) => {
    expect(floorOfCards(fast.slice(0, n))).toBe(lowestAllowing('fastMana', n));
  });

  it('mass land denial', () => {
    expect(floorOfCards(['Denial 0'])).toBe(lowestAllowing('massLandDenial', 1));
  });

  it('a two-card combo', () => {
    expect(floorOfCards(['A', 'B'], [combo('1-2', ['A', 'B'])])).toBe(
      lowestAllowing('twoCardCombos', 1)
    );
  });

  it.each([1, 2])('%i extra-turn cards', (n) => {
    // The text bars intent; Wizards' own rule of thumb is one card.
    const want = lowestAllowing('extraTurnCards', n);
    expect(floorOfCards(names('Turn', n))).toBe(want);
  });

  it('states bracket ranges the text agrees with', () => {
    const all = estimate(
      ['Denial 0', 'Turn 0', 'Turn 1', 'A', 'B'],
      [combo('1-2', ['A', 'B'])]
    ).hardFloors;
    const rules: Array<[RegExp, Limit, number]> = [
      [/^Mass land denial/, 'massLandDenial', 4],
      [/two-card combo/, 'twoCardCombos', 3],
      [/extra turn/, 'extraTurnCards', 3],
    ];
    expect(all).toHaveLength(rules.length);
    for (const [reason, rule, last] of rules) {
      const floor = all.find((f) => reason.test(f.reason))!;
      expect(floor.detail).toContain(`Brackets 1 to ${last}`);
      expect(floor.detail).not.toContain('SpellControl');
      for (let b = 1; b <= 5; b++) expect(limits(b)[rule] !== Infinity, `B${b}`).toBe(b <= last);
    }
  });
});

describe('floors the text has no rule for say they are SpellControl’s', () => {
  const OURS =
    /^Wizards' rules (name only two-card combos|don't mention stax)\. Bracket [34] here is SpellControl's own reading/;
  const stax = [
    'Sphere of Resistance',
    'Thorn of Amethyst',
    'Rule of Law',
    'Null Rod',
    'Cursed Totem',
  ];
  const lines = (n: number, shared: string[] = []) =>
    Array.from({ length: n }, (_, i) =>
      combo(`${i}`, [...shared, `a${i}`, `b${i}`, `c${i}`].slice(0, 3))
    );

  it.each([3, 5])('%i stax pieces', (n) => {
    const floors = estimate(stax.slice(0, n)).hardFloors;
    expect(floors).toHaveLength(1);
    expect(floors[0].detail).toMatch(OURS);
  });

  it.each([
    ['two three-card lines', lines(2), []],
    ['many three-card lines', lines(8), []],
    ['a commander plus two cards', lines(1, ['Commander']), ['Commander']],
  ])('%s', (_label, combos, commanders) => {
    const cards = combos.flatMap((c) => c.cards);
    const floors = estimate(cards, combos, commanders).hardFloors;
    expect(floors).toHaveLength(1);
    expect(floors[0].detail).toMatch(OURS);
  });

  it('tutors set no floor', () => {
    expect(estimate(names('Tutor', 8)).hardFloors).toEqual([]);
  });
});
