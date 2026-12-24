/**
 * E1218: "short" needed a deck average under 75%, so a color the deck could not
 * cast at all went unflagged behind the other color's cards.
 */
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { REAL_DECKS } from './audit-decks.fixture';
import { analyzeCastability, shortColorSymbols } from './castability';

const card = (name: string, type_line: string, mana_cost: string, over: object = {}) =>
  ({
    name,
    type_line,
    mana_cost,
    cmc: (mana_cost.match(/\{/g)?.length ?? 0) + (Number(/\d+/.exec(mana_cost)?.[0] ?? 1) - 1),
    oracle_text: '',
    color_identity: [],
    ...over,
  }) as unknown as ScryfallCard;
const land = (name: string, color: string) =>
  card(name, `Basic Land — ${name}`, '', { cmc: 0, produced_mana: [color] });
const spells = (color: string, n: number) =>
  Array.from({ length: n }, (_, i) =>
    card(`${color} spell ${i}`, 'Creature', ['', '{1}', '{2}', '{3}'][i % 4] + `{${color}}`, {
      cmc: (i % 4) + 1,
    })
  );
const times = (c: ScryfallCard, n: number) => Array.from({ length: n }, () => c);
const commander = card('Boss', 'Legendary Creature', '{2}{R}{R}', {
  cmc: 4,
  color_identity: ['U', 'R'],
});

describe('a color the deck cannot cast', () => {
  it.each([
    [1, 0],
    [6, 0],
    [10, 2],
    [12, 4],
  ])('is short: %i blue cards on %i Islands', (blue, islands) => {
    const library = [
      ...spells('U', blue),
      ...spells('R', 62 - blue),
      ...times(land('Island', 'U'), islands),
      ...times(land('Mountain', 'R'), 37 - islands),
    ];
    const report = analyzeCastability([commander], library);
    expect([...shortColorSymbols(report)]).toEqual(['U']);
  });

  it('is not short for one hard card, unless nothing makes the color', () => {
    const hard = card('Triple', 'Creature', '{U}{U}{U}', { cmc: 3 });
    const deck = (islands: number) => [
      hard,
      ...spells('R', 61),
      ...times(land('Island', 'U'), islands),
      ...times(land('Mountain', 'R'), 37 - islands),
    ];
    expect(analyzeCastability([commander], deck(6)).starved).toEqual([]);
    expect(analyzeCastability([commander], deck(6)).unsourced).toEqual([]);
    expect(analyzeCastability([commander], deck(0)).starved).toEqual(['U']);
    expect(analyzeCastability([commander], deck(0)).unsourced).toEqual(['U']);
  });

  it('flags none of the real decks', () => {
    const flagged = REAL_DECKS.flatMap((d) => {
      const short = [...shortColorSymbols(analyzeCastability(d.commanders, d.library))];
      return short.length ? [`${d.id} ${short.join('')}`] : [];
    });
    expect(flagged).toEqual([]);
  });
});
