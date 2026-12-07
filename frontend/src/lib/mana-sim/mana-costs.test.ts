import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { classifyManaCard } from './classify';
import { simulateManaDeck } from './engine';
import { buildManaDeck } from './index';
import { rampShare, sourceShare, withSpendableMana } from './spend';
import fixture from './__fixtures__/spend.fixture.json';
import recorded from './__fixtures__/main-readings.fixture.json';
import { KIND_BITS } from './reducers';
import { ANY_COLOR, type ManaCard, type ManaDeck } from './types';

const byName = new Map(
  (fixture.cards as unknown as ScryfallCard[]).map((c) => [c.name, c] as const)
);
const mana = (name: string): ManaCard => {
  const c = byName.get(name);
  if (!c) throw new Error(`no fixture card named ${name}`);
  return classifyManaCard(c, ANY_COLOR);
};
const deckOf = (
  commanders: readonly string[],
  library: ReadonlyArray<readonly [string, number]>
): ManaDeck =>
  buildManaDeck(
    commanders.map(mana),
    library.flatMap(([n, k]) => Array.from({ length: k }, () => mana(n)))
  );
const run = (deck: ManaDeck) => simulateManaDeck(deck, { games: 400, seed: 7 });
const asBase = (c: ManaCard): ManaCard => {
  const rest = { ...c };
  delete rest.spend;
  return rest;
};

describe('sources a goldfish can always use read exactly as main did', () => {
  // Main's readings, recorded from origin/main before E1016 (see the fixture's _assembly).
  it.each(Object.keys(recorded.readings))('%s', (name) => {
    const m = mana(name);
    expect(m.spend).toBeUndefined();
    expect({ land: m.land, mdfc: m.mdfc, ramp: m.ramp, ritual: m.ritual }).toEqual(
      recorded.readings[name as keyof typeof recorded.readings]
    );
  });

  it('an ability word before the cost is a label, not a resource (Mox Opal, Fanatic of Rhonas)', () => {
    expect(mana('Mox Opal').ramp).toMatchObject({ kind: 'source', units: [ANY_COLOR] });
    expect(mana('Fanatic of Rhonas').ramp).toMatchObject({ units: [16, 16, 16, 16] });
    expect(mana('Biophagus').ramp).toMatchObject({ units: [ANY_COLOR] });
  });

  it('a deck of such sources plays the games main recorded', () => {
    // The deck main's record was taken on (main-readings.fixture.json).
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Mountain', 18],
        ['Forest', 18],
        ['Sol Ring', 2],
        ['Arcane Signet', 2],
        ['Llanowar Elves', 3],
        ['Cultivate', 2],
        ['Mox Opal', 2],
        ['Fanatic of Rhonas', 2],
        ['Millikin', 2],
        ['Goblin Matron', 30],
        ['Lightning Bolt', 18],
      ]
    );
    const r = run(deck);
    expect(r.mana.average).toEqual(recorded.game.manaAverage);
    expect(r.landDrops.avgLandsInPlay).toEqual(recorded.game.lands);
  });
});

describe("a cost that taps another creature is credited by the deck's creatures", () => {
  it.each(['Springleaf Drum', 'Jaspera Sentinel', 'Saruli Caretaker'])(
    '%s: no mana alone, its full mana when a creature pays',
    (name) => {
      const m = mana(name);
      expect(m.ramp).toBeNull();
      expect(m.spend?.ramp).toMatchObject({ kind: 'source', units: [ANY_COLOR] });
      expect(m.spend?.needs?.filters.map((f) => f.kinds)).toEqual([KIND_BITS.creature]);
    }
  );

  it("the share is the deck's creature share, and the objective counts the same share", () => {
    const creatures = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Springleaf Drum', 1],
        ['Goblin Matron', 27],
        ['Lightning Bolt', 28],
      ]
    );
    const drum = mana('Springleaf Drum');
    // 27 Matrons and Krenko twice, of 56 spells and Krenko twice.
    expect(sourceShare(drum.spend!, creatures)).toBeCloseTo(29 / 58);
    expect(rampShare(drum, creatures)).toBe(sourceShare(drum.spend!, creatures));
  });

  it('the engine plays the drum between no mana and full mana in a half-creature deck', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Mountain', 36],
        ['Springleaf Drum', 8],
        ['Goblin Matron', 27],
        ['Lightning Bolt', 28],
      ]
    );
    const swap = (read: (c: ManaCard) => ManaCard): ManaDeck => ({
      commanders: deck.commanders,
      library: deck.library.map((c) => (c.name === 'Springleaf Drum' ? read(c) : c)),
    });
    const now = run(deck).mana.average[4];
    expect(now).toBeGreaterThan(run(swap(asBase)).mana.average[4]);
    expect(now).toBeLessThan(run(swap(withSpendableMana)).mana.average[4]);
  });
});

