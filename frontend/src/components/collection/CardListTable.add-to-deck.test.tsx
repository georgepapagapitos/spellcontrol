// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
/**
 * The selection's "Add to deck…" (the bulk toolbar, and the right-click on a
 * selected card, which read the same list) sends the selected copies into
 * a deck and clears the selection. AddToDeckSheet.test.tsx covers the sheet.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';

vi.mock('@/lib/sync/local-cards', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/sync/local-cards')>()),
  saveCollection: async () => {},
}));
vi.mock('@/lib/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync')>()),
  persistDecksState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/deck-builder/services/scryfall/client', async (importActual) => ({
  ...(await importActual<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCardsByIds: async (ids: string[]) =>
    new Map(ids.map((id) => [id, { id, name: id } as ScryfallCard])),
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        start: index * 40,
        size: 40,
      })),
    getTotalSize: () => count * 40,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
  }),
}));
vi.mock('@/components/card/CardPreview', () => ({
  CardPreview: () => <div data-testid="card-preview" />,
}));

import { CardListTable } from './CardListTable';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

function mk(o: Partial<EnrichedCard>): EnrichedCard {
  return {
    copyId: 'copy-id',
    name: 'Card',
    setCode: 'TST',
    setName: 'Test Set',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: 'sf-id',
    purchasePrice: 5,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Artifact',
    cmc: 1,
    ...o,
  } as EnrichedCard;
}

const grixis = {
  id: 'g',
  name: 'Grixis',
  format: 'commander',
  source: 'manual',
  commander: null,
  partnerCommander: null,
  commanderAllocatedCopyId: null,
  partnerCommanderAllocatedCopyId: null,
  cards: [],
  sideboard: [],
  considering: [],
  generationContext: null,
  color: '#000',
  createdAt: 0,
  updatedAt: 0,
} as unknown as Deck;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('mtg-collection-view-mode', 'list');
  localStorage.setItem('mtg-collection-group-printings', 'false');
  useToastsStore.setState({ toasts: [] });
  useDecksStore.setState({ decks: [grixis], hydrated: true });
});

describe('CardListTable bulk "Add to deck…"', () => {
  it('adds every selected copy to the picked deck and clears the selection', async () => {
    const cards = [
      mk({ copyId: 'a', name: 'Lightning Bolt', scryfallId: 'sf-a' }),
      mk({ copyId: 'b', name: 'Counterspell', scryfallId: 'sf-b' }),
    ];
    useCollectionStore.setState({ cards });
    render(
      <ShortcutRegistryProvider>
        <MemoryRouter>
          <CardListTable cards={cards} binders={[]} />
        </MemoryRouter>
      </ShortcutRegistryProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /select/i, hidden: false }));
    const bulk = screen.getByRole('region', { name: 'Bulk actions' });
    fireEvent.click(within(bulk).getByRole('button', { name: /select all/i }));
    fireEvent.click(within(bulk).getByRole('button', { name: 'Add to deck…' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards to Grixis' }));
    await waitFor(() =>
      expect(useDecksStore.getState().decks[0].cards.map((c) => c.allocatedCopyId)).toEqual([
        'a',
        'b',
      ])
    );
    expect(useToastsStore.getState().toasts.at(-1)!.message).toBe('Added 2 cards to Grixis');
    // The selection is cleared, so the bulk actions wait for a new one.
    expect(within(bulk).getByText('Select cards')).toBeTruthy();
  });
});
