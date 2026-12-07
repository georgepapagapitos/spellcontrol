import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { classifyManaCard } from './classify';
import { simulateManaDeck } from './engine';
import { buildManaDeck } from './index';
import { parseSpendRestriction, rampShare, spendShare, withSpendableMana } from './spend';
import fixture from './__fixtures__/spend.fixture.json';
import cardsFixture from './__fixtures__/cards.fixture.json';
import { ANY_COLOR, MANA_C, MANA_R, type ManaCard, type ManaDeck } from './types';

const byName = new Map(
  (fixture.cards as unknown as ScryfallCard[]).map((c) => [c.name, c] as const)
);
const scry = (name: string): ScryfallCard => {
  const c = byName.get(name);
  if (!c) throw new Error(`no fixture card named ${name}`);
  return c;
};
const FIVE = ANY_COLOR;
const mana = (name: string, identity = FIVE): ManaCard => classifyManaCard(scry(name), identity);
const deckOf = (
  commanders: readonly string[],
  library: ReadonlyArray<readonly [string, number]>,
  identity = FIVE
): ManaDeck =>
  buildManaDeck(
    commanders.map((n) => mana(n, identity)),
    library.flatMap(([n, k]) => Array.from({ length: k }, () => mana(n, identity)))
  );

const GOBLINS: ReadonlyArray<readonly [string, number]> = [
  ['Goblin Matron', 1],
  ['Goblin Chieftain', 1],
  ['Skirk Prospector', 1],
  ['Lightning Bolt', 1],
  ['Shock', 1],
];

describe('restricted mana reads as no mana until a deck can spend it', () => {
  it('Myr Reservoir makes no mana unread, and two {C} for Myr spells', () => {
    const m = mana('Myr Reservoir');
    expect(m.ramp).toBeNull();
    expect(m.spend?.ramp).toMatchObject({ kind: 'source', units: [MANA_C, MANA_C] });
    expect(m.sim.role).toBe('ramp');
  });

  it.each([
    'Humble Naturalist',
    'Shaman of Forgotten Ways',
    'Vedalken Engineer',
    'Hydro-Channeler',
    'Pillar of Origins',
    'Smokebraider',
    'Throne of Eldraine',
    'Gnarlroot Trapper',
  ])('%s: its only mana is restricted, so it is no source without the deck', (name) => {
    const m = mana(name);
    expect(m.ramp).toBeNull();
    expect(m.spend?.ramp?.kind).toBe('source');
  });

  it('keeps the unrestricted ability of a card with both (Delighted Halfling)', () => {
    const m = mana('Delighted Halfling');
    expect(m.ramp).toMatchObject({ kind: 'source', units: [MANA_C] });
    const spendable = m.spend?.ramp;
    expect(spendable?.kind === 'source' && spendable.units[0] & ANY_COLOR).toBe(ANY_COLOR);
  });

  it("keeps a card whose restricted mana adds nothing the goldfish reads (Elementalist's Palette)", () => {
    // Its {C}-per-counter ability is restricted; its any-color tap is not.
    const m = mana("Elementalist's Palette");
    expect(m.spend).toBeUndefined();
    expect(m.ramp).toMatchObject({ kind: 'source' });
  });

  it('reads a restricted land as its unrestricted mana only', () => {
    expect(mana('Ancient Ziggurat').land?.units).toEqual([]);
    expect(mana('Ancient Ziggurat').spend?.land?.units).toEqual([ANY_COLOR]);
    expect(mana('Eldrazi Temple').land?.units).toEqual([MANA_C]);
    expect(mana('Eldrazi Temple').spend?.land?.units).toEqual([MANA_C, MANA_C]);
    expect(mana("Mishra's Workshop").land?.units).toEqual([]);
    expect(mana("Mishra's Workshop").spend?.land?.units).toEqual([MANA_C, MANA_C, MANA_C]);
  });

  it('reads a restricted ritual as no ritual (Geosurge)', () => {
    const m = mana('Geosurge');
    expect(m.ritual).toBeNull();
    expect(m.spend?.ritual).toEqual(new Array(7).fill(MANA_R));
  });

  it('reads an ability that needs a resource the goldfish does not track as no source', () => {
    expect(mana('Cryptex').ramp).toBeNull();
    expect(mana('Springleaf Drum').ramp).toBeNull();
  });
});

