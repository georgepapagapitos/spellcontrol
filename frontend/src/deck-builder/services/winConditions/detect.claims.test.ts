/**
 * The deck page's win paths claim no more than the data holds: every piece of a
 * combo, a result only when the loop's own results end the game, a sacrifice
 * outlet only for another permanent, a plan only when its commander is in it.
 */
import { describe, expect, it } from 'vitest';
import fixture from '@/test-fixtures/color-makers.json';
import { analyzeDeckSynergy } from '../synergy/deckSynergy';
import type { CardLike } from '../synergy/text';
import { detectWinConditions, type DetectedComboForWinCon } from './detect';

const card = (name: string, type_line: string, oracle_text = ''): CardLike => ({
  name,
  type_line,
  oracle_text,
});
const commander = card('Boss', 'Legendary Creature — Human', 'Vigilance');

function read(cards: CardLike[], combos: DetectedComboForWinCon[] = [], boss = commander) {
  const win = detectWinConditions({
    cards,
    commander: boss,
    combosInDeck: combos,
    deckSynergy: analyzeDeckSynergy(cards),
    format: 'commander',
    forPage: true,
  });
  return { win, paths: [...(win.primary ? [win.primary] : []), ...win.secondary] };
}
const combo = (cards: string[], ...results: string[]) => ({ cards, results });
const summary = (combos: DetectedComboForWinCon[]) => read([], combos).paths[0].summary;

describe('the combo line', () => {
  it('names every piece and counts only loops that end the game', () => {
    expect(
      summary([
        combo(['A', 'B', 'C'], 'Infinite lifeloss', 'Infinite death triggers'),
        combo(['D', 'E', 'F', 'G'], 'Infinite damage'),
        combo(['H', 'I'], 'Infinite creature tokens'),
      ])
    ).toBe('2 combos here end the game, for example A + B + C.');
  });

  it('gets one right', () => {
    expect(summary([combo(['A', 'B'], 'Infinite damage')])).toBe(
      '1 combo here ends the game: A + B.'
    );
  });

  // Results that end one player, most creatures, or only run once.
  it.each([
    'Each opponent with an even life total loses the game',
    'Infinite damage to most creatures',
    'Target opponent loses the game',
    'Near-infinite lifeloss',
  ])('does not say "%s" ends the game', (result) => {
    expect(summary([combo(['A', 'B'], 'Infinite ETB', result)])).toBe(
      '1 complete combo here: A + B.'
    );
  });

  it('nor a near-infinite line that also lists a win', () => {
    expect(
      summary([
        combo(
          ['Sheoldred', 'Peer'],
          'Infinite draw triggers',
          'Near-infinite lifeloss',
          'Each opponent loses the game'
        ),
      ])
    ).toBe('1 complete combo here: Sheoldred + Peer.');
  });

  it.each([
    'Infinite creature tokens',
    'Infinitely large creature',
    'Infinite combat damage',
    'Near-infinite damage',
    'Infinite damage to creatures',
    'Win the game',
  ])('claims no result for "%s" alone', (result) => {
    expect(summary([combo(['A', 'B', 'C'], result)])).toBe('1 complete combo here: A + B + C.');
  });
});

const many = (n: number, name: string, text: string) =>
  Array.from({ length: n }, (_, i) => card(`${name} ${i}`, 'Creature — Human', text));
const aristocrats = (outlet: string) => [
  ...many(8, 'Outlet', outlet),
  ...many(8, 'Payoff', 'Whenever another creature dies, you gain 1 life.'),
];
const payer = card(
  'Paid',
  'Legendary Creature — Human',
  'Whenever a creature you control dies, draw a card.'
);

describe('sacrifice outlets', () => {
  it('are cards that sacrifice something else', () => {
    const real = read(aristocrats('Sacrifice a creature: Scry 1.'), [], payer);
    expect(real.paths.map((p) => p.label)).toContain('Aristocrats');
    const selfOnly = read(aristocrats('{T}, Sacrifice this creature: Draw a card.'), [], payer);
    expect(selfOnly.paths.map((p) => p.label)).not.toContain('Aristocrats');
  });
});

describe('a plan needs its commander', () => {
  it('says nothing of the same cards behind a commander outside the plan', () => {
    const { paths } = read(aristocrats('Sacrifice a creature: Scry 1.'));
    expect(paths.map((p) => p.label)).not.toContain('Aristocrats');
  });

  it('does not count Food copies as creature tokens', () => {
    const shelob = (fixture as unknown as Record<string, CardLike>)['Shelob, Child of Ungoliant'];
    const makers = [
      ...many(13, 'Maker', 'When this creature enters, create a 1/1 green Spider creature token.'),
      card('Anthem', 'Enchantment', 'Creatures you control get +1/+1.'),
    ];
    const { paths } = read(makers, [], shelob);
    expect(paths.map((p) => p.label)).not.toContain('Go-wide tokens');
  });
});

describe('"N equipment"', () => {
  it('counts Equipment, not cards that mention equipping', () => {
    const gear = many(13, 'Blade', 'Equip {2}').map((c) => ({
      ...c,
      type_line: 'Artifact — Equipment',
    }));
    const talk = card(
      'Puresteel Paladin',
      'Creature — Human',
      'Equipment you control have equip {0}.'
    );
    const { paths } = read([...gear, talk]);
    expect(paths.find((p) => p.category === 'voltron')?.summary).toContain('13 equipment');
  });
});

describe('a Food commander', () => {
  const ragost = card(
    'Ragost',
    'Legendary Creature — Lobster',
    'Artifacts you control are Foods. {1}, {T}, Sacrifice a Food: Ragost deals 3 damage to each opponent.'
  );
  const deck = [
    ...many(8, 'Outlet', 'Sacrifice a creature: Scry 1.'),
    ...many(8, 'Payoff', 'Whenever you sacrifice a permanent, you gain 1 life.'),
  ];

  it('is not aristocrats', () => {
    const { paths } = read(deck, [], ragost);
    expect(paths.map((p) => p.category)).not.toContain('aristocrats');
  });
});
