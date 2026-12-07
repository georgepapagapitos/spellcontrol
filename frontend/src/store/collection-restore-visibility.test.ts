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
import type { EnrichedCard, UploadResponse } from '../types';

// Every Undo that brings a binder or list back asks, once, whether the delete
// took it off its public page (E401). An Undo that restores neither asks
// nothing, so it costs no request.

const undo = () => {
  const t = useToastsStore.getState().toasts.find((x) => x.actionLabel === 'Undo');
  expect(t).toBeDefined();
  t!.onAction!();
};
type Call = [string, Array<{ id: string; name: string }>];
const lastCall = () => notice.mock.calls.at(-1) as unknown as Call;
const idsOf = (c: Call) => c[1].map((r) => r.id).sort();

const card = (copyId: string, importId: string): EnrichedCard => ({
  copyId,
  importId,
  name: 'Sol Ring',
  setCode: 'CMR',
  setName: 'Commander Legends',
  collectorNumber: '1',
  rarity: 'uncommon',
  scryfallId: `sf-${copyId}`,
  purchasePrice: 1,
  sourceCategory: '',
  sourceFormat: 'plain',
  foil: false,
  finish: 'nonfoil',
  oracleId: 'oracle-solring',
});
const history = (id: string) => ({ id, name: `${id}.csv`, count: 1, format: '', addedAt: 1 });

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
  it('deleteBinder: the binder, with its name', () => {
    const [id] = makeBinders(1);
    useCollectionStore.getState().deleteBinder(id);
    expect(notice).not.toHaveBeenCalled();
    undo();
    expect(notice).toHaveBeenCalledTimes(1);
    const [kind, items] = lastCall();
    expect(kind).toBe('binder');
    expect(items.map((b) => [b.id, b.name])).toEqual([[id, 'B0']]);
  });

  it('deleteBinders and deleteAllBinders: every restored binder in one call', () => {
    const ids = makeBinders(3);
    useCollectionStore.getState().deleteBinders(ids.slice(0, 2));
    undo();
    expect(notice).toHaveBeenCalledTimes(1);
    expect(idsOf(lastCall())).toEqual(ids.slice(0, 2).sort());

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteAllBinders();
    undo();
    expect(notice).toHaveBeenCalledTimes(2);
    expect(idsOf(lastCall())).toEqual([...ids].sort());
  });

  it('deleteList, deleteLists and deleteAllLists: lists, one call each', () => {
    const a = useCollectionStore.getState().createList('A');
    const b = useCollectionStore.getState().createList('B');
    useCollectionStore.getState().deleteList(a);
    undo();
    expect(lastCall()[0]).toBe('list');
    expect(idsOf(lastCall())).toEqual([a]);

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteLists([a, b]);
    undo();
    expect(idsOf(lastCall())).toEqual([a, b].sort());

    useToastsStore.setState({ toasts: [] });
    useCollectionStore.getState().deleteAllLists();
    undo();
    expect(lastCall()[0]).toBe('list');
    expect(notice).toHaveBeenCalledTimes(3);
  });

  it('clearing the collection: Undo asks about every list it brings back', async () => {
    const l = useCollectionStore.getState().createList('Wants');
    useCollectionStore.setState({ cards: [card('c1', 'i1')], importHistory: [history('i1')] });
    await useCollectionStore.getState().clearCards();
    undo();
    await vi.waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
    expect(lastCall()[0]).toBe('list');
    expect(idsOf(lastCall())).toEqual([l]);
  });

  it('removing the last import wipes the lists, so its Undo asks too', async () => {
    const l = useCollectionStore.getState().createList('Wants');
    useCollectionStore.setState({ cards: [card('c1', 'i1')], importHistory: [history('i1')] });
    await useCollectionStore.getState().deleteImports(['i1']);
    undo();
    await vi.waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
    expect(idsOf(lastCall())).toEqual([l]);
  });

  it('removing one of two imports deletes no list: its Undo asks nothing', async () => {
    useCollectionStore.getState().createList('Wants');
    useCollectionStore.setState({
      cards: [card('c1', 'i1'), card('c2', 'i2')],
      importHistory: [history('i1'), history('i2')],
    });
    await useCollectionStore.getState().deleteImports(['i1']);
    undo();
    await vi.waitFor(() => expect(useCollectionStore.getState().cards).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(notice).not.toHaveBeenCalled();
  });

  it('a replace import keeps the lists: its Undo asks nothing', async () => {
    useCollectionStore.getState().createList('Wants');
    useCollectionStore.setState({ cards: [card('c1', 'i1')], importHistory: [history('i1')] });
    const incoming = card('c9', '');
    const response: UploadResponse = {
      cards: [incoming],
      totalRows: 1,
      scryfallHits: 1,
      scryfallMisses: 0,
      unresolvedNames: [],
      fetchErrors: [],
      malformedRows: [],
      skippedUnownedRows: 0,
      clampedRows: 0,
      detectedFormat: 'plain',
    };
    await useCollectionStore.getState().importCards(response, 'new.csv', 'replace');
    const t = useToastsStore.getState().toasts.find((x) => x.actionLabel === 'Undo');
    expect(t?.message).toBe('Collection replaced on import.');
    t!.onAction!();
    await vi.waitFor(() =>
      expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['c1'])
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(notice).not.toHaveBeenCalled();
  });
});
