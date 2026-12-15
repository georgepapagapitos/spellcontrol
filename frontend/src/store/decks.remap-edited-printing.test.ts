/**
 * Pin: after Edit printing changes one copy of a stack, the boot remap binds
 * that slot to a free copy of the slot's OWN printing, never back to the
 * old-printing copy the edit let go of (which is free, and cheaper and
 * nonfoil, so the name-only fallback would rank it first).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setApplyingServer } from '@/lib/sync/applying-server';
import type { EnrichedCard } from '../types';
import type { ScryfallCard } from '@/deck-builder/types';
import { useDecksStore, type Deck, type DeckCard } from './decks';

vi.mock('@/lib/sync', () => ({ persistDecksState: vi.fn().mockResolvedValue(undefined) }));

const FRA = { name: 'Mountain', id: 'm-fra', set: 'fra', collector_number: '288' } as ScryfallCard;
const SLD = { name: 'Mountain', id: 'm-sld', set: 'sld', collector_number: '2757' } as ScryfallCard;
const copy = (copyId: string, scryfallId: string, finish = 'nonfoil', price = 0.1) =>
  ({
    copyId,
    name: 'Mountain',
    scryfallId,
    finish,
    foil: finish !== 'nonfoil',
    purchasePrice: price,
  }) as EnrichedCard;
const slot = (slotId: string, card: ScryfallCard, allocatedCopyId: string | null): DeckCard =>
  ({ slotId, card, allocatedCopyId }) as DeckCard;
const deck = (cards: DeckCard[]): Deck =>
  ({
    id: 'd1',
    name: 'Krenko',
    source: 'manual',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards,
    sideboard: [],
    considering: [],
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
  }) as unknown as Deck;

const collection = [
  copy('fra-1', 'm-fra'),
  copy('fra-released', 'm-fra', 'nonfoil', 0.01),
  copy('sld-1', 'm-sld', 'foil', 3),
];
const bindingOf = (slotId: string) =>
  useDecksStore.getState().decks[0].cards.find((c) => c.slotId === slotId)!.allocatedCopyId;

describe('remapAllocations after a one-copy printing edit', () => {
  beforeEach(() => setApplyingServer(false));

  it('binds the edited slot to its own printing, not the copy it gave up', () => {
    useDecksStore.setState({
      decks: [deck([slot('a', FRA, 'fra-1'), slot('b', SLD, null)])],
      hydrated: true,
    });
    useDecksStore.getState().remapAllocations(collection, []);
    expect(bindingOf('a')).toBe('fra-1');
    expect(bindingOf('b')).toBe('sld-1');
  });

  it('moves a slot still holding the old-printing copy onto a free copy of its printing', () => {
    useDecksStore.setState({
      decks: [deck([slot('a', FRA, 'fra-1'), slot('b', SLD, 'fra-released')])],
      hydrated: true,
    });
    useDecksStore.getState().remapAllocations(collection, []);
    expect(bindingOf('b')).toBe('sld-1');
  });
});
