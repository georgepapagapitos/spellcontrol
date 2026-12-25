import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { classifyManaCard } from './classify';
import { evaluateManabase } from './index';
import { chosenFor, uncoveredPips, type OpenChoice } from './open-choice';
import { parseManaCost } from './cost';
import { createBoardChoices } from './board-choices';
import type { LandPerm } from './engine-helpers';

/**
 * Lands that leave a color open, and the mana that depends on the rest of the
 * board, held to answers that can be worked out by hand (`exact.test.ts` has
 * the others).
 */

const printed = (name: string, typeLine: string, extra: Partial<ScryfallCard> = {}) =>
  ({
    name,
    type_line: typeLine,
    cmc: 0,
    color_identity: [],
    keywords: [],
    ...extra,
  }) as ScryfallCard;

const spell = (name: string, cost: string, cmc: number, extra: Partial<ScryfallCard> = {}) =>
  printed(name, 'Creature — Devil', { mana_cost: cost, cmc, ...extra });
const land = (name: string, oracle_text: string, produced_mana: string[], type = 'Land') =>
  printed(name, type, { oracle_text, produced_mana });
const basic = (name: string, color: string) =>
  land(name, `({T}: Add {${color}}.)`, [color], `Basic Land — ${name}`);

const WASTES = land('Wastes', '{T}: Add {C}.', ['C'], 'Basic Land');
const BLANK = spell('Blank', '{15}', 15);
const COMMANDER = printed('Chief', 'Legendary Creature — Elf', {
  mana_cost: '{15}',
  cmc: 15,
  color_identity: ['W', 'U', 'B', 'R', 'G'],
});

const copies = (card: ScryfallCard, n: number): ScryfallCard[] =>
  Array.from({ length: n }, () => card);

const choose = (n: number, k: number): number => {
  let out = 1;
  for (let i = 0; i < k; i++) out = (out * (n - i)) / (i + 1);
  return out;
};
/** P(none of `k` cards among `seen` of a 99-card library). */
const none = (k: number, seen: number) => choose(99 - k, seen) / choose(99, seen);
/** P(at least two of `k` cards among `seen`). */
const two = (k: number, seen: number) =>
  1 - none(k, seen) - (k * choose(99 - k, seen - 1)) / choose(99, seen);

const GAMES = 60_000;
const near = (got: number | null | undefined, exact: number) =>
  expect(Math.abs((got ?? -1) - exact)).toBeLessThan(0.006);

/** The first seven is kept, so the cards seen on turn t are 7 + t of the 99. */
const play = (cards: ScryfallCard[], commander = COMMANDER) => {
  const library = [...cards, ...copies(BLANK, 99 - cards.length)];
  const result = evaluateManabase(
    { commanders: [commander], library },
    { games: GAMES, seed: 7, mulliganDepth: 0, maxTurn: 4, deckPage: true },
    { deckPage: true }
  );
  return (name: string) => result.cards.find((r) => r.name === name)?.onCurve;
};

/** Black spells the games want: a land choosing for the deck alone takes black. */
const BLACK = copies(spell('Black Three', '{B}{B}{B}', 3), 20);

