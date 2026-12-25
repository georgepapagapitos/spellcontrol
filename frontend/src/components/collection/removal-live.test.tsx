// @vitest-environment happy-dom
/**
 * E1242: the collection table's removals, through its own buttons, with real
 * stores: Undo gives the deck slot back, and the Remove copies dialog counts
 * the stack as it is now.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';

vi.mock('@/components/collection/CardRowMenu', () => ({
  CardRowMenu: (props: { onDelete?: () => void }) => (
    <button type="button" onClick={props.onDelete}>
      delete row
    </button>
  ),
}));
vi.mock('@/lib/sync/local-cards', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/sync/local-cards')>()),
  saveCollection: async () => {},
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ key: index, index, start: 0, size: 40 })),
    getTotalSize: () => count * 40,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
  }),
}));
vi.mock('@/components/card/CardPreview', () => ({ CardPreview: () => null }));

import { CardListTable } from './CardListTable';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

const card = (copyId: string) =>
  ({
    copyId,
    name: 'Sol Ring',
    setCode: 'TST',
    setName: 'Test',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: 'sf',
    purchasePrice: 1,
    foil: false,
    finish: 'nonfoil',
    typeLine: 'Artifact',
    colorIdentity: [],
  }) as unknown as EnrichedCard;

function Table() {
  const cards = useCollectionStore((s) => s.cards);
  return (
    <ShortcutRegistryProvider>
      <MemoryRouter>
        <CardListTable cards={cards} binders={[]} />
      </MemoryRouter>
    </ShortcutRegistryProvider>
  );
}

const owned = () => useCollectionStore.getState().cards.map((c) => c.copyId);
const slot = () => useDecksStore.getState().decks[0].cards[0].allocatedCopyId;
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getAllByRole('button', { name })[0]);
const inDeck = (copyId: string) =>
  ({
    id: 'd',
    name: 'Deck',
    color: '#000',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: [{ slotId: 's', card: { id: 'sf', name: 'Sol Ring' }, allocatedCopyId: copyId }],
    sideboard: [],
    considering: [],
  }) as unknown as Deck;

beforeEach(() => {
  localStorage.setItem('mtg-collection-view-mode', 'list');
  useToastsStore.setState({ toasts: [] });
  useCollectionStore.setState({ cards: [card('a'), card('b'), card('c')], binders: [] });
  useDecksStore.setState({ decks: [inDeck('a')], hydrated: true });
});
afterEach(() => {
  cleanup();
  useDecksStore.setState({ decks: [] });
});

describe('removing a whole row from the collection table', () => {
  it('Undo gives the deck its copy back', () => {
    useCollectionStore.setState({ cards: [card('a')] });
    render(<Table />);
    click('delete row');
    expect(slot()).toBeNull();
    act(() => useToastsStore.getState().toasts.find((t) => t.onAction)!.onAction!());
    expect(owned()).toEqual(['a']);
    expect(slot()).toBe('a');
  });
});

describe('the Remove copies dialog', () => {
  it('counts the stack as it is now, not as it was when opened', () => {
    render(<Table />);
    click('delete row');
    expect(screen.getByText(/You own 3 copies/)).toBeTruthy();
    // Another device removes one while the dialog is up.
    act(() => useCollectionStore.setState({ cards: [card('a'), card('b')] }));
    expect(screen.getByText(/You own 2 copies/)).toBeTruthy();
    click('Increase');
    click('Increase');
    click('Remove 2');
    expect(owned()).toEqual([]);
  });

  it('takes the deck copy last and Undo gives it back', () => {
    useDecksStore.setState({ decks: [inDeck('b')] });
    render(<Table />);
    click('delete row');
    click('Increase');
    click('Increase');
    click('Remove 3');
    expect(slot()).toBeNull();
    act(() => useToastsStore.getState().toasts.find((t) => t.onAction)!.onAction!());
    expect(slot()).toBe('b');
  });
});
