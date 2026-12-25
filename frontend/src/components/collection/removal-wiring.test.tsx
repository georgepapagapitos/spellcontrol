// @vitest-environment happy-dom
/**
 * E1224: every place that lowers a stack hands its dialog the list of special
 * copies about to go, and the table's Undo keeps what arrived since.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard, MaterializedBinder } from '@/types/index';
import type { PrintingSelection } from '@/lib/collection/edit-card';
import { useCollectionStore } from '@/store/collection';
import { useToastsStore } from '@/store/toasts';
import { useDecksStore, type Deck } from '@/store/decks';

interface EditStub {
  quantity?: number;
  removalLines?: (qty: number) => string[];
  onConfirm: (s: PrintingSelection) => void;
}
vi.mock('@/components/collection/CardEditDialog', () => ({
  CardEditDialog: (props: EditStub) => (
    <>
      <p>edit removes: {props.removalLines?.(0).join(', ')}</p>
      <button
        type="button"
        onClick={() =>
          props.onConfirm({
            card: {
              id: 'sf',
              name: 'Sol Ring',
              set: 'tst',
              set_name: 'Test',
              collector_number: '1',
            },
            finish: 'nonfoil',
            quantity: 1,
          } as unknown as PrintingSelection)
        }
      >
        confirm one
      </button>
    </>
  ),
}));
vi.mock('@/components/collection/RemoveCopiesDialog', () => ({
  RemoveCopiesDialog: (props: { removalLines?: (count: number) => string[] }) => (
    <p>dialog removes: {props.removalLines?.(2).join(', ')}</p>
  ),
}));
vi.mock('@/components/collection/CardRowMenu', () => ({
  CardRowMenu: (props: { onEditCard: () => void; onDelete?: () => void }) => (
    <>
      <button type="button" onClick={props.onEditCard}>
        edit copy
      </button>
      <button type="button" onClick={props.onDelete}>
        delete row
      </button>
    </>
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
vi.mock('@/components/binder/BinderPagePreview', () => ({ BinderPagePreview: () => null }));
vi.mock('@/components/binder/BinderDriftBanner', () => ({ BinderDriftBanner: () => null }));
vi.mock('@/components/binder/BinderSummaryBar', () => ({ BinderSummaryBar: () => null }));

import { BinderView } from '@/components/binder/BinderView';
import { BinderListView } from '@/components/binder/BinderListView';
import { CardListTable } from './CardListTable';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

const card = (copyId: string, over: Partial<EnrichedCard> = {}) =>
  ({
    copyId,
    name: 'Sol Ring',
    setCode: 'TST',
    setName: 'Test',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: 'sf',
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    typeLine: 'Artifact',
    colorIdentity: [],
    ...over,
  }) as unknown as EnrichedCard;
const stack = [card('a', { notes: 'signed' }), card('b', { altered: true })];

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
      cards: stack,
      pages: [{ pageNum: 1, slots: [...stack, ...Array(7).fill(null)] }],
    },
  ],
  totalCards: 2,
  totalPages: 1,
  totalValue: 2,
} as unknown as MaterializedBinder;

const table = () => <CardListTable cards={stack} binders={[]} />;
const show = (view: React.ReactElement) =>
  render(
    <ShortcutRegistryProvider>
      <MemoryRouter>{view}</MemoryRouter>
    </ShortcutRegistryProvider>
  );
const click = (name: string) => fireEvent.click(screen.getAllByRole('button', { name })[0]);

beforeEach(() => {
  // The views ask for card catalogs on mount; none of it matters here.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{"data":[]}'))
  );
  localStorage.setItem('mtg-collection-view-mode', 'list');
  useToastsStore.setState({ toasts: [] });
  useCollectionStore.setState({ cards: stack, activeTab: 'b', binders: [] });
});
afterEach(cleanup);

describe.each<[string, () => React.ReactElement]>([
  ['the collection table', table],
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
])('the edit dialog in %s', (_name, view) => {
  it('is told which special copies a smaller quantity takes', () => {
    show(view());
    click('edit copy');
    expect(screen.getByText(/^edit removes:/).textContent).toContain('altered');
    expect(screen.getByText(/^edit removes:/).textContent).toContain('signed');
  });
});

describe('the collection table', () => {
  it('tells the Remove copies dialog which special copies go', () => {
    show(table());
    click('delete row');
    expect(screen.getByText(/^dialog removes:/).textContent).toContain('signed');
  });

  it('Undo keeps a copy that arrived after the edit', () => {
    show(table());
    click('edit copy');
    click('confirm one');
    useCollectionStore.setState({ cards: [...useCollectionStore.getState().cards, card('late')] });
    useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo')!.onAction!();
    expect(
      useCollectionStore
        .getState()
        .cards.map((c) => c.copyId)
        .sort()
    ).toEqual(['a', 'b', 'late']);
  });
});

describe('Undo gives back what a removed copy held (E1242)', () => {
  const inDeck = {
    id: 'd',
    name: 'Deck',
    color: '#000',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: [{ slotId: 's', card: { id: 'sf', name: 'Sol Ring' }, allocatedCopyId: 'a' }],
    sideboard: [],
    considering: [],
  } as unknown as Deck;
  // The pinned plain 'c' and the deck's 'a' go; the altered 'b' stands in.
  const copies = [card('a', { notes: 'signed' }), card('b', { altered: true }), card('c')];
  const pins = {
    id: 'p',
    name: 'Pins',
    position: 0,
    filterGroups: [],
    sorts: [],
    pinnedCopyIds: ['c'],
    pinnedKeys: ['sf:nonfoil'],
  } as unknown as BinderDef;
  const slot = () => useDecksStore.getState().decks[0].cards[0].allocatedCopyId;
  const pinned = () => useCollectionStore.getState().binders[0].pinnedCopyIds;
  const undo = () =>
    useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo')!.onAction!();

  beforeEach(() => {
    useDecksStore.setState({ decks: [inDeck], hydrated: true });
    useCollectionStore.setState({ cards: copies, binders: [pins] });
  });
  afterEach(() => useDecksStore.setState({ decks: [] }));

  it.each<[string, () => React.ReactElement]>([
    ['the collection table', () => <CardListTable cards={copies} binders={[]} />],
    [
      'a binder page',
      () => (
        <BinderView
          binders={[binder]}
          qtyByCopyId={new Map([['a', 3]])}
          controls={{ view: 'pages', onViewChange: () => {}, toggles: [] }}
        />
      ),
    ],
    [
      'a binder list',
      () => (
        <BinderListView
          binder={binder}
          qtyByCopyId={new Map([['a', 3]])}
          density="detail"
          controls={{ view: 'list', onViewChange: () => {}, toggles: [] }}
        />
      ),
    ],
  ])('after a smaller quantity in %s', (_name, view) => {
    show(view());
    click('edit copy');
    // Three copies down to one.
    click('confirm one');
    expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['b']);
    expect(slot()).toBe('b');
    undo();
    expect(slot()).toBe('a');
    expect(pinned()).toEqual(['c']);
  });
});
