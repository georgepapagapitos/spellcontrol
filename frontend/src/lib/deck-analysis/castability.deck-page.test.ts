import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { analyzeCastability, candidateShortfalls, castabilityKey } from './castability';
import { unjudgedCost } from './unjudged-cost';

const printed = (name: string, typeLine: string, extra: Partial<ScryfallCard> = {}) =>
  ({
    name,
    type_line: typeLine,
    cmc: 0,
    color_identity: ['B'],
    keywords: [],
    oracle_text: '',
    ...extra,
  }) as ScryfallCard;

const creature = (name: string, cost: string, cmc: number, extra: Partial<ScryfallCard> = {}) =>
  printed(name, 'Creature — Vampire', { mana_cost: cost, cmc, ...extra });

const COURTYARD = printed('Secluded Courtyard', 'Land', {
  oracle_text:
    'As this land enters, choose a creature type.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type or activate an ability of a creature source of the chosen type.',
  produced_mana: ['B', 'C', 'G', 'R', 'U', 'W'],
});
const COMMANDER = printed('Vampire Chief', 'Legendary Creature — Vampire', {
  mana_cost: '{B}',
  cmc: 1,
});

// Unclaimed by any other land: the Courtyard is the deck's only black source.
const DECK = [
  ...Array.from({ length: 40 }, () => COURTYARD),
  ...Array.from({ length: 30 }, () => creature('Black Vampire', '{1}{B}', 2)),
  printed('Black Charm', 'Instant', { mana_cost: '{1}{B}', cmc: 2 }),
  creature('Hungry Hydra', '{X}{B}{B}', 2),
  creature('Convoking Bat', '{4}{B}', 5, { keywords: ['Convoke'] }),
  ...Array.from({ length: 26 }, () => printed('Blank', 'Artifact', { mana_cost: '{15}', cmc: 15 })),
];

describe('the deck page’s castability', () => {
  const report = analyzeCastability([COMMANDER], DECK, 500);
  const listed = [...report.under, ...report.atBar].map((r) => r.name);

  it('pays a chosen-type creature from a type land, and no other spell', () => {
    expect(listed).not.toContain('Black Vampire');
    expect(report.under.map((r) => r.name)).toContain('Black Charm');
  });

  it('leaves out, and counts, spells whose cost varies', () => {
    expect(listed).not.toContain('Hungry Hydra');
    expect(listed).not.toContain('Convoking Bat');
    expect(report.leftOut).toBe(2);
    // Commander, 30 Vampires as one row, the Charm and the 15-drop blank is unmeasured.
    expect(report.measured).toBe(3);
    // 30 Vampires at 1 and one Charm at 0, per copy.
    expect(report.average).toBeGreaterThan(0.95);
    expect(report.average).toBeLessThan(0.98);
  });

  it('reads an add candidate with the lands it can use', async () => {
    const out = await candidateShortfalls(
      [COMMANDER],
      DECK,
      [
        creature('New Vampire', '{B}{B}', 2),
        printed('New Charm', 'Instant', { mana_cost: '{B}{B}', cmc: 2 }),
        printed('X Charm', 'Instant', { mana_cost: '{X}{B}', cmc: 1 }),
      ],
      () => false,
      500
    );
    expect([...(out as Map<string, unknown>).keys()]).toEqual(['New Charm']);
  });
});

describe('spells left out', () => {
  const MOUNTAIN = printed('Mountain', 'Basic Land — Mountain', {
    oracle_text: '({T}: Add {R}.)',
    produced_mana: ['R'],
    color_identity: ['R'],
  });
  const spell = (name: string, cost: string, cmc: number, keywords: string[] = []) =>
    printed(name, 'Instant', { mana_cost: cost, cmc, keywords });

  it('still count their color pips: two delve spells and no blue source is a blue problem', () => {
    const report = analyzeCastability(
      [creature('Red Chief', '{R}', 1)],
      [
        ...Array.from({ length: 45 }, () => MOUNTAIN),
        spell('Treasure Cruise', '{7}{U}', 8, ['Delve']),
        spell('Dig Through Time', '{6}{U}{U}', 8, ['Delve']),
        ...Array.from({ length: 52 }, () => creature('Red Bat', '{R}', 1)),
      ],
      500
    );
    expect(report.leftOut).toBe(2);
    expect(report.under).toEqual([]);
    expect(report.starved).toEqual(['U']);
  });

  it('are only the ones with no fixed cost: the rest are scored as printed', () => {
    const report = analyzeCastability(
      [creature('Red Chief', '{R}', 1)],
      [
        ...Array.from({ length: 45 }, () => MOUNTAIN),
        spell('Force of Will', '{3}{U}{U}', 5),
        spell('Mulldrifter', '{4}{U}', 5, ['Evoke']),
      ],
      500
    );
    expect(report.leftOut).toBe(0);
    expect(report.under.map((r) => r.name).sort()).toEqual(['Force of Will', 'Mulldrifter']);
  });
});

describe('castabilityKey', () => {
  it('changes with anything the simulation reads, and not with the order', () => {
    const a = creature('Bat', '{B}', 1);
    const b = creature('Rat', '{B}', 1);
    const key = castabilityKey([], [a, b]);
    expect(castabilityKey([], [b, a])).toBe(key);
    for (const changed of [
      { ...b, oracle_text: 'Flying' },
      { ...b, type_line: 'Creature — Rat' },
      { ...b, keywords: ['Devoid'] },
    ]) {
      expect(castabilityKey([], [a, changed])).not.toBe(key);
    }
  });
});

describe('unjudgedCost', () => {
  const card = (mana_cost: string, keywords: string[], oracle_text: string) =>
    ({ name: 'x', mana_cost, keywords, oracle_text }) as never;

  it.each([
    ['{X}{R}', [], '', true],
    ['{4}{U}', ['Convoke'], '', true],
    ['{6}{B}{B}', ['Delve'], '', true],
    ['{3}{U}{U}', ['Improvise'], '', true],
    ['{12}{U}{U}', ['Affinity'], '', true],
    // The Great Henge and Blasphemous Act shrink with the board.
    [
      '{7}{G}{G}',
      [],
      'This spell costs {X} less to cast, where X is the greatest power among creatures you control.',
      true,
    ],
    ['{8}{R}', [], 'This spell costs {1} less to cast for each creature on the battlefield.', true],
    ['', ['Suspend'], '', true],
    // Another way to cast it leaves the printed cost to score.
    ['{4}{U}', ['Evoke'], '', false],
    ['{3}{U}', ['Ninjutsu'], '', false],
    ['{3}{U}{U}', ['Miracle'], '', false],
    ['{8}', ['Emerge'], '', false],
    ['{1}{G}', ['Suspend'], '', false],
    [
      '{3}{U}{U}',
      [],
      "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost.",
      false,
    ],
    [
      '{2}{U}',
      [],
      'If you control a commander, you may cast this spell without paying its mana cost.',
      false,
    ],
    ['{2}{G}', [], 'Draw a card.', false],
  ])('%s %s %s', (cost, keywords, text, expected) => {
    expect(unjudgedCost(card(cost, keywords, text))).toBe(expected);
  });
});
