import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { compileManaDeck } from '@/lib/mana-sim';
import { simulateManaDeck } from '@/lib/mana-sim/engine';
import fixture from './__fixtures__/deck-facts.fixture.json';
import {
  chanceAtLeast,
  commanderCanBeJudged,
  commanderOdds,
  inTen,
  readDeckFacts,
} from './deck-facts';
import { alwaysOnMana, givesUpALand } from './goldfish-limits';

const byName = new Map(
  (fixture.cards as unknown as ScryfallCard[]).map((c) => [c.name, c] as const)
);
const card = (name: string): ScryfallCard => {
  const hit = byName.get(name);
  if (!hit) throw new Error(`no fixture card named ${name}`);
  return hit;
};
const copies = (name: string, n: number): ScryfallCard[] =>
  Array.from({ length: n }, () => card(name));

/** A 99-card list: the given cards, then Murder to fill it. */
const library = (list: Record<string, number>, size = 99): ScryfallCard[] => {
  const named = Object.entries(list).flatMap(([name, n]) => copies(name, n));
  return [...named, ...copies('Murder', size - named.length)];
};

const read = (commanders: string[], list: Record<string, number>, size = 99, deckSize = 100) =>
  readDeckFacts({
    commanders: commanders.map(card),
    library: library(list, size),
    hasCommander: commanders.length > 0,
    deckSize,
  });

/** Exact binomial coefficient, for checking the odds without the code under test. */
const choose = (n: number, k: number): bigint => {
  let out = 1n;
  for (let i = 0; i < k; i++) out = (out * BigInt(n - i)) / BigInt(i + 1);
  return out;
};

describe('first three land drops', () => {
  it('is the exact chance of three lands among the ten cards seen on the draw', () => {
    const facts = read(['Talrand, Sky Summoner'], { Island: 37 });
    const miss = [0, 1, 2].reduce((s, k) => s + choose(37, k) * choose(62, 10 - k), 0n);
    const exact = 1 - Number(miss) / Number(choose(99, 10));
    expect(facts?.landDrops).toBeCloseTo(exact, 12);
    expect(chanceAtLeast(3, 99, 37, 10)).toBeCloseTo(exact, 12);
  });

  it('counts nine cards on the play in a format with no commander', () => {
    const facts = read([], { Island: 24 }, 60, 60);
    expect(facts?.onDraw).toBe(false);
    expect(facts?.landDrops).toBeCloseTo(chanceAtLeast(3, 60, 24, 9), 12);
  });

  it.each([
    ['no lands', {}],
    ['one land', { Island: 1 }],
    ['mana mostly from other cards', { Island: 30, 'Sol Ring': 10, 'Llanowar Elves': 10 }],
  ])('says nothing with %s', (_, list) => {
    expect(read(['Talrand, Sky Summoner'], list as Record<string, number>)?.landDrops).toBeNull();
  });

  it('says nothing for an unfinished deck, or a commander deck with no commander', () => {
    expect(read(['Talrand, Sky Summoner'], { Island: 24 }, 54)?.landDrops).toBeNull();
    expect(
      readDeckFacts({
        commanders: [],
        library: library({ Island: 37 }),
        hasCommander: true,
        deckSize: 100,
      })?.landDrops
    ).toBeNull();
  });
});

describe('lands that can enter tapped', () => {
  it('counts taplands and tapped fetches, and leaves out lands you can pay life for', () => {
    const facts = read(['Talrand, Sky Summoner'], {
      Island: 20,
      'Selesnya Guildgate': 3,
      'Evolving Wilds': 2,
      // Fetching costs {3}: the land itself enters untapped.
      'Blighted Woodland': 1,
      'Hallowed Fountain': 1,
      'Spectator Seating': 1,
      'Sink into Stupor // Soporific Springs': 1,
      'Malakir Rebirth // Malakir Mire': 1,
    });
    expect(facts?.tapped).toMatchObject({
      tapped: 6,
      lands: 30,
      spellLands: 2,
      fetchTapped: 2,
      payLife: 2,
    });
    expect(facts?.tapped?.cards.map((c) => [c.name, c.count]).sort()).toEqual([
      ['Evolving Wilds', 2],
      ['Malakir Rebirth // Malakir Mire', 1],
      ['Selesnya Guildgate', 3],
    ]);
    expect(facts?.tapped?.cards.every((c) => c.card?.name === c.name)).toBe(true);
  });

  it('counts a bond land in a two-player format only', () => {
    expect(read(['Talrand, Sky Summoner'], { 'Spectator Seating': 1 })?.tapped?.tapped).toBe(0);
    expect(read([], { 'Spectator Seating': 1 }, 60, 60)?.tapped?.tapped).toBe(1);
  });

  it('says nothing with no lands, and nothing at all while a card has no text', () => {
    expect(read(['Talrand, Sky Summoner'], {})?.tapped).toBeNull();
    const blank = { ...card('Murder'), oracle_text: undefined };
    expect(
      readDeckFacts({
        commanders: [],
        library: [blank, ...library({ Island: 24 }, 59)],
        hasCommander: false,
        deckSize: 60,
      })
    ).toBeNull();
  });
});

