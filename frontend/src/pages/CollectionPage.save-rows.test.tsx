// @vitest-environment happy-dom
/**
 * One save, one pass over the whole table (E1209). Laying the binders out after
 * the paint must not rebuild, filter or sort every row a second time, so this
 * renders the real table and counts each whole-collection pass.
 */
import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard } from '@/types/index';

const count = vi.hoisted(() => ({ rows: 0, sorts: 0, routes: 0, layouts: 0 }));
vi.mock('@/components/collection/card-list-table-derive', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/components/collection/card-list-table-derive')>();
  return {
    ...real,
    buildRows: (...a: Parameters<typeof real.buildRows>) => {
      count.rows += 1;
      return real.buildRows(...a);
    },
    sortRows: (...a: Parameters<typeof real.sortRows>) => {
      count.sorts += 1;
      return real.sortRows(...a);
    },
  };
});
vi.mock('@/lib/binder/materialize', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/binder/materialize')>();
  return {
    materializeBinders: (...a: Parameters<typeof real.materializeBinders>) => {
      count.layouts += 1;
      return real.materializeBinders(...a);
    },
    routeBinders: (...a: Parameters<typeof real.routeBinders>) => {
      count.routes += 1;
      return real.routeBinders(...a);
    },
  };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  useSetMap: () => undefined,
  fetchTypeSuggestions: () => new Promise<string[]>((resolve) => resolve([])),
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count: n }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: n }, (_, index) => ({ key: index, index, start: index * 32, size: 32 })),
    getTotalSize: () => n * 32,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
  }),
}));
vi.mock('@/components/collection/StatsBar', () => ({ StatsBar: () => null }));
vi.mock('@/components/collection/PostImportMoment', () => ({ PostImportMoment: () => null }));

import { CollectionPage } from './CollectionPage';
import { useCollectionStore } from '@/store/collection';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

const card = (copyId: string, name: string) =>
  ({
    copyId,
    name,
    scryfallId: `sf-${name}`,
    setCode: 'tst',
    collectorNumber: '1',
    rarity: 'common',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Instant',
    purchasePrice: 1,
  }) as EnrichedCard;
const CARDS = [card('a', 'Opt'), card('b', 'Sol Ring'), card('c', 'Sol Ring')];
const BINDERS = [
  {
    id: 'rest',
    name: 'Rocks',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [],
    color: '#123456',
    pocketSize: 9,
    doubleSided: false,
    fixedCapacity: null,
  } as unknown as BinderDef,
];

const save = (cards: EnrichedCard[]) => act(async () => useCollectionStore.setState({ cards }));
const paint = () => act(async () => void vi.advanceTimersByTime(20));
const marks = () =>
  screen.getAllByRole('button', { name: /^Where your/ }).map((b) => b.getAttribute('aria-label'));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
  localStorage.clear();
  localStorage.setItem('mtg-collection-view-mode', 'list');
  useCollectionStore.setState({ cards: CARDS, binders: BINDERS, hydrating: false });
});
afterEach(() => vi.useRealTimers());

describe('CollectionPage work per save', () => {
  it('builds and sorts the rows once, and routes once after the paint', async () => {
    render(
      <ShortcutRegistryProvider>
        <MemoryRouter initialEntries={['/collection']}>
          <CollectionPage />
        </MemoryRouter>
      </ShortcutRegistryProvider>
    );
    await paint();
    Object.assign(count, { rows: 0, sorts: 0, routes: 0, layouts: 0 });

    await save([...CARDS, card('d', 'Sol Ring')]);
    expect(count).toEqual({ rows: 1, sorts: 1, routes: 0, layouts: 0 });
    expect(marks()).toContain('Where your copies are: 2 in Rocks');

    await paint();
    expect(count).toEqual({ rows: 1, sorts: 1, routes: 1, layouts: 0 });
    expect(marks()).toContain('Where your copies are: 3 in Rocks');

    // Pages and pockets are worked out when a copy's places are opened.
    fireEvent.click(screen.getByRole('button', { name: /3 in Rocks/ }));
    expect(count.layouts).toBe(1);
    expect(screen.getByRole('dialog').textContent).toContain('p. 1');
  });
});
