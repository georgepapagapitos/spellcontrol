import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { analyzeCastability, candidateShortfalls } from './castability';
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

  it('reads an add candidate with the lands it can use', () => {
    const out = candidateShortfalls(
      [COMMANDER],
      DECK,
      [
        creature('New Vampire', '{B}{B}', 2),
        printed('New Charm', 'Instant', { mana_cost: '{B}{B}', cmc: 2 }),
        printed('X Charm', 'Instant', { mana_cost: '{X}{B}', cmc: 1 }),
      ],
      500
    );
    expect([...out.keys()]).toEqual(['New Charm']);
  });
});

describe('unjudgedCost', () => {
  it.each([
    ['{X}{R}', [], '', true],
    ['{4}{U}', ['Convoke'], '', true],
    ['{6}{B}{B}', ['Delve'], '', true],
    [
      '{2}{U}',
      [],
      'If you control a commander, you may cast this spell without paying its mana cost.',
      true,
    ],
    [
      '{3}{U}{U}',
      [],
      "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost.",
      true,
    ],
    [
      '{10}{G}{G}',
      [],
      'This spell costs {X} less to cast, where X is the total power of creatures you control.',
      false,
    ],
    ['{8}{R}', [], 'This spell costs {1} less to cast for each creature on the battlefield.', true],
    [
      '{1}{R}',
      [],
      'Plot {1}{R} (You may pay {1}{R} and exile this card from your hand. Cast it as a sorcery on a later turn without paying its mana cost.)',
      false,
    ],
    ['{2}{G}', [], 'Draw a card.', false],
    // Bolas's Citadel pays for other spells with life, not for itself.
    [
      '{3}{B}{B}{B}',
      [],
      'If you cast a spell this way, pay life equal to its mana value rather than pay its mana cost.',
      false,
    ],
  ])('%s %s %s', (mana_cost, keywords, oracle_text, expected) => {
    expect(unjudgedCost({ name: 'x', mana_cost, keywords, oracle_text } as never)).toBe(expected);
  });
});
