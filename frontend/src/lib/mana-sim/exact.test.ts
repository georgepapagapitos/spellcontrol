import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { evaluateManabase } from './index';

/** Answers that can be worked out by hand, so the deck page's readings are held to them. */

const printed = (name: string, typeLine: string, extra: Partial<ScryfallCard> = {}) =>
  ({
    name,
    type_line: typeLine,
    cmc: 0,
    color_identity: [],
    keywords: [],
    ...extra,
  }) as ScryfallCard;

const spell = (name: string, typeLine: string, cost: string, cmc: number) =>
  printed(name, typeLine, { mana_cost: cost, cmc, color_identity: ['B', 'R', 'G'] });

const basic = (name: string, color: string) =>
  printed(name, `Basic Land — ${name}`, {
    oracle_text: `({T}: Add {${color}}.)`,
    produced_mana: [color],
    color_identity: [color],
  });

const TERRITORY = printed('Unclaimed Territory', 'Land', {
  oracle_text:
    'As this land enters, choose a creature type.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type.',
  produced_mana: ['B', 'C', 'G', 'R', 'U', 'W'],
});
const ZIGGURAT = printed('Ancient Ziggurat', 'Land', {
  oracle_text: '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.',
  produced_mana: ['B', 'G', 'R', 'U', 'W'],
});
const DEN = printed('Den of the Bugbear', 'Land', {
  oracle_text:
    'If you control two or more other lands, this land enters tapped.\n{T}: Add {R}.\n{3}{R}: Until end of turn, this land becomes a 3/2 red Goblin creature. It’s still a land.',
  produced_mana: ['R'],
});
const TAINTED = printed('Tainted Peak', 'Land', {
  oracle_text: '{T}: Add {C}.\n{T}: Add {B} or {R}. Activate only if you control a Swamp.',
  produced_mana: ['B', 'C', 'R'],
});
const VERGE = printed('Blazemire Verge', 'Land', {
  oracle_text: '{T}: Add {B}.\n{T}: Add {R}. Activate only if you control a Swamp or a Mountain.',
  produced_mana: ['B', 'R'],
});
const CRADLE = printed("Gaea's Cradle", 'Legendary Land', {
  oracle_text: '{T}: Add {G} for each creature you control.',
  produced_mana: ['G'],
});
const BLANK = spell('Blank', 'Artifact', '{15}', 15);

const copies = (card: ScryfallCard, n: number): ScryfallCard[] =>
  Array.from({ length: n }, () => card);

const choose = (n: number, k: number): number => {
  let out = 1;
  for (let i = 0; i < k; i++) out = (out * (n - i)) / (i + 1);
  return out;
};

/** P(none of `k` cards among `seen` of a 99-card library). */
const none = (k: number, seen: number) => choose(99 - k, seen) / choose(99, seen);
/** P(at least one of each of two groups of `k`). */
const both = (k: number, seen: number) => 1 - 2 * none(k, seen) + none(2 * k, seen);

const GAMES = 100_000;
const near = (got: number | null | undefined, exact: number) =>
  expect(Math.abs((got ?? -1) - exact)).toBeLessThan(0.005);

/** The first seven is kept, so the cards seen on turn t are 7 + t of the 99. */
const play = (commander: ScryfallCard, cards: ScryfallCard[], deckPage = true) => {
  const library = [...cards, ...copies(BLANK, 99 - cards.length)];
  const result = evaluateManabase(
    { commanders: [commander], library },
    { games: GAMES, seed: 7, mulliganDepth: 0, maxTurn: 3, deckPage },
    { deckPage }
  );
  const row = (name: string) =>
    [...result.commanders, ...result.cards].find((r) => r.name === name);
  return (name: string) => row(name)?.onCurve;
};

const VAMPIRE = spell('Vampire Chief', 'Legendary Creature — Vampire', '{B}', 1);
const BAT = spell('Night Bat', 'Creature — Vampire', '{R}', 1);
const GOBLIN = spell('Lone Goblin', 'Creature — Goblin', '{B}', 1);
const CHARM = spell('Charm', 'Instant', '{B}', 1);

