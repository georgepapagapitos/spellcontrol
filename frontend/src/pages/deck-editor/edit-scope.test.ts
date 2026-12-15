/**
 * Which copies an Edit printing changes. A printing sub-row edits one copy
 * by default; a uniform stack edits them all but can split one off; a mixed
 * stack edits them all and says so, rather than silently picking a slot.
 */
import { describe, it, expect } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck, DeckCard } from '@/store/decks';
import { editScopeOf } from './edit-scope';

const card = (id: string, set: string, cn: string) =>
  ({ id, name: 'Mountain', set, collector_number: cn }) as ScryfallCard;
const DMU = card('m-dmu', 'dmu', '263');
const FDN = card('m-fdn', 'fdn', '279');
const slot = (
  slotId: string,
  c: ScryfallCard,
  copy: string | null = null,
  flags: Partial<DeckCard> = {}
): DeckCard => ({ slotId, card: c, allocatedCopyId: copy, ...flags }) as DeckCard;
// The owned copies these slots may be bound to: id -> printing and finish.
const owned: Record<string, { scryfallId: string; finish: string }> = {
  'foil-dmu': { scryfallId: 'm-dmu', finish: 'foil' },
  'foil-dmu-2': { scryfallId: 'm-dmu', finish: 'foil' },
  'nf-dmu': { scryfallId: 'm-dmu', finish: 'nonfoil' },
};
const copyOf = (id: string) => owned[id];
const deckOf = (cards: DeckCard[], sideboard: DeckCard[] = []): Deck =>
  ({ id: 'd', cards, sideboard, considering: [] }) as unknown as Deck;

describe('editScopeOf', () => {
  const mixed = deckOf([
    slot('a', DMU, 'copy-a'),
    slot('b', DMU),
    slot('c', FDN),
    slot('d', FDN),
    slot('e', FDN),
  ]);

  it('from a printing sub-row: one copy (an unbound one), that printing, or the stack', () => {
    const scope = editScopeOf(mixed, { slotId: 'a', card: DMU, from: 'printing' })!;
    expect(scope.initial).toBe('one');
    expect(scope.options.map((o) => [o.value, o.label, o.slotIds])).toEqual([
      ['one', 'One copy', ['b']],
      ['printing', 'All 2 of this printing', ['a', 'b']],
      ['all', 'All 5 copies', ['a', 'b', 'c', 'd', 'e']],
    ]);
  });

  it('a printing with one copy offers "This copy" and the stack', () => {
    const deck = deckOf([slot('a', DMU), slot('c', FDN), slot('d', FDN)]);
    const scope = editScopeOf(deck, { slotId: 'a', card: DMU, from: 'printing' })!;
    expect(scope.options.map((o) => o.label)).toEqual(['This copy', 'All 3 copies']);
  });

  it('a uniform stack edits every copy by default and can split one off', () => {
    const deck = deckOf([slot('a', DMU, 'copy-a'), slot('b', DMU), slot('c', DMU)]);
    const scope = editScopeOf(deck, { slotId: 'a', card: DMU })!;
    expect(scope.initial).toBe('all');
    expect(scope.options.map((o) => [o.label, o.slotIds])).toEqual([
      ['All 3 copies', ['a', 'b', 'c']],
      ['One copy', ['b']],
    ]);
  });

  it('a mixed stack edits every copy and says so, never one picked silently', () => {
    const scope = editScopeOf(mixed, { slotId: 'a', card: DMU })!;
    expect(scope.options.map((o) => o.value)).toEqual(['all']);
    expect(scope.note).toBe('Changes all 5 copies. To change one printing, open the stack.');
  });

  it('stays in the zone of the slot: a sideboard edit is the sideboard stack', () => {
    const deck = deckOf([slot('a', DMU)], [slot('s1', DMU), slot('s2', FDN)]);
    const scope = editScopeOf(deck, { slotId: 's2', card: FDN, from: 'printing' })!;
    expect(scope.options.map((o) => o.slotIds)).toEqual([['s2'], ['s1', 's2']]);
  });

  it('"One copy" spends a missing copy, then a nonfoil one, before a released or proxy slot', () => {
    const deck = deckOf([
      slot('r', DMU, null, { released: true }),
      slot('p', DMU, null, { proxy: true }),
      slot('n', DMU, 'nf-dmu'),
    ]);
    const scope = editScopeOf(deck, { slotId: 'r', card: DMU }, copyOf)!;
    expect(scope.options.find((o) => o.value === 'one')!.slotIds).toEqual(['n']);
    const withMissing = deckOf([...deck.cards, slot('m', DMU)]);
    const scope2 = editScopeOf(withMissing, { slotId: 'r', card: DMU }, copyOf)!;
    expect(scope2.options.find((o) => o.value === 'one')!.slotIds).toEqual(['m']);
  });

  it('a foil copy of a printing is its own line, and "One copy" leaves it alone', () => {
    const deck = deckOf([
      slot('f', DMU, 'foil-dmu'),
      slot('r', DMU, null, { released: true }),
      slot('n', DMU, 'nf-dmu'),
    ]);
    const fromNonfoil = editScopeOf(deck, { slotId: 'n', card: DMU, from: 'printing' }, copyOf)!;
    expect(fromNonfoil.options.map((o) => [o.label, o.slotIds])).toEqual([
      ['One copy', ['n']],
      ['All 2 of this printing', ['r', 'n']],
      ['All 3 copies', ['f', 'r', 'n']],
    ]);
    const fromFoil = editScopeOf(deck, { slotId: 'f', card: DMU, from: 'printing' }, copyOf)!;
    expect(fromFoil.options.map((o) => o.label)).toEqual(['This copy', 'All 3 copies']);
    // The stack row sees two lines, so it edits all three and says so.
    expect(editScopeOf(deck, { slotId: 'f', card: DMU }, copyOf)!.note).toMatch(/^Changes all 3/);
  });
});
