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

// Real card text. A listed win with no loop counts when the pieces show it.
describe('certain wins', () => {
  const oracle = card(
    "Thassa's Oracle",
    'Creature — Merfolk Wizard',
    'When this creature enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom of your library in a random order. If X is greater than or equal to the number of cards in your library, you win the game. (Each {U} in the mana costs of permanents you control counts toward your devotion to blue.)'
  );
  const maniac = card(
    'Laboratory Maniac',
    'Creature — Human Wizard',
    'If you would draw a card while your library has no cards in it, you win the game instead.'
  );
  const consult = card(
    'Demonic Consultation',
    'Instant',
    'Choose a card name. Exile the top six cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand and exile all other cards revealed this way.'
  );
  const pact = card(
    'Tainted Pact',
    'Instant',
    'Exile the top card of your library. You may put that card into your hand unless it has the same name as another card exiled this way. Repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first.'
  );
  const hermit = card(
    'Hermit Druid',
    'Creature — Human Druid',
    '{G}, {T}: Reveal cards from the top of your library until you reveal a basic land card. Put that card into your hand and all other cards revealed this way into your graveyard.'
  );
  const doomsday = card(
    'Doomsday',
    'Sorcery',
    'Search your library and graveyard for five cards and exile the rest. Put the chosen cards on top of your library in any order. You lose half your life, rounded up.'
  );
  const shift = card(
    'Paradigm Shift',
    'Sorcery',
    'Exile all cards from your library. Then shuffle your graveyard into your library.'
  );
  const leveler = card(
    'Leveler',
    'Artifact Creature — Juggernaut',
    'When this creature enters, exile all cards from your library.'
  );
  const guildmage = card(
    'Duskmantle Guildmage',
    'Creature — Human Wizard',
    "{1}{U}{B}: Whenever a card is put into an opponent's graveyard from anywhere this turn, that player loses 1 life.\n{2}{U}{B}: Target player mills two cards."
  );
  const mindcrank = card(
    'Mindcrank',
    'Artifact',
    'Whenever an opponent loses life, that player mills that many cards. (Damage causes loss of life.)'
  );
  const approach = card(
    'Approach of the Second Sun',
    'Sorcery',
    "If this spell was cast from your hand and you've cast another spell named Approach of the Second Sun this game, you win the game. Otherwise, put Approach of the Second Sun into its owner's library seventh from the top and you gain 7 life."
  );
  const island = card('Island', 'Basic Land — Island');
  const win = 'Win the game';
  const lineOf = (pieces: CardLike[], results: string[], rest: CardLike[] = []) => {
    const names = pieces.map((c) => c.name);
    return read([...pieces, ...rest], [combo(names, ...results)]).paths.find(
      (p) => p.category === 'infinite-combo'
    )!.summary;
  };

  it.each([
    ['Consultation', [oracle, consult], [win]],
    ['Tainted Pact', [maniac, pact], [win]],
    ['Hermit Druid', [oracle, hermit], [win]],
    ['Leveler', [maniac, leveler], ['Exile your library', win]],
    [
      'the mill loop',
      [guildmage, mindcrank],
      ['Each opponent loses the game', 'Infinite mill', 'Near-infinite lifeloss'],
    ],
  ])('counts %s', (_, pieces, results) => {
    expect(lineOf(pieces, results)).toContain('1 combo here ends the game');
  });

  it.each([
    ['Approach of the Second Sun', [approach, consult], [win], []],
    ['Doomsday, which leaves five cards', [oracle, doomsday], [win], []],
    ['a shift that shuffles the graveyard back', [oracle, shift], [win], []],
    ['Tainted Pact with two Islands', [oracle, pact], [win], [island, island]],
    ['Hermit Druid with a basic land', [oracle, hermit], [win], [island]],
    ['a one-time mill', [guildmage, mindcrank], ['Each opponent loses the game'], []],
    ['one target opponent', [guildmage, mindcrank], ['Target opponent loses', 'Infinite mill'], []],
  ])('does not count %s', (_, pieces, results, rest) => {
    expect(lineOf(pieces, results, rest)).toContain('1 complete combo here');
  });

  it('names how the deck wins from two such lines', () => {
    const { win: found } = read(
      [oracle, consult, pact],
      [combo([oracle.name, consult.name], win), combo([oracle.name, pact.name], win)]
    );
    expect(found.primary?.category).toBe('infinite-combo');
    expect(found.primary?.label).toBe('Combo');
  });
});