describe('unrestricted mana reads exactly as before', () => {
  it.each([
    ['Sol Ring', [MANA_C, MANA_C]],
    ['Mind Stone', [MANA_C]],
    ['Llanowar Elves', [16]],
    ['Arcane Signet', [ANY_COLOR]],
    ['Birds of Paradise', [ANY_COLOR]],
    ['Lotus Petal', [ANY_COLOR]],
  ])('%s', (name, units) => {
    const m = mana(name);
    expect(m.spend).toBeUndefined();
    expect(m.ramp).toMatchObject({ kind: 'source', units });
    expect(rampShare(m, deckOf(['Krenko, Mob Boss'], GOBLINS))).toBe(1);
  });

  it('keeps lands and rituals with no restriction (Command Tower, Gemstone Mine, Dark Ritual)', () => {
    expect(mana('Command Tower').spend).toBeUndefined();
    expect(mana('Gemstone Mine').land?.units).toEqual([ANY_COLOR]);
    expect(mana('Dark Ritual').ritual?.length).toBe(3);
  });

  it('a land whose restricted mana adds nothing over its {C} carries no restriction (Cavern of Souls)', () => {
    expect(mana('Cavern of Souls').spend).toBeUndefined();
    expect(mana('Unclaimed Territory').spend).toBeUndefined();
  });

  it('no card without a restriction sentence in the main fixture carries one', () => {
    for (const c of cardsFixture.cards as unknown as ScryfallCard[]) {
      const text = [c.oracle_text, ...(c.card_faces ?? []).map((f) => f.oracle_text)].join('\n');
      if (/mana only|can't be spent/i.test(text)) continue;
      expect(classifyManaCard(c, FIVE).spend, c.name).toBeUndefined();
    }
  });
});

describe('the share of the deck a restriction can pay for', () => {
  const share = (name: string, deck: ManaDeck): number =>
    spendShare(mana(name).spend!.restriction, deck);

  it('Myr Reservoir in a Krenko goblin deck pays for nothing', () => {
    const deck = deckOf(['Krenko, Mob Boss'], [...GOBLINS, ['Myr Reservoir', 1]]);
    expect(share('Myr Reservoir', deck)).toBe(0);
    expect(rampShare(mana('Myr Reservoir'), deck)).toBe(0);
  });

  it('Myr Reservoir among Myr pays for the Myr: 3 of 7 (the commander counts twice)', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Palladium Myr', 1],
        ['Iron Myr', 1],
        ['Myr Retriever', 1],
        ['Lightning Bolt', 1],
        ['Myr Reservoir', 1],
      ]
    );
    expect(share('Myr Reservoir', deck)).toBeCloseTo(3 / 7);
  });

  it('a creature-only dork in a creature deck: 6 of 8', () => {
    const deck = deckOf(['Krenko, Mob Boss'], [...GOBLINS, ['Humble Naturalist', 1]]);
    expect(share('Humble Naturalist', deck)).toBeCloseTo(6 / 8);
  });

  it('"of the chosen type" takes the deck\'s best type: Goblin, 5 of 8', () => {
    const deck = deckOf(['Krenko, Mob Boss'], [...GOBLINS, ['Pillar of Origins', 1]]);
    expect(share('Pillar of Origins', deck)).toBeCloseTo(5 / 8);
  });

  /** The restriction sentence in a card's real Oracle text, quoted grants included. */
  const restrictionIn = (name: string) => {
    const line = (scry(name).oracle_text ?? '')
      .toLowerCase()
      .split('\n')
      .find((l) => /mana only|can't be spent/.test(l));
    const r = line ? parseSpendRestriction(line) : null;
    if (!r) throw new Error(`${name} has no restriction`);
    return r;
  };

  it('instants and sorceries, artifacts, {X} costs, abilities only', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [
        ['Lightning Bolt', 1],
        ['Counterspell', 1],
        ['Opt', 1],
        ['Grizzly Bears', 1],
        ['Lightning Greaves', 1],
        ['Walking Ballista', 1],
        ['Mind Spring', 1],
        ['Sol Ring', 1],
      ]
    );
    // Ten weights: eight spells and the commander twice.
    expect(share('Hydro-Channeler', deck)).toBeCloseTo(4 / 10);
    // "This mana can't be spent to cast a nonartifact spell": artifacts only.
    expect(spendShare(restrictionIn('Battery Bearer'), deck)).toBeCloseTo(3 / 10);
    // "Spend this mana only on costs that contain {X}".
    expect(spendShare(restrictionIn("Elementalist's Palette"), deck)).toBeCloseTo(2 / 10);
    // "Spend this mana only to activate abilities": nothing the goldfish casts.
    expect(spendShare(restrictionIn('Cryptic Trilobite'), deck)).toBe(0);
  });

  it('legendary spells: the commander and nothing else in a goblin deck', () => {
    const deck = deckOf(['Krenko, Mob Boss'], GOBLINS);
    expect(share('Delighted Halfling', deck)).toBeCloseTo(2 / 7);
  });
});

