import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { computeLandUpgrades } from './landUpgrades';

// Real Scryfall oracle text. A color the outgoing land can fetch is no gain.
const land = (
  name: string,
  oracle_text: string,
  produced_mana: string[] = [],
  color_identity: string[] = produced_mana,
  type_line = 'Land'
) => ({ name, type_line, oracle_text, produced_mana, color_identity, cmc: 0 }) as ScryfallCard;

const TOWER = land(
  'Command Tower',
  "{T}: Add one mana of any color in your commander's color identity.",
  ['W', 'U', 'B', 'R', 'G'],
  []
);
const OUTGOING = [
  land(
    'Terramorphic Expanse',
    '{T}, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'
  ),
  land(
    'Myriad Landscape',
    'This land enters tapped.\n{T}: Add {C}.\n{2}, {T}, Sacrifice this land: Search your library for up to two basic land cards that share a land type, put them onto the battlefield tapped, then shuffle.',
    ['C'],
    []
  ),
  land(
    'Ash Barrens',
    '{T}: Add {C}.\nBasic landcycling {1} ({1}, Discard this card: Search your library for a basic land card, reveal it, put it into your hand, then shuffle.)',
    ['C'],
    []
  ),
];

describe('computeLandUpgrades says what a swap really gains', () => {
  it.each(OUTGOING.map((c) => [c.name, c] as const))('%s: no color gain', (_, out) => {
    const spells = [
      {
        name: 'Terminate',
        type_line: 'Instant',
        oracle_text: 'Destroy target creature. It can’t be regenerated.',
        mana_cost: '{B}{R}',
        color_identity: ['B', 'R'],
        cmc: 2,
      } as ScryfallCard,
    ];
    const moves = computeLandUpgrades([out, ...spells], new Set(['B', 'R']), [TOWER]);
    expect(moves).toHaveLength(1);
    expect(moves[0].addsColors).toEqual([]);
    expect(moves[0].fixesShortColors).toEqual([]);
  });
});
