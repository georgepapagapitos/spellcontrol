// @vitest-environment happy-dom
/**
 * While the binder layout lags a save by a frame (E1209), the table must not
 * say where a copy it has no answer for is, and must say when it is about to
 * filter or move by binder.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { EnrichedCard } from '@/types/index';
import type { RoutedBinder } from '@spellcontrol/binder-routing';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        start: index * 32,
        size: 32,
      })),
    getTotalSize: () => count * 32,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
  }),
}));

import { CardListTable } from './CardListTable';
import { ShortcutRegistryProvider } from '@/components/app-shell/shortcut-registry';

const card = (copyId: string) =>
  ({
    copyId,
    name: 'Sol Ring',
    setCode: 'TST',
    setName: 'Test Set',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: 'sf-1',
    purchasePrice: 1,
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Artifact',
  }) as unknown as EnrichedCard;

const laidOut = [
  { def: { id: 'b1', name: 'Rocks', color: '#123456' }, cards: [card('a'), card('b')] },
] as unknown as RoutedBinder[];

function renderTable(props: Partial<Parameters<typeof CardListTable>[0]>) {
  return render(
    <ShortcutRegistryProvider>
      <MemoryRouter>
        <CardListTable cards={[card('a'), card('b'), card('c')]} binders={laidOut} {...props} />
      </MemoryRouter>
    </ShortcutRegistryProvider>
  );
}

const marks = () => screen.getByRole('button', { name: /^Where your/ }).getAttribute('aria-label');

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('mtg-collection-view-mode', 'list');
});

describe('CardListTable with a layout one frame behind', () => {
  it('leaves a copy it has no answer for out of the marks', () => {
    renderTable({ unroutedCopyIds: new Set(['c']) });
    expect(marks()).toBe('Where your copies are: 2 in Rocks');
  });

  it('counts it as unfiled once the layout covers it', () => {
    renderTable({});
    expect(marks()).toBe('Where your copies are: 2 in Rocks, 1 not in a deck or binder');
  });

  it('asks for a current layout while a bulk move is open', () => {
    const needs = vi.fn();
    renderTable({ onNeedsCurrentBinders: needs });
    expect(needs).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('button', { name: /^Select all/ }));
    const bulk = screen.getByRole('region', { name: 'Bulk actions' });
    fireEvent.click(within(bulk).getByRole('button', { name: 'Move to…' }));
    expect(needs).toHaveBeenLastCalledWith(true);
  });

  it('asks for a current layout while a binder filter is on', () => {
    const needs = vi.fn();
    renderTable({
      onNeedsCurrentBinders: needs,
      filterJump: { kind: 'binder', name: 'Rocks' },
      onFilterJumpApplied: () => {},
    });
    expect(needs).toHaveBeenLastCalledWith(true);
  });
});
