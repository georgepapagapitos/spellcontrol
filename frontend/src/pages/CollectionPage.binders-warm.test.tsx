// @vitest-environment happy-dom
/**
 * Collection only routes, so the Binders index would lay the whole collection
 * out in its own render (E1209). Collection warms that layout when idle. Counted
 * at the engine, under the memo, across a real navigation: if either page's
 * arguments drift, the memo misses and these counts say so.
 */
import 'fake-indexeddb/auto';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard } from '@/types/index';

const engine = vi.hoisted(() => ({ layouts: 0, routes: 0 }));
vi.mock('@spellcontrol/binder-routing', async (importOriginal) => {
  const real = await importOriginal<typeof import('@spellcontrol/binder-routing')>();
  return {
    ...real,
    materializeBinders: (...a: Parameters<typeof real.materializeBinders>) => {
      engine.layouts += 1;
      return real.materializeBinders(...a);
    },
    routeBinders: (...a: Parameters<typeof real.routeBinders>) => {
      engine.routes += 1;
      return real.routeBinders(...a);
    },
  };
});
// A real set map, and a binder that reads the allocations, so that dropping
// either argument from one side misses the memo.
const sets = vi.hoisted(() => ({ map: {} as object | undefined }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  useSetMap: () => sets.map,
}));
interface TableProps {
  locations: { get: (copyId: string) => unknown };
}
const table = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('@/components/collection/CardListTable', () => ({
  CardListTable: (props: unknown) => {
    table.props = props;
    return null;
  },
}));
vi.mock('@/components/collection/StatsBar', () => ({ StatsBar: () => null }));
vi.mock('@/components/collection/PostImportMoment', () => ({ PostImportMoment: () => null }));

import { CollectionPage } from './CollectionPage';
import { BindersIndexPage } from './BindersIndexPage';
import { useCollectionStore } from '@/store/collection';
import { __testing } from '@/lib/binder/materialize';
import { WARM_QUIET_MS } from '@/lib/binder/use-warm-binder-layout';

const card = (copyId: string) =>
  ({
    copyId,
    name: `Card ${copyId}`,
    scryfallId: `sf-${copyId}`,
    setCode: 'tst',
    collectorNumber: '1',
    rarity: 'common',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Instant',
    purchasePrice: 1,
  }) as EnrichedCard;
const binder = {
  id: 'rest',
  name: 'Rest',
  position: 0,
  filterGroups: [{ filter: {} }],
  sorts: [],
  color: '#123456',
  pocketSize: 9,
  doubleSided: false,
  fixedCapacity: null,
  hideDeckAllocated: false,
} as unknown as BinderDef;

let idle: Map<number, () => void>;
let nextIdle: number;
const runIdle = () =>
  act(async () => {
    for (const [id, run] of [...idle]) {
      idle.delete(id);
      run();
    }
  });
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const settle = async () => {
  await wait(WARM_QUIET_MS);
  await runIdle();
};
const open = (page: React.ReactElement) => render(<MemoryRouter>{page}</MemoryRouter>);
const reset = () => Object.assign(engine, { layouts: 0, routes: 0 });

beforeEach(() => {
  sets.map = {};
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
  idle = new Map();
  nextIdle = 0;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => (idle.set(++nextIdle, run), nextIdle));
  vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
  __testing.recent.length = 0;
  __testing.recentRoutes.length = 0;
  useCollectionStore.setState({
    cards: [card('a'), card('b')],
    binders: [binder],
    hydrating: false,
  });
  reset();
});
afterEach(() => {
  // Before the stubs go: unmounting cancels through them.
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('binder work across Collection and the Binders index', () => {
  it('Collection to Binders lays nothing out in the Binders render', async () => {
    const collection = open(<CollectionPage />);
    expect(engine).toEqual({ layouts: 0, routes: 1 });
    await settle();
    expect(engine).toEqual({ layouts: 1, routes: 1 });
    collection.unmount();
    reset();
    open(<BindersIndexPage />);
    expect(engine).toEqual({ layouts: 0, routes: 0 });
  });

  it('warms once per visit, not after a save', async () => {
    const collection = open(<CollectionPage />);
    await settle();
    reset();
    await act(async () =>
      useCollectionStore.setState({ cards: [card('a'), card('b'), card('c')] })
    );
    await settle();
    expect(engine).toEqual({ layouts: 0, routes: 1 });
    collection.unmount();
    reset();
    open(<BindersIndexPage />);
    expect(engine).toEqual({ layouts: 1, routes: 0 });
  });

  it('warms again when the set map arrives after the first warm', async () => {
    sets.map = undefined;
    const collection = open(<CollectionPage />);
    await settle();
    sets.map = {};
    // Any re-render of the page picks the new map up, as useSetMap would.
    await act(async () => useCollectionStore.setState({ isRefreshingPrices: true }));
    await act(async () => useCollectionStore.setState({ isRefreshingPrices: false }));
    await settle();
    collection.unmount();
    reset();
    open(<BindersIndexPage />);
    expect(engine.layouts).toBe(0);
  });

  it('Binders to Collection with nothing changed works nothing out', async () => {
    const binders = open(<BindersIndexPage />);
    binders.unmount();
    reset();
    open(<CollectionPage />);
    await settle();
    expect(engine).toEqual({ layouts: 0, routes: 0 });
  });

  it('waits for the quiet spell, and leaving cancels it', async () => {
    const collection = open(<CollectionPage />);
    await wait(WARM_QUIET_MS - 1);
    expect(idle.size).toBe(0);
    await wait(1);
    expect(idle.size).toBe(1);
    collection.unmount();
    expect(idle.size).toBe(0);
    await settle();
    expect(engine.layouts).toBe(0);
  });

  it('does not warm while the collection is still loading', async () => {
    useCollectionStore.setState({ hydrating: true });
    open(<CollectionPage />);
    await settle();
    expect(engine.layouts).toBe(0);
    await act(async () => useCollectionStore.setState({ hydrating: false }));
    await settle();
    expect(engine.layouts).toBe(1);
  });

  it('warms from a timer where there is no idle callback (Safari)', async () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    open(<CollectionPage />);
    await wait(WARM_QUIET_MS);
    expect(engine.layouts).toBe(1);
  });

  it('does no binder work at all with no binders, opened places included', async () => {
    useCollectionStore.setState({ binders: [] });
    open(<CollectionPage />);
    await settle();
    expect((table.props as TableProps).locations.get('a')).toBeUndefined();
    expect(engine).toEqual({ layouts: 0, routes: 0 });
  });
});
