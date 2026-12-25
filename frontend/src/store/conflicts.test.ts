import { describe, it, expect, beforeEach } from 'vitest';
import { useConflictsStore, conflictQueue, type DeckConflict } from './conflicts';
import { setSettledOwner } from '@/lib/sync/settled-owner';
import type { Deck } from './decks';

const deck = (id: string, name: string): Deck => ({ id, name }) as unknown as Deck;

const makeConflict = (id: string): DeckConflict => ({
  id,
  localDeck: deck(id, 'mine'),
  serverDeck: deck(id, 'theirs'),
  serverRev: 1,
  detectedAt: 0,
});

beforeEach(() => {
  setSettledOwner('u1');
  useConflictsStore.setState({ queue: [] });
});

describe('useConflictsStore', () => {
  it('starts empty', () => {
    expect(useConflictsStore.getState().queue).toEqual([]);
  });

  it('push appends conflicts, preserving order', () => {
    useConflictsStore.getState().push([makeConflict('d-1'), makeConflict('d-2')]);
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d-1', 'd-2']);
  });

  it('push replaces an already-queued conflict for the same deck, where it stands', () => {
    useConflictsStore.getState().push([makeConflict('d-1'), makeConflict('d-2')]);
    useConflictsStore.getState().push([{ ...makeConflict('d-1'), detectedAt: 99 }]);
    const queue = useConflictsStore.getState().queue;
    expect(queue.map((c) => [c.id, c.detectedAt])).toEqual([
      ['d-1', 99],
      ['d-2', 0],
    ]);
  });

  it('dismiss removes only the matching conflict', () => {
    useConflictsStore.getState().push([makeConflict('d-1'), makeConflict('d-2')]);
    useConflictsStore.getState().dismiss('d-1');
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d-2']);
  });

  it('clear empties the queue', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    useConflictsStore.getState().clear();
    expect(useConflictsStore.getState().queue).toEqual([]);
  });

  it('conflictQueue.push is the imperative equivalent of the store action', () => {
    conflictQueue.push([makeConflict('d-1')]);
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d-1']);
  });
});

describe('an offer and its account', () => {
  it.each([null, 'u2'])('drops the queue when this tab is for %s', (next) => {
    conflictQueue.push([makeConflict('d-1')]);
    setSettledOwner('u1');
    expect(useConflictsStore.getState().queue).toHaveLength(1);
    setSettledOwner(next);
    expect(useConflictsStore.getState().queue).toEqual([]);
  });
});