describe('mana for one creature type', () => {
  it('pays every creature of the chosen type, and no other card, a color', () => {
    const rate = play(VAMPIRE, [...copies(TERRITORY, 24), BAT, GOBLIN, CHARM]);
    const drawn = 1 - none(24, 8);
    near(rate('Vampire Chief'), drawn);
    near(rate('Night Bat'), drawn);
    expect(rate('Lone Goblin')).toBe(0);
    expect(rate('Charm')).toBe(0);
  });

  it('names the commander’s type when another is just as common', () => {
    // Two Goblins against the commander, who counts as two.
    const rate = play(VAMPIRE, [...copies(TERRITORY, 24), GOBLIN, GOBLIN]);
    near(rate('Vampire Chief'), 1 - none(24, 8));
    expect(rate('Lone Goblin')).toBe(0);
  });

  it('pays a kindred spell of the type when the land says any spell of it', () => {
    const realms = printed('Eclipsed Realms', 'Land', {
      oracle_text:
        'As this land enters, choose Elemental, Elf, Goblin, or Vampire.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a spell of the chosen type or activate an ability of a source of the chosen type.',
      produced_mana: ['B', 'C', 'G', 'R', 'U', 'W'],
    });
    const kindred = spell('Vampire Rite', 'Kindred Enchantment — Vampire', '{B}', 1);
    const rate = play(VAMPIRE, [...copies(realms, 24), kindred, CHARM]);
    near(rate('Vampire Rite'), 1 - none(24, 8));
    expect(rate('Charm')).toBe(0);
  });

  it('pays a creature and nothing else from a creature-only land', () => {
    const rate = play(VAMPIRE, [...copies(ZIGGURAT, 24), GOBLIN, CHARM]);
    near(rate('Lone Goblin'), 1 - none(24, 8));
    expect(rate('Charm')).toBe(0);
  });
});

const land = (name: string, oracle_text: string, produced_mana: string[]) =>
  printed(name, 'Land', { oracle_text, produced_mana });
const ANY = ['B', 'C', 'G', 'R', 'U', 'W'];

describe('mana that waits for something', () => {
  const red = spell('Plain Red', 'Creature — Devil', '{R}', 1);
  const legend = spell('Red Legend', 'Legendary Creature — Devil', '{R}', 1);
  const lands24 = 1 - none(24, 8);

  it('gives Plaza of Heroes to a legend, and to the rest only beside one', () => {
    const plaza = land(
      'Plaza of Heroes',
      '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell.\n{T}: Add one mana of any color among legendary permanents you control.',
      ANY
    );
    const rate = play(legend, [...copies(plaza, 24), red]);
    near(rate('Red Legend'), lands24);
    expect(rate('Plain Red')).toBe(0);
  });

  it('gives Spire of Industry no color without an artifact, nor Mox Jasper without a Dragon', () => {
    const spire = land(
      'Spire of Industry',
      '{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color. Activate only if you control an artifact.',
      ANY
    );
    expect(play(red, copies(spire, 24))('Plain Red')).toBe(0);
    const mox = printed('Mox Jasper', 'Legendary Artifact', {
      mana_cost: '{0}',
      oracle_text: '{T}: Add one mana of any color. Activate only if you control a Dragon.',
      produced_mana: ['B', 'G', 'R', 'U', 'W'],
    });
    expect(play(red, copies(mox, 24))('Plain Red')).toBe(0);
  });

  it('keeps Shrine of the Forsaken Gods one colorless land until the seventh', () => {
    const shrine = land(
      'Shrine of the Forsaken Gods',
      '{T}: Add {C}.\n{T}: Add {C}{C}. Spend this mana only to cast colorless spells. Activate only if you control seven or more lands.',
      ['C']
    );
    const seer = spell('Seer', 'Creature — Eldrazi', '{2}{C}', 3);
    const wastes = land('Wastes', '{T}: Add {C}.', ['C']);
    near(play(seer, copies(shrine, 40))('Seer'), play(seer, copies(wastes, 40))('Seer') as number);
  });

  it('lets Great Hall of the Citadel color a legend once a second land pays for it', () => {
    const hall = land(
      'Great Hall of the Citadel',
      '{T}: Add {C}.\n{1}, {T}: Add two mana in any combination of colors. Spend this mana only to cast legendary spells.',
      ANY
    );
    const two = spell('Two Legend', 'Legendary Creature — Devil', '{1}{R}', 2);
    const rate = play(two, [...copies(hall, 24), red]);
    near(rate('Two Legend'), 1 - none(24, 9) - (24 * choose(75, 8)) / choose(99, 9));
    expect(rate('Plain Red')).toBe(0);
  });

  it('gives Corrupted Crossroads to a devoid spell', () => {
    const roads = land(
      'Corrupted Crossroads',
      '{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color. Spend this mana only to cast a spell with devoid.',
      ANY
    );
    const devoid = spell('Devoid Red', 'Creature — Eldrazi', '{R}', 1);
    devoid.keywords = ['Devoid'];
    const rate = play(red, [...copies(roads, 24), devoid]);
    near(rate('Devoid Red'), lands24);
    expect(rate('Plain Red')).toBe(0);
  });

  it('gives Hidden Lair its colors the turn it enters, and after that beside a basic', () => {
    const lair = land(
      'Hidden Lair',
      '{T}: Add {C}.\n{T}: Add {U} or {B}. Activate only if this land entered this turn or if you control a basic land.',
      ['B', 'C', 'U']
    );
    const one = spell('One Black', 'Creature — Rat', '{B}', 1);
    const double = spell('Two Black', 'Creature — Rat', '{B}{B}', 2);
    const gold = spell('Gold Rat', 'Creature — Rat', '{B}{R}', 2);
    const rate = play(one, [
      ...copies(lair, 12),
      ...copies(basic('Mountain', 'R'), 12),
      double,
      gold,
    ]);
    near(rate('One Black'), 1 - none(12, 8));
    expect(rate('Two Black')).toBe(0);
    near(rate('Gold Rat'), both(12, 9));
  });
});