describe('a land that chooses its color', () => {
  const ISLE = land(
    'Thriving Isle',
    'This land enters tapped. As it enters, choose a color other than blue.\n{T}: Add {U} or one mana of the chosen color.',
    ['B', 'G', 'R', 'U', 'W']
  );

  it('chooses for the card held, not for the deck', () => {
    const rate = play([
      ...copies(ISLE, 24),
      ...copies(WASTES, 24),
      spell('White Two', '{1}{W}', 2),
      ...BLACK,
    ]);
    // An Isle among the first eight cards (it enters tapped) and a Wastes among nine.
    const both = none(48, 8) * ((91 - 24) / 91);
    near(rate('White Two'), 1 - none(24, 8) - none(24, 9) + both);
  });

  it('fetches for the card held, and leaves an untapped fetch for later', () => {
    const FETCH = land(
      'Mire Fetch',
      '{T}, Pay 1 life, Sacrifice this land: Search your library for a Swamp or Mountain card, put it onto the battlefield, then shuffle.',
      []
    );
    const rate = play([
      ...copies(FETCH, 24),
      ...copies(basic('Swamp', 'B'), 20),
      basic('Mountain', 'R'),
      spell('Red Two', '{1}{R}', 2),
      ...BLACK,
    ]);
    // Two lands among nine cards, less the hands whose lands are all Swamps.
    let swampsOnly = 0;
    for (let k = 2; k <= 9; k++) swampsOnly += (choose(20, k) * choose(54, 9 - k)) / choose(99, 9);
    near(rate('Red Two'), two(45, 9) - swampsOnly);
  });

  it('chooses a pathway for the card held', () => {
    const PATH = printed('Path', 'Land // Land', {
      layout: 'modal_dfc',
      card_faces: [
        { name: 'Near', type_line: 'Land', oracle_text: '{T}: Add {W}.' },
        { name: 'Far', type_line: 'Land', oracle_text: '{T}: Add {U}.' },
      ],
    } as Partial<ScryfallCard>);
    const rate = play([
      ...copies(PATH, 12),
      ...copies(WASTES, 24),
      spell('Blue Two', '{1}{U}', 2),
      ...copies(spell('White Three', '{W}{W}{W}', 3), 20),
    ]);
    // Two lands among nine cards, less the hands holding only Wastes.
    const wastesOnly = none(12, 9) - none(36, 9) - (24 * choose(63, 8)) / choose(99, 9);
    near(rate('Blue Two'), two(36, 9) - wastesOnly);
  });

  it('gives a pathway both colors when it can wait, and one when it has to choose', () => {
    const PATH = printed('Path', 'Land // Land', {
      layout: 'modal_dfc',
      card_faces: [
        { name: 'Near', type_line: 'Land', oracle_text: '{T}: Add {W}.' },
        { name: 'Far', type_line: 'Land', oracle_text: '{T}: Add {U}.' },
      ],
    } as Partial<ScryfallCard>);
    const rate = play([...copies(PATH, 24), spell('Gold', '{W}{U}', 2)]);
    near(rate('Gold'), two(24, 9));
  });
});

describe('the choice itself', () => {
  const open = (candidates: number[], known: number[], left = [9, 9, 3, 9, 9, 0]): OpenChoice => ({
    candidates,
    common: candidates.reduce((m, c) => m & c),
    known,
    left,
    picks: new Map(),
  });
  const WB = parseManaCost('{W}{B}')!;

  it('takes the color nothing else gives, the scarcer of two when neither is held', () => {
    expect(chosenFor(open([1, 4], [4]), WB, 0)).toBe(1);
    expect(chosenFor(open([1, 4], [1]), WB, 0)).toBe(4);
    expect(chosenFor(open([1, 4], []), WB, 0)).toBe(4);
  });

  it('counts an earlier choice as what it chose for this cost', () => {
    const first = open([1, 4], []);
    expect(chosenFor({ ...open([1, 4], []), known: [first] }, WB, 0)).toBe(1);
  });

  it('matches one unit to one pip', () => {
    expect(uncoveredPips([1, 1], [1, 4])).toEqual([1]);
    expect(uncoveredPips([1, 4], [5, 1])).toEqual([]);
  });
});

describe('a free mana artifact', () => {
  const PETAL = printed('Lotus Petal', 'Artifact', {
    mana_cost: '{0}',
    oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
    produced_mana: ['B', 'G', 'R', 'U', 'W'],
  });

  it('counts from the hand on the first turn', () => {
    const rate = play([...copies(PETAL, 24), spell('Red One', '{R}', 1)]);
    near(rate('Red One'), 1 - none(24, 8));
  });

  it('does not count a Mox Opal without three artifacts', () => {
    const opal = printed('Mox Opal', 'Legendary Artifact', {
      mana_cost: '{0}',
      oracle_text:
        'Metalcraft — {T}: Add one mana of any color. Activate only if you control three or more artifacts.',
      produced_mana: ['B', 'G', 'R', 'U', 'W'],
    });
    expect(play([...copies(opal, 24), spell('Red One', '{R}', 1)])('Red One')).toBe(0);
  });
});

