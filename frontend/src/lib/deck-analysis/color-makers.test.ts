/**
 * "Nothing in the deck makes blue mana" was printed over filters, rocks,
 * one-shots, Treasure makers and lands-are-every-type cards. Real oracle text.
 */
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import fixture from '@/test-fixtures/color-makers.json';
import raw from '@/test-fixtures/verdict-decks.json';
import { buildManaData } from './build-mana-data';
import { analyzeCastability } from './castability';
import { couldMakeColor } from './color-makers';
import { buildValidationChecklist } from '@/deck-builder/services/deckBuilder/validationChecklist';

const CARDS = fixture as unknown as Record<string, ScryfallCard>;
/** As an old saved deck holds it: no `produced_mana`. */
const bare = (name: string) => ({ ...CARDS[name], produced_mana: undefined }) as ScryfallCard;

const MAKERS = [
  'Prophetic Prism',
  'Dryad of the Ilysian Grove',
  'Prismatic Omen',
  'Lotus Petal',
  'Springleaf Drum',
  'Phyrexian Altar',
  'Chromatic Sphere',
  'Chrome Mox',
  'Mox Diamond',
  'Cascading Cataracts',
  'Pitiless Plunderer',
  'Chromatic Orrery',
  'Command Tower',
];

describe('a card that could make blue', () => {
  it.each(MAKERS)('%s', (name) => {
    expect(couldMakeColor(CARDS[name], 'U')).toBe(true);
    expect(couldMakeColor(bare(name), 'U')).toBe(true);
  });

  it.each(['Sol Ring', 'Llanowar Elves', 'Mind Stone', 'Counterspell', 'Cultivate'])(
    '%s cannot',
    (name) => {
      expect(couldMakeColor(CARDS[name], 'U')).toBe(false);
    }
  );

  // No reminder text to fall back on: the token's name is the whole evidence.
  it.each(['Create two Treasure tokens.', 'Create a Gold token.'])('"%s"', (oracle_text) => {
    const maker = { name: 'Maker', type_line: 'Sorcery', oracle_text } as ScryfallCard;
    expect(couldMakeColor(maker, 'U')).toBe(true);
  });

  it('says nothing while a card has no text to read', () => {
    const unread = { name: 'Unread', type_line: 'Artifact' } as ScryfallCard;
    expect(analyzeCastability([], [CARDS.Counterspell, unread]).unsourced).toBeUndefined();
  });

  it('reads a land-type changer and a basic by their type', () => {
    expect(couldMakeColor(bare('Urborg, Tomb of Yawgmoth'), 'B')).toBe(true);
    expect(couldMakeColor(bare('Yavimaya, Cradle of Growth'), 'G')).toBe(true);
    expect(couldMakeColor(bare('Island'), 'U')).toBe(true);
  });
});

describe('the unsourced colors line', () => {
  const counterspell = CARDS.Counterspell;
  const wastes = {
    name: 'Wastes',
    type_line: 'Basic Land',
    oracle_text: '{T}: Add {C}.',
    produced_mana: ['C'],
    cmc: 0,
  } as unknown as ScryfallCard;
  const rest = (extra: ScryfallCard[]) => [
    counterspell,
    ...extra,
    ...Array.from({ length: 20 }, () => CARDS['Sol Ring']),
    ...Array.from({ length: 20 }, () => wastes),
  ];

  it('speaks when nothing could make the color', () => {
    expect(analyzeCastability([], rest([])).unsourced).toEqual(['U']);
  });

  // Deck rows saved from offline data have no text field on a vanilla creature.
  it('still answers for a real card with no rules text', () => {
    const vanilla = {
      name: 'Centaur Courser',
      type_line: 'Creature — Centaur Warrior',
      oracle_id: 'a3c4f5d2',
      mana_cost: '{3}',
    } as ScryfallCard;
    expect(analyzeCastability([], rest([vanilla])).unsourced).toEqual(['U']);
  });

  it.each(MAKERS)('is silent with %s in the deck', (name) => {
    expect(analyzeCastability([], rest([CARDS[name]])).unsourced).toEqual([]);
  });

  it('never disagrees with the source count the Color panel shows', () => {
    const all = raw.cards as unknown as Record<string, ScryfallCard>;
    for (const deck of raw.decks) {
      const commanders = deck.commanders.map((n) => all[n]);
      const library = deck.cards.map((n) => all[n]);
      const { manaProduction } = buildManaData(
        [...commanders, ...library],
        commanders[0],
        commanders[1]
      );
      for (const color of analyzeCastability(commanders, library, 50).unsourced ?? []) {
        expect(`${deck.id} ${color} ${manaProduction.counts[color]}`).toBe(`${deck.id} ${color} 0`);
      }
    }
  });
});

describe('a color only the unscored spells want', () => {
  const delve = (name: string, mana_cost: string) =>
    ({
      name,
      mana_cost,
      cmc: 8,
      type_line: 'Sorcery',
      oracle_text: 'Delve\nDraw three cards.',
      keywords: ['Delve'],
    }) as unknown as ScryfallCard;
  const mountain = {
    name: 'Mountain',
    type_line: 'Basic Land \u2014 Mountain',
    oracle_text: '({T}: Add {R}.)',
    produced_mana: ['R'],
    cmc: 0,
  } as unknown as ScryfallCard;
  const deck = [
    delve('Treasure Cruise', '{7}{U}'),
    delve('Dig Through Time', '{6}{U}{U}'),
    ...Array.from({ length: 60 }, () => mountain),
  ];

  it('still fails the colors check when nothing makes it', () => {
    const report = analyzeCastability([], deck);
    expect(report.measured).toBe(0);
    expect(report.unsourced).toEqual(['U']);
    const checks = buildValidationChecklist({ cards: deck, unsourcedColors: ['blue'] }).checks;
    expect(checks.find((c) => c.id === 'colors')?.status).toBe('fail');
  });
});
