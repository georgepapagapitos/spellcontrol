// @vitest-environment happy-dom
/**
 * A save must show on screen before the binders are laid out again (E1209).
 * Counted, not timed: how many layout passes run inside the change's own
 * render, how many after the frame, and that the answer is the full rebuild's.
 */
import 'fake-indexeddb/auto';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard, MaterializedBinder } from '@/types/index';
import type { RoutedBinder } from '@spellcontrol/binder-routing';

const layouts = vi.hoisted(() => vi.fn());
vi.mock('@/lib/binder/materialize', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/binder/materialize')>();
  layouts.mockImplementation(real.routeBinders);
  return { materializeBinders: real.materializeBinders, routeBinders: layouts };
});
vi.mock('@/lib/api', () => ({ useSetMap: () => undefined }));

interface TableProps {
  cards: EnrichedCard[];
  binders: RoutedBinder[];
  unroutedCopyIds?: ReadonlySet<string>;
  onNeedsCurrentBinders?: (needs: boolean) => void;
}
const table = vi.hoisted(() => ({ renders: [] as unknown[] }));
vi.mock('@/components/collection/CardListTable', () => ({
  CardListTable: (props: unknown) => {
    table.renders.push(props);
    return null;
  },
}));
vi.mock('@/components/collection/StatsBar', () => ({ StatsBar: () => null }));
vi.mock('@/components/collection/PostImportMoment', () => ({ PostImportMoment: () => null }));

import { CollectionPage } from './CollectionPage';
import { useCollectionStore } from '@/store/collection';

const card = (copyId: string, name: string, over: Partial<EnrichedCard> = {}) =>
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
    ...over,
  }) as EnrichedCard;

const binder = (id: string, position: number, filter: object) =>
  ({
    id,
    name: id,
    position,
    filterGroups: [{ filter }],
    sorts: [],
    color: '#123456',
    pocketSize: 9,
    doubleSided: false,
    fixedCapacity: null,
  }) as unknown as BinderDef;

const BINDERS = [binder('dear', 0, { priceMin: 5 }), binder('rest', 1, {})];
// Duplicate names, a DFC, a foil, two printings, quantity above 1.
const CARDS = [
  card('a', 'Sol Ring'),
  card('b', 'Sol Ring'),
  card('c', 'Sol Ring', { scryfallId: 'sf-other', purchasePrice: 9 }),
  card('d', 'Delver of Secrets // Insectile Aberration', { finish: 'foil', foil: true }),
];

const latest = () => table.renders.at(-1) as TableProps;
/** Which binder holds each copy, as a comparable list. */
const routing = (binders: RoutedBinder[]) =>
  binders.map((b) => [b.def.id, b.cards.map((c) => c.copyId).sort()]);
const laidOut = (binders: MaterializedBinder[]) =>
  binders.map((b) => [b.def.id, b.sections.flatMap((s) => s.cards.map((c) => c.copyId)).sort()]);
const fullRebuild = async (cards: EnrichedCard[]) => {
  const { materializeBinders } = await vi.importActual<typeof import('@/lib/binder/materialize')>(
    '@/lib/binder/materialize'
  );
  return laidOut(
    materializeBinders([...cards], [...BINDERS], {
      search: '',
      allocatedCopyIds: new Set(),
      setMap: undefined,
    }).binders
  );
};
const save = (cards: EnrichedCard[]) => act(async () => useCollectionStore.setState({ cards }));
const paint = () => act(async () => void vi.advanceTimersByTime(20));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/collection']}>
      <CollectionPage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
  useCollectionStore.setState({ cards: CARDS, binders: BINDERS, hydrating: false });
  layouts.mockClear();
  table.renders.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('CollectionPage binder layout after a save', () => {
  it('lays out in the first render, so binders never start empty', async () => {
    useCollectionStore.setState({ cards: [] });
    renderPage();
    await save(CARDS);
    expect(routing(latest().binders)).toEqual(await fullRebuild(CARDS));
    expect(latest().unroutedCopyIds).toBeUndefined();
  });

  it('shows the new cards first, then lays out once', async () => {
    renderPage();
    const before = latest().binders;
    layouts.mockClear();

    const next = [...CARDS, card('e', 'Sol Ring', { purchasePrice: 8 })];
    await save(next);
    expect(layouts).not.toHaveBeenCalled();
    expect(latest().cards.map((c) => c.copyId)).toContain('e');
    expect(latest().binders).toBe(before);
    expect([...latest().unroutedCopyIds!]).toEqual(['e']);

    await paint();
    expect(layouts).toHaveBeenCalledTimes(1);
    expect(routing(latest().binders)).toEqual(await fullRebuild(next));
    expect(latest().unroutedCopyIds).toBeUndefined();
  });

  it('moves a card between binders when the edit changes where it goes', async () => {
    renderPage();
    const next = CARDS.map((c) => (c.copyId === 'a' ? { ...c, purchasePrice: 20 } : c));
    await save(next);
    await paint();
    expect(routing(latest().binders)).toEqual(await fullRebuild(next));
    expect(routing(latest().binders)[0][1]).toContain('a');
  });

  it('takes the newest of several quick saves without waiting for them to stop', async () => {
    renderPage();
    layouts.mockClear();
    let cards = CARDS;
    for (const id of ['e', 'f', 'g']) {
      cards = [...cards, card(id, 'Sol Ring')];
      await save(cards);
      await act(async () => void vi.advanceTimersByTime(5));
    }
    // The first save's flush was not pushed back by the later ones.
    await act(async () => void vi.advanceTimersByTime(5));
    expect(layouts).toHaveBeenCalledTimes(1);
    expect(routing(latest().binders)).toEqual(await fullRebuild(cards));
  });

  it('lays out in the same render while the table is deciding by binder', async () => {
    renderPage();
    await act(async () => latest().onNeedsCurrentBinders!(true));
    const next = [...CARDS, card('e', 'Sol Ring', { purchasePrice: 8 })];
    layouts.mockClear();
    table.renders.length = 0;
    await save(next);
    expect(layouts).toHaveBeenCalledTimes(1);
    for (const r of table.renders as TableProps[]) {
      expect(r.unroutedCopyIds).toBeUndefined();
      expect(routing(r.binders)).toEqual(await fullRebuild(next));
    }
  });

  it('lays nothing out when there are no binders', async () => {
    useCollectionStore.setState({ binders: [] });
    renderPage();
    await save([...CARDS, card('e', 'Sol Ring')]);
    await paint();
    expect(layouts).not.toHaveBeenCalled();
  });

  it('empties cleanly', async () => {
    renderPage();
    await save([]);
    await paint();
    expect(layouts.mock.calls.every(([c]) => c.length > 0)).toBe(true);
  });
});
