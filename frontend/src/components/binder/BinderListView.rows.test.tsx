// @vitest-environment happy-dom
/**
 * E1198: every row of a big binder is in the page from the first commit (scroll
 * restore, End, find in page and focus all count on it), and the heights of the
 * rows are handed back when the list is shown again.
 */
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { EnrichedCard, MaterializedBinder } from '@/types/index';

vi.mock('@/store/collection', () => ({
  useCollectionStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      cards: [],
      replaceAllCards: vi.fn(),
      updateBinder: vi.fn(),
      isRefreshingPrices: false,
    }),
}));
vi.mock('@/store/toasts', () => ({
  useToastsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ push: vi.fn() }),
}));
vi.mock('@/lib/collection/allocations', () => ({ useAllocations: () => new Map() }));
vi.mock('@/components/card/CardPreview', () => ({ CardPreview: () => null }));
vi.mock('@/components/collection/CardEditDialog', () => ({ CardEditDialog: () => null }));
vi.mock('./BinderPagePreview', () => ({ BinderPagePreview: () => null }));
vi.mock('@/components/collection/CardRowMenu', () => ({ CardRowMenu: () => null }));
vi.mock('@/components/shared/Legend', () => ({ Legend: () => null }));
vi.mock('@/components/search/SortPopover', () => ({ SortPopover: () => null }));

import { BinderListView } from './BinderListView';

function card(copyId: string, scryfallId: string, name: string): EnrichedCard {
  return {
    copyId,
    name,
    setCode: 'SLD',
    setName: 'Secret Lair Drop',
    collectorNumber: '2418',
    rarity: 'rare',
    scryfallId,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    typeLine: 'Basic Land — Mountain',
    colorIdentity: ['R'],
  };
}

const cards = Array.from({ length: 600 }, (_, i) => card(`c${i}`, `s${i}`, `Card ${i}`));

const binder = (list: EnrichedCard[], id = 'b'): MaterializedBinder => ({
  def: {
    id,
    name: 'Big',
    color: '#000',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [{ field: 'name', dir: 'asc' }],
    pocketSize: 9,
    doubleSided: false,
    fixedCapacity: null,
    createdAt: 0,
    updatedAt: 0,
  },
  effectivePocketSize: 9,
  effectiveSorts: [{ field: 'name', dir: 'asc' }],
  displaySorts: [],
  sections: [{ key: 'ALL', label: 'All cards', cards: list, pages: [] }],
  totalCards: list.length,
  totalPages: 0,
  totalValue: list.length,
});

const view = (b: MaterializedBinder, density?: 'compact') => (
  <MemoryRouter>
    <BinderListView
      key={b.def.id}
      binder={b}
      density={density}
      controls={{ view: 'list', onViewChange: () => {}, toggles: [] }}
    />
  </MemoryRouter>
);
const rows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.collection-list-row')];

afterEach(() => vi.restoreAllMocks());

describe('BinderListView on a large binder', () => {
  it('has every row in the first commit, on mount and on a binder switch', () => {
    const { container, rerender } = render(view(binder(cards)));
    expect(rows(container)).toHaveLength(600);
    rerender(view(binder(cards.slice(0, 400), 'other')));
    expect(rows(container)).toHaveLength(400);
  });

  it('keeps a focused row when rows above it go', () => {
    const { container, rerender } = render(view(binder(cards)));
    const row = rows(container)[100];
    row.focus();
    rerender(view(binder(cards.slice(5))));
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  it('gives a list shown again the row heights it had', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return { height: this.textContent?.includes('Card 3') ? 79.5 : 68 } as DOMRect;
    });
    const first = render(view(binder(cards.slice(0, 10), 'remembered')));
    first.unmount();
    const again = render(view(binder(cards.slice(0, 10), 'remembered')));
    expect(rows(again.container)[3].style.containIntrinsicBlockSize).toBe('auto 79.5px');
    expect(rows(again.container)[4].style.containIntrinsicBlockSize).toBe('auto 68px');
  });

  it('guesses a new list from its own rows', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ height: 141 }) as DOMRect
    );
    const { container } = render(view(binder(cards, 'sampled')));
    const root = container.querySelector<HTMLElement>('.binder-list-rows')!;
    expect(root.style.getPropertyValue('--binder-row-one')).toBe('141px');
  });

  // Seen on a phone: the list's guess kept for the compact rows made the
  // scrollbar half as long again as the list.
  it('guesses again when the list changes layout', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return {
        height: this.closest('.collection-list.is-compact, .collection-list.is-table') ? 25 : 62,
      } as DOMRect;
    });
    const big = binder(cards, 'switched');
    const { container, rerender } = render(view(big));
    const guess = () =>
      container
        .querySelector<HTMLElement>('.binder-list-rows')!
        .style.getPropertyValue('--binder-row-one');
    expect(guess()).toBe('62px');
    rerender(view(big, 'compact'));
    expect(guess()).toBe('25px');
  });
});