describe('a filter', () => {
  const MIRE = land('Desolate Mire', '{1}, {T}: Add {W}{B}.', ['B', 'W']);
  const gold = spell('Gold', '{W}{B}', 2);
  const double = spell('Double', '{B}{B}', 2);

  it('turns another land’s mana into its two colors, and makes nothing alone', () => {
    const rate = play([...copies(MIRE, 12), ...copies(WASTES, 12), gold, double]);
    expect(rate('Double')).toBe(0);
    near(rate('Gold'), 1 - none(12, 9) - none(12, 9) + none(24, 9));
  });

  it('spends the land it is fed, so one Swamp beside it is not two black', () => {
    const rate = play([...copies(MIRE, 12), ...copies(basic('Swamp', 'B'), 12), double]);
    near(rate('Double'), two(12, 9));
  });

  it('needs its own color fed to a filter land', () => {
    const HEATH = land('Fetid Heath', '{T}: Add {C}.\n{W/B}, {T}: Add {W}{W}, {W}{B}, or {B}{B}.', [
      'B',
      'C',
      'W',
    ]);
    const fromWastes = play([...copies(HEATH, 12), ...copies(WASTES, 12), double]);
    expect(fromWastes('Double')).toBe(0);
  });

  it('feeds one filter with another’s mana', () => {
    const PRAIRIE = land(
      'Rugged Prairie',
      '{T}: Add {C}.\n{R/W}, {T}: Add {R}{R}, {R}{W}, or {W}{W}.',
      ['C', 'R', 'W']
    );
    const rate = play([
      ...copies(basic('Mountain', 'R'), 12),
      ...copies(PRAIRIE, 12),
      spell('Three Hybrid', '{R/W}{R/W}{R/W}', 3),
    ]);
    // Three lands among ten cards, one of them a Mountain: with one Mountain the
    // second Prairie eats what the first gave.
    let exact = 0;
    for (let m = 1; m <= 10; m++)
      for (let p = Math.max(0, 3 - m); m + p <= 10; p++)
        exact += (choose(12, m) * choose(12, p) * choose(75, 10 - m - p)) / choose(99, 10);
    near(rate('Three Hybrid'), exact);
  });
});

