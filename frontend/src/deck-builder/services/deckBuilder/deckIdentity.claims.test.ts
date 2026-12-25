/** "Plays as" and the engine sentence: nonland counts, and silence without the
 *  commander. */
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { Archetype } from '@/deck-builder/types';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { engineArchetype, engineSentence } from './deckIdentity';

const card = (name: string, type_line: string, oracle_text = ''): ScryfallCard =>
  ({ name, type_line, oracle_text, keywords: [], cmc: 2 }) as unknown as ScryfallCard;
const many = (n: number, name: string, type: string, text: string) =>
  Array.from({ length: n }, (_, i) => card(`${name} ${i}`, type, text));

const outlets = (n: number, type = 'Creature — Human') =>
  many(n, 'Outlet', type, 'Sacrifice a creature: Scry 1.');
const payoffs = (n: number) =>
  many(n, 'Payoff', 'Creature — Human', 'Whenever another creature dies, you gain 1 life.');
/** Lands that sacrifice creatures (Phyrexian Tower, High Market): outlets, not spells. */
const towers = (n: number) => many(n, 'Tower', 'Land', 'Sacrifice a creature: Add {B}{B}.');
const inIt = card(
  'Paid',
  'Legendary Creature — Human',
  'Whenever a creature you control dies, draw a card.'
);
const outside = card('Bystander', 'Legendary Creature — Human', 'Vigilance');

describe('the engine sentence', () => {
  const sentence = (cards: ScryfallCard[]) =>
    engineSentence(
      analyzeDeckSynergy(cards),
      cards.filter((c) => !c.type_line.includes('Land'))
    );

  it('counts no land', () => {
    const cards = [...outlets(8), ...payoffs(8), ...towers(4)];
    expect(sentence(cards)).toBe('16 of 16 spells build the Sacrifice / aristocrats engine.');
  });

  it('is silent when lands were what reached the bar', () => {
    expect(sentence([...outlets(4), ...payoffs(5), ...towers(8)])).toBeNull();
  });
});

describe('the archetype on Auto', () => {
  const deck = [...outlets(8), ...payoffs(8)];

  it('is named when the commander takes part', () => {
    expect(engineArchetype(deck, [inIt])).toBe(Archetype.ARISTOCRATS);
  });

  it('is not named off card counts alone', () => {
    expect(engineArchetype(deck, [outside])).toBeUndefined();
  });
});

describe('a Food commander and its sacrifices', () => {
  const ygra = card(
    'Ygra',
    'Legendary Creature — Elemental Cat',
    'Other creatures are Food artifacts. Whenever you sacrifice a Food, put a +1/+1 counter on Ygra.'
  );
  const deck = [...outlets(8), ...payoffs(8)];

  it('is not called aristocrats, in the heading or the sentence', () => {
    expect(engineArchetype(deck, [ygra])).toBeUndefined();
    expect(engineSentence(analyzeDeckSynergy(deck), deck, undefined, [ygra]) ?? '').not.toContain(
      'aristocrats'
    );
  });
});

describe('analyzeDeckSynergy', () => {
  it('reads one list once, however many places ask', () => {
    const deck = [...outlets(3), ...payoffs(3)];
    expect(analyzeDeckSynergy([...deck])).toBe(analyzeDeckSynergy([...deck]));
  });
});