describe("a cost a goldfish can't count on makes no mana, in the sim and the objective", () => {
  it.each(['Cryptex', 'Molt Tender', 'Diamond Lion'])('%s', (name) => {
    const m = mana(name);
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [
        [name, 1],
        ['Goblin Matron', 30],
      ]
    );
    expect(m.ramp).toBeNull();
    expect(m.spend?.needs?.filters).toEqual([]);
    expect(sourceShare(m.spend!, deck)).toBe(0);
    expect(rampShare(m, deck)).toBe(0);
    // Its role label still reads ramp, so the objective is what has to agree.
    expect(m.sim.role).toBe('ramp');
  });

  it("keeps the free ability of a card with both (Thornvault Forager's one-mana tap, not its forage)", () => {
    const m = mana('Thornvault Forager');
    expect(m.ramp?.kind === 'source' && m.ramp.units.length).toBe(1);
    expect(m.spend?.ramp?.kind === 'source' && m.spend.ramp.units.length).toBe(2);
  });
});

describe("a commander's restricted mana is rolled like the library's", () => {
  const RB: ReadonlyArray<readonly [string, number]> = [
    ['Mountain', 18],
    ['Swamp', 18],
  ];
  const withCommander = (deck: ManaDeck, read: (c: ManaCard) => ManaCard): ManaDeck => ({
    commanders: deck.commanders.map(read),
    library: deck.library,
  });

  it('Rivaz among dragons makes its mana in nearly every game', () => {
    const deck = deckOf(['Rivaz of the Claw'], [...RB, ['Shivan Dragon', 63]]);
    expect(sourceShare(deck.commanders[0].spend!, deck)).toBeGreaterThan(0.95);
    const now = run(deck).mana.average[5];
    expect(now).toBeGreaterThan(run(withCommander(deck, asBase)).mana.average[5] + 1);
    expect(now).toBeLessThanOrEqual(run(withCommander(deck, withSpendableMana)).mana.average[5]);
  });

  it('Rivaz with no dragon to cast plays as a commander that makes nothing', () => {
    const deck = deckOf(['Rivaz of the Claw'], [...RB, ['Lightning Bolt', 63]]);
    expect(sourceShare(deck.commanders[0].spend!, deck)).toBe(0);
    expect(run(deck)).toEqual(run(withCommander(deck, asBase)));
  });

  it('Giada among angels plays as the full dork', () => {
    const deck = deckOf(
      ['Giada, Font of Hope'],
      [
        ['Plains', 36],
        ['Serra Angel', 63],
      ]
    );
    expect(run(deck)).toEqual(run(withCommander(deck, withSpendableMana)));
  });

  it('mana only for your commander is usable in every game with a commander (Jeweled Lotus)', () => {
    const lotus = mana('Jeweled Lotus');
    const withCmd = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Jeweled Lotus', 1],
        ['Lightning Bolt', 60],
      ]
    );
    const noCmd = deckOf(
      [],
      [
        ['Jeweled Lotus', 1],
        ['Lightning Bolt', 60],
      ]
    );
    expect(sourceShare(lotus.spend!, withCmd)).toBe(1);
    expect(sourceShare(lotus.spend!, noCmd)).toBe(0);
  });
});
