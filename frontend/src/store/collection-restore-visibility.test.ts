// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const notice = vi.fn(async () => {});
vi.mock('@/lib/social/restored-visibility', () => ({
  noticeRestoredPrivate: (...a: unknown[]) => notice(...(a as [])),
}));

import { flushSync } from '@/lib/sync';
import { useCollectionStore } from './collection';
import { useDecksStore } from './decks';
import { useToastsStore } from './toasts';
import { clearCollection } from '@/lib/sync/local-cards';
import type { EnrichedCard } from '../types';

// Every Undo that brings a binder or list back asks whether the delete took it
// off its public page (E401), passing the ids and the time the delete ran.

const undo = () => {
  const t = useToastsStore.getState().toasts.find((x) => x.actionLabel === 'Undo');
  expect(t).toBeDefined();
  t!.onAction!();
};
const lastCall = () =>
  notice.mock.calls.at(-1) as unknown as [Array<{ kind: string; id: string }>, number];

const card: EnrichedCard = {
  copyId: 'c1',
  name: 'Sol Ring',
  setCode: 'CMR',
  setName: 'Commander Legends',
  collectorNumber: '1',
  rarity: 'uncommon',
  scryfallId: 'sf1',
  purchasePrice: 1,
  sourceCategory: '',
  sourceFormat: 'plain',
  foil: false,
  finish: 'nonfoil',
  oracleId: 'oracle-solring',
};

beforeEach(async () => {
  await clearCollection();
  notice.mockClear();
  useToastsStore.setState({ toasts: [] });
  useDecksStore.setState({ decks: [], hydrated: true });
  useCollectionStore.setState({
    cards: [],
    binders: [],
    lists: [],
    fileName: '',
    importHistory: [],
    uploadedAt: null,
    hydrating: false,
  });
});
afterEach(() => flushSync());

function makeBinders(n: number): string[] {
  return Array.from(
    { length: n },
    (_, i) =>
      useCollectionStore.getState().createBinder({
        name: `B${i}`,
        position: i,
        filterGroups: [{ filter: {} }],
        sorts: [],
        pocketSize: null,
        doubleSided: false,
        fixedCapacity: null,
        color: '#888',
      }).id
  );
}

describe('Undo asks about visibility', () => {
  it('deleteBinder: one binder, with the delete time', () => {
    const [id] = makeBinders(1);
    const before = Date.now();
    useCollectionStore.getState().deleteBinder(id);
    const after = Date.now();
    expect(notice).not.toHaveBeenCalled();
    undo();
    const [items, at] = lastCall();
    expect(items).toEqual([{ kind: 'binder', id }]);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(after);
  });

  it('deleteBinders and deleteAllBinders: every restored binder in one call', () => {
    const ids = makeBinders(3);
    useCollectionStore.getState().deleteBinders(ids.slice(0, 2));
    undo();
    expect(notice).toHaveBeenCalledTimes(1);
    expect(
      lastCall()[0]
        .map((r) => r.id)
        .sort()
    ).toEqual(ids.slice(0, 2).sort());

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteAllBinders();
    undo();
    expect(notice).toHaveBeenCalledTimes(2);
    expect(
      lastCall()[0]
        .map((r) => r.id)
        .sort()
    ).toEqual([...ids].sort());
  });

  it('deleteList, deleteLists and deleteAllLists: lists, with the delete time', () => {
    const a = useCollectionStore.getState().createList('A');
    const b = useCollectionStore.getState().createList('B');
    useCollectionStore.getState().deleteList(a);
    undo();
    expect(lastCall()[0]).toEqual([{ kind: 'list', id: a }]);

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteLists([a, b]);
    undo();
    expect(
      lastCall()[0]
        .map((r) => r.id)
        .sort()
    ).toEqual([a, b].sort());

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteAllLists();
    undo();
    expect(lastCall()[0].every((r) => r.kind === 'list')).toBe(true);
    expect(notice).toHaveBeenCalledTimes(3);
  });

  it('clearing the collection: Undo asks about every list it brings back', async () => {
    const l = useCollectionStore.getState().createList('Wants');
    useCollectionStore.setState({ cards: [card] });
    const before = Date.now();
    await useCollectionStore.getState().clearCards();
    undo();
    await vi.waitFor(() => expect(notice).toHaveBeenCalled());
    const [items, at] = lastCall();
    expect(items).toEqual([{ kind: 'list', id: l }]);
    expect(at).toBeGreaterThanOrEqual(before);
  });
});
