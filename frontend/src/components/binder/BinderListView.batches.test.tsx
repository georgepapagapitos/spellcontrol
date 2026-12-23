// @vitest-environment happy-dom
/**
 * E1198: a 5,244-card binder mounted every row in one task (about 1.2 s of long
 * task). Rows now arrive in batches, and all of them do arrive, so find in page
 * and the keyboard still reach every card.
 */
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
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
const section = (key: string, from: number, to: number) => ({
  key,
  label: key,
  cards: cards.slice(from, to),
  pages: [],
});

const binder: MaterializedBinder = {
  def: {
    id: 'b',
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
  sections: [section('first', 0, 500), section('second', 500, 600)],
  totalCards: 600,
  totalPages: 0,
  totalValue: 600,
};

describe('BinderListView on a large binder', () => {
  it('mounts a first batch, then every row in order', async () => {
    const { container } = render(
      <MemoryRouter>
        <BinderListView
          binder={binder}
          controls={{ view: 'list', onViewChange: () => {}, toggles: [] }}
        />
      </MemoryRouter>
    );
    const rows = () => container.querySelectorAll('.collection-list-row');
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(200);

    await waitFor(() => expect(rows()).toHaveLength(600), { timeout: 4000 });
    const text = [...rows()].map((r) => r.textContent ?? '');
    expect(text.findIndex((t) => t.includes('Card 0'))).toBe(0);
    expect(text[599]).toContain('Card 599');
  });
});
