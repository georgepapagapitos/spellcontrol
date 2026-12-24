// @vitest-environment happy-dom
/**
 * E1225: the three places that confirm a card edit hand `replaceAllCards` the
 * printing that was picked, so its euro price is kept and no other finish's
 * figure is saved for it.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedCard, MaterializedBinder } from '@/types/index';
import type { PrintingSelection } from '@/lib/collection/edit-card';
import { useCollectionStore } from '@/store/collection';

const picked = vi.hoisted(() => ({
  card: { id: 'new', set: 'tst', set_name: 'Test', collector_number: '2', rarity: 'rare' },
  finish: 'foil',
}));
vi.mock('@/components/collection/CardEditDialog', () => ({
  CardEditDialog: (props: { onConfirm: (s: PrintingSelection) => void }) => (
    <button type="button" onClick={() => props.onConfirm(picked as unknown as PrintingSelection)}>
      confirm edit
    </button>
  ),
}));
vi.mock('@/components/collection/CardRowMenu', () => ({
  CardRowMenu: ({ onEditCard }: { onEditCard: () => void }) => (
    <button type="button" onClick={onEditCard}>
      edit copy
    </button>
  ),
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
vi.mock('./BinderPagePreview', () => ({ BinderPagePreview: () => null }));
vi.mock('./BinderDriftBanner', () => ({ BinderDriftBanner: () => null }));
vi.mock('./BinderSummaryBar', () => ({ BinderSummaryBar: () => null }));

import { BinderView } from './BinderView';
import { BinderListView } from './BinderListView';
import { CardListTable } from '@/components/collection/CardListTable';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

const card = {
  copyId: 'a',
  name: 'Sol Ring',
  setCode: 'TST',
  setName: 'Test',
  collectorNumber: '1',
  rarity: 'common',
  scryfallId: 'old',
  purchasePrice: 1,
  sourceCategory: '',
  sourceFormat: 'plain',
  foil: false,
  finish: 'nonfoil',
  typeLine: 'Artifact',
  colorIdentity: [],
} as unknown as EnrichedCard;

const binder = {
  def: {
    id: 'b',
    name: 'Big',
    color: '#000',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [{ field: 'name', dir: 'asc' }],
  },
  effectivePocketSize: 9,
  effectiveSorts: [{ field: 'name', dir: 'asc' }],
  displaySorts: [],
  sections: [
    {
      key: 'ALL',
      label: 'All cards',
      cards: [card],
      pages: [{ pageNum: 1, slots: [card, ...Array(8).fill(null)] }],
    },
  ],
  totalCards: 1,
  totalPages: 1,
  totalValue: 1,
} as unknown as MaterializedBinder;

const replaceAllCards = vi.fn(async () => {});

beforeEach(() => {
  localStorage.setItem('mtg-collection-view-mode', 'list');
  useCollectionStore.setState({ cards: [card], activeTab: 'b', replaceAllCards });
});
afterEach(() => {
  cleanup();
  replaceAllCards.mockClear();
});

const PLACES: [string, () => React.ReactElement][] = [
  ['the collection table', () => <CardListTable cards={[card]} binders={[]} />],
  [
    'a binder page',
    () => (
      <BinderView
        binders={[binder]}
        controls={{ view: 'pages', onViewChange: () => {}, toggles: [] }}
      />
    ),
  ],
  [
    'a binder list',
    () => (
      <BinderListView
        binder={binder}
        density="detail"
        controls={{ view: 'list', onViewChange: () => {}, toggles: [] }}
      />
    ),
  ],
];

describe.each(PLACES)('confirming an edit in %s', (_name, view) => {
  it('passes the picked printing to the store', () => {
    render(
      <ShortcutRegistryProvider>
        <MemoryRouter>{view()}</MemoryRouter>
      </ShortcutRegistryProvider>
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'edit copy' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'confirm edit' }));
    expect(replaceAllCards).toHaveBeenCalledWith(expect.any(Array), picked);
  });
});