describe('a land that reads its way in untapped', () => {
  const elf = spell('One Elf', 'Legendary Creature — Elf', '{B}', 1);
  const palace = land(
    'Gilt-Leaf Palace',
    "As this land enters, you may reveal an Elf card from your hand. If you don't, this land enters tapped.\n{T}: Add {B} or {G}.",
    ['B', 'G']
  );

  it('enters untapped beside an Elf in hand and tapped without one', () => {
    expect(play(elf, copies(palace, 24))('One Elf')).toBe(0);
    const full = play(elf, [
      ...copies(palace, 24),
      ...copies(spell('Elf', 'Creature — Elf', '{15}', 15), 75),
    ]);
    near(full('One Elf'), 1 - none(24, 8));
  });

  it('untaps Starting Town early in the game only', () => {
    const town = land(
      'Starting Town',
      "This land enters tapped unless it's your first, second, or third turn of the game.\n{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color.",
      ANY
    );
    near(play(elf, copies(town, 24))('One Elf'), 1 - none(24, 8));
  });
});

describe('Den of the Bugbear', () => {
  const two = spell('Two Red', 'Creature — Goblin', '{1}{R}', 2);
  const three = spell('Three Red', 'Creature — Goblin', '{2}{R}', 3);

  it('enters untapped as the second land and tapped as the third', () => {
    const rate = play(two, [...copies(DEN, 24), three]);
    // Two lands in the nine cards seen by turn 2.
    near(rate('Two Red'), 1 - none(24, 9) - (24 * choose(75, 8)) / choose(99, 9));
    expect(rate('Three Red')).toBe(0);
  });
});

describe('a color that needs another land type', () => {
  const one = spell('One Red', 'Creature — Devil', '{R}', 1);
  const two = spell('Red Two', 'Creature — Devil', '{1}{R}', 2);

  it('gives a Tainted land no color without a Swamp among the drops', () => {
    const rate = play(one, [...copies(TAINTED, 12), ...copies(basic('Swamp', 'B'), 12), two]);
    expect(rate('One Red')).toBe(0);
    near(rate('Red Two'), both(12, 9));
  });

  it('gives a Verge land its second color beside a Mountain only', () => {
    const goldTwo = spell('Gold Two', 'Creature — Devil', '{B}{R}', 2);
    const cards = [...copies(VERGE, 12), ...copies(basic('Mountain', 'R'), 12), goldTwo];
    const rate = play(one, cards);
    near(rate('One Red'), 1 - none(12, 8));
    near(rate('Gold Two'), both(12, 9));
    // The deck generator's reading: two Verges alone already paid.
    expect(play(one, cards, false)('Gold Two') as number).toBeGreaterThan(both(12, 9) + 0.03);
  });
});

describe("Gaea's Cradle", () => {
  it('makes no mana without a creature', () => {
    const elf = spell('Green One', 'Creature — Elf', '{G}', 1);
    expect(play(elf, copies(CRADLE, 24))('Green One')).toBe(0);
  });
});

describe('a land search', () => {
  it('leaves the searched basic as likely to be drawn as any other card left', () => {
    const FOREST = basic('Forest', 'G');
    const FETCH = printed('Forest Fetch', 'Land', {
      oracle_text:
        '{T}, Pay 1 life, Sacrifice this land: Search your library for a Forest card, put it onto the battlefield, then shuffle.',
    });
    // {G}{G} on turn 2 needs a second land in the nine cards seen. 24 lands
    // (12 Forests, 12 fetches that find a Forest).
    const lands = (x: number) => (choose(24, x) * choose(75, 8 - x)) / choose(99, 8);
    // With one land among the first eight it is played on turn 1. A Forest
    // leaves 23 lands in 91 cards; a fetch takes a Forest too: 22 in 90.
    const exact = 1 - lands(0) - lands(1) + (lands(1) * (23 / 91 + 22 / 90)) / 2;
    const two = spell('Two Green', 'Legendary Creature — Elf', '{G}{G}', 2);
    near(play(two, [...copies(FOREST, 12), ...copies(FETCH, 12)])('Two Green'), exact);
  });
});