describe('which commanders can be judged', () => {
  it.each([
    'Talrand, Sky Summoner',
    'Krenko, Mob Boss',
    'Tymna the Weaver',
    'Thrasios, Triton Hero',
    // Grants blitz to other spells and discounts it: its own cost is its cost.
    'Henzie "Toolbox" Torre',
  ])('%s is normally cast for its cost', (name) => {
    expect(commanderCanBeJudged(card(name))).toBe(true);
  });

  it.each([
    ["Yuriko, the Tiger's Shadow", 'enters by commander ninjutsu'],
    ['Kozilek, Butcher of Truth', 'costs ten'],
    ['The Ur-Dragon', 'works from the command zone'],
    ['Nissa, Steward of Elements', 'has X in its cost'],
    ['Tasigur, the Golden Fang', 'has delve'],
    ['Ghalta, Primal Hunger', 'gets cheaper with the board'],
    ['Counterspell', 'is a signature spell'],
  ])('%s is left out: it %s', (name) => {
    expect(commanderCanBeJudged(card(name))).toBe(false);
  });

  it('leaves out a commander with several cards that make it cheaper', () => {
    const goblins = { Mountain: 36, 'Ruby Medallion': 1, 'Goblin Warchief': 1 };
    expect(read(['Krenko, Mob Boss'], goblins)?.castable).toHaveLength(1);
    expect(
      read(['Krenko, Mob Boss'], { ...goblins, "Hazoret's Monument": 1 })?.castable
    ).toHaveLength(0);
  });
});

describe('commander odds', () => {
  const TALRAND = { Island: 37, 'Sol Ring': 1 };

  it('plays no mulligans and lands near the exact chance', async () => {
    const facts = read(['Talrand, Sky Summoner'], { Island: 37 })!;
    const [odds] = (await commanderOdds(facts, undefined, 20000))!;
    // Mono-blue with only Islands: four lands among the eleven cards seen by turn 4.
    expect(odds.turn).toBe(4);
    expect(Math.abs(odds.chance - chanceAtLeast(4, 99, 37, 11))).toBeLessThan(0.015);
  });

  it('reads one turn later where the turn of its cost is under half', async () => {
    const facts = read(['Talrand, Sky Summoner'], { Island: 28 })!;
    const [odds] = (await commanderOdds(facts, undefined, 4000))!;
    expect(odds.turn).toBe(5);
    expect(Math.abs(odds.chance - chanceAtLeast(4, 99, 28, 12))).toBeLessThan(0.03);
  });

  it('keeps a one-shot for the commander instead of spending it on the way', async () => {
    const list = library({ Island: 37, 'Lotus Petal': 20 });
    const facts = readDeckFacts({
      commanders: [card('Talrand, Sky Summoner')],
      library: list,
      hasCommander: true,
      deckSize: 100,
    })!;
    const [odds] = (await commanderOdds(facts, undefined, 8000))!;
    const spent = simulateManaDeck(
      compileManaDeck(
        { commanders: [card('Talrand, Sky Summoner')], library: list },
        { deckPage: true }
      ),
      { games: 8000, deckPage: true, mulliganDepth: 0, freeMulligan: false }
    ).commanders[0].onCurve!;
    expect(odds.chance).toBeGreaterThan(spent + 0.1);
  });

  it('states each partner on its own and drops one that almost never gets cast', async () => {
    const facts = read(['Tymna the Weaver', 'Thrasios, Triton Hero'], { Island: 37 }, 98)!;
    // No white or black source: Tymna is never cast, so only Thrasios is named.
    const odds = (await commanderOdds(facts))!;
    expect(odds.map((o) => o.name)).toEqual([]);
    const fixed = read(['Tymna the Weaver', 'Thrasios, Triton Hero'], { 'Command Tower': 37 }, 98)!;
    expect((await commanderOdds(fixed))!.map((o) => o.name).sort()).toEqual([
      'Thrasios, Triton Hero',
      'Tymna the Weaver',
    ]);
  });

  it('updates with the list', async () => {
    const [before] = (await commanderOdds(read(['Talrand, Sky Summoner'], TALRAND)!))!;
    const [after] = (await commanderOdds(
      read(['Talrand, Sky Summoner'], { Island: 45, 'Sol Ring': 1 })!
    ))!;
    expect(after.chance).toBeGreaterThan(before.chance);
  });
});