describe('mana that depends on the board', () => {
  it('lets an artifact land in hand switch Spire of Industry on', () => {
    const SPIRE = land(
      'Spire of Industry',
      '{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color. Activate only if you control an artifact.',
      ['B', 'C', 'G', 'R', 'U', 'W']
    );
    const CITADEL = land('Darksteel Citadel', '{T}: Add {C}.', ['C'], 'Artifact Land');
    const rate = play([
      ...copies(SPIRE, 12),
      ...copies(CITADEL, 12),
      spell('Red Two', '{1}{R}', 2),
    ]);
    near(rate('Red Two'), 1 - none(12, 9) - none(12, 9) + none(24, 9));
  });

  it('gives Gemstone Caverns a color only from the opening hand', () => {
    const CAVERNS = printed('Gemstone Caverns', 'Legendary Land', {
      oracle_text:
        "If Gemstone Caverns is in your opening hand and you're not the starting player, you may begin the game with Gemstone Caverns on the battlefield with a luck counter on it. If you do, exile a card from your hand.\n{T}: Add {C}. If Gemstone Caverns has a luck counter on it, instead add one mana of any color.",
      produced_mana: ['B', 'C', 'G', 'R', 'U', 'W'],
    });
    const rate = play([...copies(CAVERNS, 4), spell('Red One', '{R}', 1)]);
    near(rate('Red One'), (1 - none(4, 7)) * 0.75);
  });

  it('takes two colors from Great Hall of the Citadel for a legend', () => {
    const HALL = land(
      'Great Hall of the Citadel',
      '{T}: Add {C}.\n{1}, {T}: Add two mana in any combination of colors. Spend this mana only to cast legendary spells.',
      ['B', 'C', 'G', 'R', 'U', 'W']
    );
    const legend = printed('Two Colors', 'Legendary Creature — Devil', {
      mana_cost: '{R}{G}',
      cmc: 2,
    });
    const rate = play([...copies(HALL, 12), ...copies(WASTES, 12), legend]);
    // A Hall and a second land of any kind to pay it: two lands, not both Wastes.
    const wastesOnly = none(12, 9) - none(24, 9) - (12 * choose(75, 8)) / choose(99, 9);
    near(rate('Two Colors'), two(24, 9) - wastesOnly);
  });

  it('gives Plaza of Heroes only the colors of legends in play', () => {
    const PLAZA = land(
      'Plaza of Heroes',
      '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell.\n{T}: Add one mana of any color among legendary permanents you control.',
      ['B', 'C', 'G', 'R', 'U', 'W']
    );
    const boss = printed('Black Boss', 'Legendary Creature — Devil', {
      mana_cost: '{B}',
      cmc: 1,
      colors: ['B'],
      color_identity: ['B'],
    });
    const rate = play([...copies(PLAZA, 24), ...copies(boss, 30), spell('Red Two', '{1}{R}', 2)]);
    expect(rate('Red Two')).toBe(0);
    expect(rate('Black Boss') as number).toBeGreaterThan(0.8);
  });

  it('gives The World Tree only green before the sixth land', () => {
    const TREE = land(
      'The World Tree',
      'The World Tree enters tapped.\n{T}: Add {G}.\nAs long as you control six or more lands, lands you control have "{T}: Add one mana of any color."',
      ['B', 'G', 'R', 'U', 'W']
    );
    const rate = play([
      ...copies(TREE, 24),
      ...copies(WASTES, 24),
      spell('Red Two', '{1}{R}', 2),
      spell('Green Two', '{1}{G}', 2),
    ]);
    expect(rate('Red Two')).toBe(0);
    expect(rate('Green Two') as number).toBeGreaterThan(0.6);
  });

  it('names only a listed type for Eclipsed Realms', () => {
    const REALMS = land(
      'Eclipsed Realms',
      'As this land enters, choose Elemental, Elf, Faerie, Giant, Goblin, Kithkin, Merfolk, or Treefolk.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a spell of the chosen type or activate an ability of a source of the chosen type.',
      ['B', 'C', 'G', 'R', 'U', 'W']
    );
    const devil = copies(spell('Devil', '{R}', 1), 20);
    const elf = printed('Elf', 'Creature — Elf', { mana_cost: '{R}', cmc: 1 });
    const rate = play([...copies(REALMS, 24), ...devil, elf]);
    expect(rate('Devil')).toBe(0);
    near(rate('Elf'), 1 - none(24, 8));
  });
});

describe('a bounce land', () => {
  const CHANCERY = land(
    'Azorius Chancery',
    "This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand.\n{T}: Add {W}{U}.",
    ['W', 'U']
  );
  const three = spell('White Three', '{2}{W}', 3);

  it('returns itself with nothing else to return, so a deck of them casts nothing', () => {
    expect(play(copies(CHANCERY, 38).concat(three))('White Three')).toBe(0);
  });

  it('is two mana for one drop, after a land to send back', () => {
    const rate = play([...copies(basic('Plains', 'W'), 12), ...copies(CHANCERY, 12), three]);
    // Three Plains among the ten cards seen by turn 3, or a Plains among the
    // first eight (turn 1) and a Chancery among the first nine (turn 2): the
    // Plains comes back and is turn 3's drop.
    let exact = 0;
    const of = (ps: number, ks: number, n: number) =>
      (choose(12, ps) * choose(12, ks) * choose(75, n - ps - ks)) / choose(99, n);
    for (let p = 0; p <= 8; p++)
      for (let k = 0; p + k <= 8; k++) {
        // The ninth and tenth cards: a Plains, a Chancery or another.
        for (const ninth of ['p', 'k', 'x'])
          for (const tenth of ['p', 'k', 'x']) {
            let left = { p: 12 - p, k: 12 - k, x: 75 - (8 - p - k) };
            let share = of(p, k, 8);
            share *= left[ninth as 'p'] / 91;
            left = { ...left, [ninth]: left[ninth as 'p'] - 1 };
            share *= left[tenth as 'p'] / 90;
            const plains = p + Number(ninth === 'p') + Number(tenth === 'p');
            if (plains >= 3 || (p >= 1 && (k >= 1 || ninth === 'k'))) exact += share;
          }
      }
    near(rate('White Three'), exact);
  });

  it('counts no land twice among several bounce lands and three colors', () => {
    const karoo = (name: string, pair: string) =>
      land(
        name,
        `This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand.\n{T}: Add ${pair}.`,
        []
      );
    const tap = (name: string, pair: string) =>
      land(name, `This land enters tapped.\n{T}: Add ${pair}.`, []);
    const rate = play([
      ...copies(basic('Plains', 'W'), 6),
      ...copies(basic('Island', 'U'), 6),
      ...copies(basic('Mountain', 'R'), 6),
      ...copies(WASTES, 3),
      ...copies(tap('UW', '{U} or {W}'), 3),
      ...copies(tap('UR', '{U} or {R}'), 3),
      ...copies(tap('RW', '{R} or {W}'), 3),
      ...copies(karoo('KUW', '{U}{W}'), 3),
      ...copies(karoo('KRW', '{R}{W}'), 3),
      ...copies(karoo('KUR', '{U}{R}'), 3),
      spell('Three', '{U}{R}{W}', 3),
    ]);
    // Every legal sequence of land drops, searched by a separate program: 50.4%.
    expect(Math.abs((rate('Three') as number) - 0.504)).toBeLessThan(0.012);
  });

  it('gives the mana of the land it sends back before it goes', () => {
    const library = [...copies(basic('Plains', 'W'), 40), ...copies(CHANCERY, 40)];
    const result = evaluateManabase(
      { commanders: [COMMANDER], library: library.concat(copies(BLANK, 19)) },
      { games: 4000, seed: 7, maxTurn: 3, deckPage: true },
      { deckPage: true }
    );
    expect(result.mana.average[2]).toBeGreaterThanOrEqual(result.mana.average[1]);
  });
});

