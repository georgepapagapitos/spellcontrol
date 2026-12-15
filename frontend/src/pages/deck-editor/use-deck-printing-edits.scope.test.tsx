// @vitest-environment happy-dom
/**
 * "In my deck if i have 5 mountains with 5 different printings... how do i
 * edit 1 of 5 mountains printing???" (2026-12-14). Edit printing changed
 * every same-name slot; it now changes the copies the dialog's scope names,
 * defaulting to one copy from a printing sub-row, and a sideboard slot takes
 * a printing the same way a mainboard slot does.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import { useDecksStore, type Deck, type DeckCard } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import { useToastsStore } from '@/store/toasts';
import { setApplyingServer } from '@/lib/sync/applying-server';
import { partialEditMessage, useDeckPrintingEdits } from './use-deck-printing-edits';

vi.mock('@/lib/sync', () => ({
  persistDecksState: vi.fn().mockResolvedValue(undefined),
  persistCubesState: vi.fn().mockResolvedValue(undefined),
}));

const print = (id: string, set: string, cn: string) =>
  ({
    id,
    name: 'Mountain',
    set,
    collector_number: cn,
    color_identity: [],
  }) as unknown as ScryfallCard;
const DMU = print('m-dmu', 'dmu', '263');
const FDN = print('m-fdn', 'fdn', '279');
const copy = (copyId: string, scryfallId: string) =>
  ({ copyId, name: 'Mountain', scryfallId, finish: 'nonfoil' }) as EnrichedCard;
const slot = (
  slotId: string,
  card: ScryfallCard,
  allocatedCopyId: string | null = null,
  flags: Partial<DeckCard> = {}
) => ({ slotId, card, allocatedCopyId, ...flags }) as DeckCard;

const makeDeck = (over: Partial<Deck>): Deck =>
  ({
    id: 'd1',
    name: 'Mono Red',
    source: 'manual',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    cards: [],
    sideboard: [],
    considering: [],
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
    ...over,
  }) as Deck;

const current = () => useDecksStore.getState().decks[0];
const hook = (cards: EnrichedCard[], executeReallocation = vi.fn()) =>
  renderHook(() =>
    useDeckPrintingEdits({
      deck: current(),
      collectionCards: cards,
      executeReallocation,
      applyDonorOutcome: vi.fn(),
    })
  );

beforeEach(() => {
  setApplyingServer(false);
  useCubeStore.setState({ saved: [] });
  useToastsStore.setState({ toasts: [] });
});

describe('Edit printing scope', () => {
  it('from a printing sub-row changes one copy, an unbound one, and says how much', () => {
    useDecksStore.setState({
      decks: [makeDeck({ cards: [slot('a', DMU, 'my-dmu'), slot('b', DMU), slot('c', DMU)] })],
    });
    const { result, rerender } = hook([copy('my-dmu', 'm-dmu'), copy('my-fdn', 'm-fdn')]);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU, from: 'printing' }));
    rerender();
    expect(result.current.editScopeValue).toBe('one');
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    const ids = current().cards.map((c) => [c.slotId, c.card.id, c.allocatedCopyId]);
    expect(ids).toEqual([
      ['a', 'm-dmu', 'my-dmu'],
      ['b', 'm-fdn', 'my-fdn'],
      ['c', 'm-dmu', null],
    ]);
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toContain(
      'Changed 1 of 3 Mountain to FDN #279'
    );
  });

  it('widened to the stack, changes every copy', () => {
    useDecksStore.setState({ decks: [makeDeck({ cards: [slot('a', DMU), slot('b', FDN)] })] });
    const { result, rerender } = hook([]);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU, from: 'printing' }));
    rerender();
    act(() => result.current.setEditScopeValue('all'));
    rerender();
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    expect(current().cards.map((c) => c.card.id)).toEqual(['m-fdn', 'm-fdn']);
  });

  it('splits one copy off a uniform stack when asked', () => {
    useDecksStore.setState({
      decks: [makeDeck({ cards: [slot('a', DMU), slot('b', DMU), slot('c', DMU)] })],
    });
    const { result, rerender } = hook([]);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU }));
    rerender();
    expect(result.current.editScopeValue).toBe('all');
    act(() => result.current.setEditScopeValue('one'));
    rerender();
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    expect(current().cards.filter((c) => c.card.id === 'm-fdn')).toHaveLength(1);
  });

  it('changes a sideboard slot (it was a silent no-op outside the mainboard)', () => {
    useDecksStore.setState({
      decks: [makeDeck({ cards: [slot('a', DMU)], sideboard: [slot('s1', DMU)] })],
    });
    const { result, rerender } = hook([]);
    act(() => result.current.setEditingSlot({ slotId: 's1', card: DMU, from: 'printing' }));
    rerender();
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    expect(current().sideboard[0].card.id).toBe('m-fdn');
    expect(current().cards[0].card.id).toBe('m-dmu');
  });

  it('keeps a proxy or released slot as it is: it takes the printing, no copy, flag kept', () => {
    useDecksStore.setState({
      decks: [
        makeDeck({
          cards: [slot('p', DMU, null, { proxy: true }), slot('r', DMU, null, { released: true })],
        }),
      ],
    });
    const { result, rerender } = hook([copy('f1', 'm-fdn'), copy('f2', 'm-fdn')]);
    act(() => result.current.setEditingSlot({ slotId: 'p', card: DMU }));
    rerender();
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    const [p, r] = current().cards;
    expect([p.card.id, p.allocatedCopyId, p.proxy]).toEqual(['m-fdn', null, true]);
    expect([r.card.id, r.allocatedCopyId, r.released]).toEqual(['m-fdn', null, true]);
  });

  it('a pulled-in copy still changes every copy the dialog named', () => {
    useDecksStore.setState({
      decks: [
        makeDeck({ cards: [slot('a', DMU), slot('b', DMU), slot('c', DMU)] }),
        makeDeck({ id: 'd2', name: 'Other', cards: [slot('x', FDN, 'my-fdn')] }),
      ],
    });
    const executeReallocation = vi.fn();
    const { result, rerender } = hook([copy('my-fdn', 'm-fdn')], executeReallocation);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU }));
    rerender();
    expect(result.current.editScopeValue).toBe('all');
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    rerender();
    expect(result.current.movePrompt).not.toBeNull();
    act(() => result.current.handleMovePrintingConfirm('move'));
    expect(executeReallocation).toHaveBeenCalledTimes(1);
    act(() => executeReallocation.mock.calls[0][0].recipientApply());
    expect(current().cards.map((c) => [c.slotId, c.card.id, c.allocatedCopyId])).toEqual([
      ['a', 'm-fdn', 'my-fdn'],
      ['b', 'm-fdn', null],
      ['c', 'm-fdn', null],
    ]);
  });

  it('the partial-change toast offers Undo', () => {
    useDecksStore.setState({ decks: [makeDeck({ cards: [slot('a', DMU), slot('b', DMU)] })] });
    const { result, rerender } = hook([]);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU, from: 'printing' }));
    rerender();
    act(() => result.current.handleEditConfirm({ card: FDN, finish: 'nonfoil' } as never));
    const toast = useToastsStore.getState().toasts.find((t) => t.message.startsWith('Changed'))!;
    expect(toast.actionLabel).toBe('Undo');
  });

  it('reopening the dialog starts from its default scope again', () => {
    useDecksStore.setState({
      decks: [makeDeck({ cards: [slot('a', DMU), slot('b', DMU), slot('c', DMU)] })],
    });
    const { result, rerender } = hook([]);
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU }));
    rerender();
    act(() => result.current.setEditScopeValue('one'));
    rerender();
    act(() => result.current.setEditingSlot(null));
    act(() => result.current.setEditingSlot({ slotId: 'a', card: DMU }));
    rerender();
    expect(result.current.editScopeValue).toBe('all');
  });

  it('names a printing with no set code by its set name', () => {
    const token = { ...FDN, set: '', collector_number: '', set_name: 'Tokens' } as ScryfallCard;
    expect(partialEditMessage(1, 3, token)).toBe('Changed 1 of 3 Mountain to Tokens');
    expect(partialEditMessage(1, 3, FDN)).toBe('Changed 1 of 3 Mountain to FDN #279');
  });
});