describe('lands that cost a land', () => {
  it.each([
    'Karoo',
    'Dormant Volcano',
    'Everglades',
    'Coral Atoll',
    'Jungle Basin',
    'Lotus Field',
    'Lotus Vale',
    'Scorched Ruins',
    'Lake of the Dead',
    'Heart of Yavimaya',
    'Glacial Chasm',
    'Undiscovered Paradise',
    "Darigaaz's Caldera",
    "Treva's Ruins",
    "Rith's Grove",
    "Crosis's Catacombs",
    "Dromar's Cavern",
  ])('%s leaves the commander unjudged', (name) => {
    expect(givesUpALand(card(name))).toBe(true);
    const facts = read(['Talrand, Sky Summoner'], { Island: 36, [name]: 1 });
    expect(facts?.castable).toEqual([]);
    // The other facts are still counts and exact odds.
    expect(facts?.tapped).not.toBeNull();
    expect(facts?.landDrops).not.toBeNull();
  });

  it.each([
    'Azorius Chancery',
    'Boros Garrison',
    'Dimir Aqueduct',
    'Golgari Rot Farm',
    'Gruul Turf',
    'Izzet Boilerworks',
    'Orzhov Basilica',
    'Rakdos Carnarium',
    'Selesnya Sanctuary',
    'Simic Growth Chamber',
    'Guildless Commons',
    'Arid Archway',
  ])('%s is played as printed, so the commander is judged', async (name) => {
    expect(givesUpALand(card(name))).toBe(false);
    const facts = read(['Talrand, Sky Summoner'], { Island: 30, [name]: 8 })!;
    expect(facts.castable.map((c) => c.name)).toEqual(['Talrand, Sky Summoner']);
    const [odds] = (await commanderOdds(facts, undefined, 500))!;
    expect(odds.chance).toBeGreaterThan(0.2);
  });

  it.each(['Evolving Wilds', 'Blighted Woodland', 'Sink into Stupor // Soporific Springs'])(
    '%s costs no land',
    (name) => expect(givesUpALand(card(name))).toBe(false)
  );
});

describe('mana that needs something first', () => {
  const addLines = (name: string): string[] =>
    (alwaysOnMana(card(name)).oracle_text ?? '').split('\n').filter((l) => /: add/i.test(l));

  it.each([
    ['Fanatic of Rhonas', ['{T}: Add {G}.']],
    ['Whisperer of the Wilds', ['{T}: Add {G}.']],
    ['Sceptre of Eternal Glory', ['{T}: Add one mana of any color.']],
    ['Mox Opal', []],
    ['Joraga Treespeaker', []],
  ])('%s keeps only what it always makes', (name, left) => {
    expect(addLines(name as string)).toEqual(left);
  });

  it('reads a deck of Fanatics as a deck of one-mana creatures', async () => {
    const list = library({ Forest: 28, 'Fanatic of Rhonas': 12 });
    const facts = readDeckFacts({
      commanders: [card("Yeva, Nature's Herald")],
      library: list,
      hasCommander: true,
      deckSize: 100,
    })!;
    const [odds] = (await commanderOdds(facts, undefined, 8000))!;
    // The reading that takes every ability at its word (the deck generator's).
    const inFull = {
      ...facts,
      deck: compileManaDeck({ commanders: [card("Yeva, Nature's Herald")], library: list }),
    };
    const [counted] = (await commanderOdds(inFull, undefined, 8000))!;
    expect(counted.chance).toBeGreaterThan(odds.chance + 0.08);
  });

  it('takes the land Springbloom Druid sacrifices', () => {
    const facts = read(["Yeva, Nature's Herald"], { Forest: 36, 'Springbloom Druid': 1 });
    const druid = facts?.deck.library.find((c) => c.name === 'Springbloom Druid');
    expect(druid?.ramp).toMatchObject({ kind: 'search', sacrificeLand: true });
  });
});

describe('a two-player commander game', () => {
  const brawl = (list: Record<string, number>, twoPlayer: boolean) =>
    readDeckFacts({
      commanders: [card('Talrand, Sky Summoner')],
      library: library(list, 59),
      hasCommander: true,
      deckSize: 60,
      twoPlayer,
    })!;

  it('is counted on the play, where a bond land enters tapped', () => {
    const facts = brawl({ Island: 23, 'Spectator Seating': 1 }, true);
    expect(facts.onDraw).toBe(false);
    expect(facts.tapped?.tapped).toBe(1);
    expect(facts.landDrops).toBeCloseTo(chanceAtLeast(3, 59, 24, 9), 12);
  });

  it('gives the commander one card fewer than a multiplayer game', async () => {
    const [alone] = (await commanderOdds(brawl({ Island: 24 }, true), undefined, 8000))!;
    const [table] = (await commanderOdds(brawl({ Island: 24 }, false), undefined, 8000))!;
    expect(alone.turn).toBeGreaterThanOrEqual(table.turn);
    expect(table.chance - alone.chance + (alone.turn - table.turn)).toBeGreaterThan(0.03);
  });
});

describe('a legend named by its short name', () => {
  it.each([
    'Boseiju, Who Shelters All',
    'Untaidake, the Cloud Keeper',
    'Minas Morgul, Dark Fortress',
  ])('%s enters tapped', (name) => {
    expect(read(['Talrand, Sky Summoner'], { Island: 36, [name]: 1 })?.tapped?.tapped).toBe(1);
  });
});

describe('inTen', () => {
  it('rounds to a game in ten and never promises a sure thing', () => {
    expect(inTen(0.74)).toBe('about 7 games in 10');
    expect(inTen(0.11)).toBe('about 1 game in 10');
    expect(inTen(0.949)).toBe('about 9 games in 10');
    expect(inTen(0.999)).toBe('more than 9 games in 10');
  });
});