describe('a bounce land that wants one type of land back', () => {
  const ATOLL = land(
    'Coral Atoll',
    "This land enters tapped.\nWhen this land enters, sacrifice it unless you return an untapped Island you control to its owner's hand.\n{T}: Add {C}{U}.",
    ['C', 'U']
  );
  const FOREST = basic('Forest', 'G');
  const ISLAND = basic('Island', 'U');
  const run = (cards: ScryfallCard[], maxTurn: number, commander = COMMANDER) =>
    evaluateManabase(
      { commanders: [commander], library: [...cards, ...copies(BLANK, 99 - cards.length)] },
      { games: 4000, seed: 7, mulliganDepth: 0, maxTurn, deckPage: true },
      { deckPage: true }
    );

  it('makes nothing without that land to send back', () => {
    const simic = printed('Simic Chief', 'Legendary Creature — Elf', {
      mana_cost: '{3}{G}{U}',
      cmc: 5,
      color_identity: ['G', 'U'],
    });
    const [chief] = run([...copies(ATOLL, 8), ...copies(FOREST, 30)], 6, simic).commanders;
    expect(chief.onCurve).toBe(0);
    expect(chief.nextTurn).toBe(0);
  });

  it('is held, not thrown away, while there is nothing to send back', () => {
    const mana = (card: ScryfallCard) =>
      run([...copies(card, 20), ...copies(FOREST, 30)], 4).mana.average[4];
    expect(Math.abs(mana(ATOLL) - mana(BLANK))).toBeLessThan(0.1);
  });

  it('works with that land, which goes back without giving its mana', () => {
    const three = spell('Blue Three', '{2}{U}', 3);
    const without = play([...copies(ISLAND, 12), three])('Blue Three') as number;
    const rate = play([...copies(ISLAND, 12), ...copies(ATOLL, 12), three]);
    expect(rate('Blue Three')).toBeGreaterThan(without + 0.1);
    const { average } = run([...copies(ISLAND, 40), ...copies(ATOLL, 40)], 3).mana;
    expect(average[2]).toBeLessThan(average[1]);
  });
});

