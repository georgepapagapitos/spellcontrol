// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/social/restored-visibility', () => ({ noticeRestoredPrivate: vi.fn() }));

import { flushSync } from '@/lib/sync';
import { useCollectionStore } from './collection';
import { useToastsStore } from './toasts';

// E1198: routing is first-match, so an Undo that brings a binder back in the
// wrong place moves cards between binders. Undo must keep the order the user had
// whichever toast is pressed first.

const store = () => useCollectionStore.getState();
const names = () => [...store().binders].sort((a, b) => a.position - b.position).map((b) => b.name);
const listNames = () => [...store().lists].sort((a, b) => a.order - b.order).map((l) => l.name);

beforeEach(() => {
  useToastsStore.setState({ toasts: [] });
  useCollectionStore.setState({ binders: [], lists: [], hydrating: false });
});
afterEach(() => flushSync());

const add = (name: string) =>
  store().createBinder({
    name,
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#888',
  }).id;

/** Deletes and hands back that delete's own Undo. */
function deleting(run: () => void): () => void {
  useToastsStore.setState({ toasts: [] });
  run();
  const undo = useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
  return undo!.onAction!;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((x, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest])
  );
}

const ALL = ['A', 'B', 'C', 'D'];
const orders = permutations(ALL).flatMap((p) => [p.slice(0, 2), p.slice(0, 3)]);

describe('Undo of binder and list deletes', () => {
  it('restores the order whichever deletes are undone first', () => {
    for (const deleted of orders) {
      for (const undoOrder of permutations(deleted)) {
        useCollectionStore.setState({ binders: [] });
        const ids = Object.fromEntries(ALL.map((n) => [n, add(n)]));
        const undo = Object.fromEntries(
          deleted.map((n) => [n, deleting(() => store().deleteBinder(ids[n]))])
        );
        for (const n of undoOrder) undo[n]();
        expect(names(), `delete ${deleted} undo ${undoOrder}`).toEqual(ALL);
        expect(
          store()
            .binders.map((b) => b.position)
            .sort()
        ).toEqual([0, 1, 2, 3]);
      }
    }
  });

  it('keeps a reorder and a new binder made between the deletes and the Undo', () => {
    const [a, , c, d] = ALL.map(add);
    const undoA = deleting(() => store().deleteBinder(a));
    store().moveBinder(d, 'up'); // B D C
    const undoC = deleting(() => store().deleteBinder(c));
    add('E'); // B D E
    undoA();
    undoC();
    expect(names()).toEqual(['A', 'B', 'D', 'C', 'E']);
  });

  it('does not bring a binder back twice', () => {
    const [a] = ALL.map(add);
    const undo = deleting(() => store().deleteBinder(a));
    undo();
    undo();
    expect(names()).toEqual(ALL);
  });

  it('restores list order the same way', () => {
    for (const undoOrder of permutations(['A', 'B'])) {
      useCollectionStore.setState({ lists: [] });
      const ids = Object.fromEntries(ALL.map((n) => [n, store().createList(n)]));
      const undo = Object.fromEntries(
        ['A', 'B'].map((n) => [n, deleting(() => store().deleteList(ids[n]))])
      );
      for (const n of undoOrder) undo[n]();
      expect(listNames(), `undo ${undoOrder}`).toEqual(ALL);
    }
  });
});