describe('the engine credits restricted mana by its share', () => {
  const run = (deck: ManaDeck) => simulateManaDeck(deck, { games: 400, seed: 7 });
  const swapRead = (deck: ManaDeck, name: string, read: (c: ManaCard) => ManaCard): ManaDeck => ({
    commanders: deck.commanders,
    library: deck.library.map((c) => (c.name === name ? read(c) : c)),
  });
  const withoutSpend = (c: ManaCard): ManaCard => {
    const rest = { ...c };
    delete rest.spend;
    return rest;
  };
  const LANDS: readonly [string, number] = ['Mountain', 36];

  it('Myr Reservoir in a goblin deck plays as a rock that makes nothing', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [LANDS, ['Myr Reservoir', 8], ['Goblin Matron', 20], ['Lightning Bolt', 35]]
    );
    const now = run(deck);
    const noMana = run(swapRead(deck, 'Myr Reservoir', withoutSpend));
    const unrestricted = run(swapRead(deck, 'Myr Reservoir', withSpendableMana));
    expect(now.mana.average).toEqual(noMana.mana.average);
    expect(unrestricted.mana.average[4]).toBeGreaterThan(now.mana.average[4]);
  });

  // Humble Naturalist costs {1}{G}: its decks need Forests to cast it at all.
  const RG: ReadonlyArray<readonly [string, number]> = [
    ['Mountain', 18],
    ['Forest', 18],
  ];

  it('a creature-only dork in an all-creature deck plays as the dork it always was', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [...RG, ['Humble Naturalist', 8], ['Goblin Matron', 55]]
    );
    const now = run(deck).mana.average;
    expect(now).toEqual(run(swapRead(deck, 'Humble Naturalist', withSpendableMana)).mana.average);
    // And the dork does make mana here, so the equality is not vacuous.
    expect(now[4]).toBeGreaterThan(
      run(swapRead(deck, 'Humble Naturalist', withoutSpend)).mana.average[4]
    );
  });

  it('a half-creature deck credits the dork in part', () => {
    const deck = deckOf(
      ['Krenko, Mob Boss'],
      [...RG, ['Humble Naturalist', 8], ['Goblin Matron', 27], ['Lightning Bolt', 28]]
    );
    const now = run(deck).mana.average[4];
    expect(now).toBeGreaterThan(
      run(swapRead(deck, 'Humble Naturalist', withoutSpend)).mana.average[4]
    );
    expect(now).toBeLessThan(
      run(swapRead(deck, 'Humble Naturalist', withSpendableMana)).mana.average[4]
    );
  });

  it('a deck with no restricted mana plays the same games as before', () => {
    const deck = deckOf(['Krenko, Mob Boss'], [LANDS, ['Sol Ring', 4], ['Goblin Matron', 59]]);
    const plain = buildManaDeck(deck.commanders, deck.library.map(withoutSpend));
    expect(run(deck)).toEqual(run(plain));
  });
});