describe('a fetch that enters tapped', () => {
  const VALLEY = land(
    'Mountain Valley',
    'This land enters tapped.\n{T}, Sacrifice this land: Search your library for a Mountain or Forest card, put it onto the battlefield, then shuffle.',
    []
  );
  const MOUNTAIN = basic('Mountain', 'R');

  it('gives nothing the turn it lands', () => {
    const rate = play([...copies(VALLEY, 24), ...copies(MOUNTAIN, 10), spell('Red One', '{R}', 1)]);
    near(rate('Red One'), 1 - none(10, 8));
  });

  it('is not cracked at once by the games', () => {
    const library = [...copies(VALLEY, 24), ...copies(MOUNTAIN, 10), ...copies(BLANK, 65)];
    const { mana } = evaluateManabase(
      { commanders: [COMMANDER], library },
      { games: 4000, seed: 7, maxTurn: 2, deckPage: true },
      { deckPage: true }
    );
    expect(mana.average[1]).toBeLessThan(0.1);
  });

  it('leaves the land it fetched as an earlier drop, never this turn’s', () => {
    // Two red on turn 2 needs a Mountain drawn: two fetches are not enough.
    const rate = play([...copies(VALLEY, 30), ...copies(MOUNTAIN, 2), spell('Two', '{R}{R}', 2)]);
    expect(rate('Two')).toBeLessThan(0.2);
  });
});

describe('a choice land played while another land is held', () => {
  const faces = [
    { units: [3], choice: { fixed: 0, options: 3 }, bounce: false },
    { units: [32], choice: null, bounce: false },
  ];
  const landDown = (hand: number[], untapped: boolean): LandPerm => {
    const choices = createBoardChoices({
      cards: faces.map((face) => ({ landCard: true, land: face })),
      faceOf: (id: number) => faces[id],
      libCount: new Int32Array(faces.length),
      lands: () => [],
      sources: () => [],
      hand: () => hand,
      entersUntapped: () => untapped,
    } as unknown as Parameters<typeof createBoardChoices>[0]);
    const perm = { card: 0, units: [1], ready: 1, fromDrop: true } as LandPerm;
    choices.landDown(perm, 0);
    return perm;
  };

  it('waits to choose when it enters untapped', () => {
    const perm = landDown([1], true);
    expect(perm.wide).toBe(3);
    expect(perm.open).toBeUndefined();
  });

  it('chooses as it enters with no other land held, or when it enters tapped', () => {
    expect(landDown([], true).open?.candidates).toEqual([1, 2]);
    expect(landDown([1], false).open?.candidates).toEqual([1, 2]);
  });
});

describe('a land that names a basic land type', () => {
  const PORTAL = land(
    'Thran Portal',
    'This land enters tapped unless you control two or fewer other lands.\nAs this land enters, choose a basic land type.\nThis land is the chosen type in addition to its other types.\nMana abilities of this land cost an additional 1 life to activate.',
    [],
    'Land — Gate'
  );
  const PASSAGE = land(
    'Multiversal Passage',
    "As this land enters, choose a basic land type. Then you may pay 2 life. If you don't, it enters tapped.\nThis land is the chosen type.",
    []
  );

  it.each([PORTAL, PASSAGE])('taps for the color of the card held: $name', (card) => {
    const rate = play([
      ...copies(card, 24),
      ...copies(WASTES, 24),
      spell('Black One', '{B}', 1),
      spell('Red One', '{R}', 1),
    ]);
    near(rate('Black One'), 1 - none(24, 8));
    near(rate('Red One'), 1 - none(24, 8));
  });

  it('is left as it was for the deck generator', () => {
    expect(classifyManaCard(PORTAL, 31).land?.units).toEqual([]);
  });
});

describe('mana that waits for something no reading tracks', () => {
  const fanatic = spell('Fanatic of Rhonas', '{1}{G}', 2, {
    type_line: 'Creature — Snake Druid',
    oracle_text:
      '{T}: Add {G}.\nFerocious — {T}: Add {G}{G}{G}{G}. Activate only if you control a creature with power 4 or greater.',
    produced_mana: ['G'],
  });

  it('is left out on the deck page when the card has another ability', () => {
    const units = (deckPage: boolean) => {
      const ramp = classifyManaCard(fanatic, 16, { deckPage }).ramp;
      return ramp?.kind === 'source' ? ramp.units.length : 0;
    };
    expect(units(true)).toBe(1);
    expect(units(false)).toBe(4);
  });
});
