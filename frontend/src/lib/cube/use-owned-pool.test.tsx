// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore, type SavedCube } from '@/store/cube';
import { DEFAULT_POOL_FILTERS } from './pool-filters';
import { useOwnedCubePool } from './use-owned-pool';
import type { EnrichedCard } from '@/types';

// E1199: rebuilding a physical cube may reuse its own reserved copies, and no
// one else's.
const copy = (copyId: string, name: string) =>
  ({ copyId, name, rarity: 'rare', finish: 'nonfoil', foil: false }) as EnrichedCard;
const cube = (id: string, copyId: string) =>
  ({
    id,
    name: id,
    isPhysical: true,
    cube: { picks: [] },
    picks: [{ slotId: '0', card: { name: id, oracleId: id }, allocatedCopyId: copyId }],
  }) as unknown as SavedCube;

function names(source: 'available' | 'spares', copies: number) {
  const cards = ['Mine', 'Theirs', 'Decked'].flatMap((n) =>
    Array.from({ length: copies }, (_, i) => copy(`${n}-${i}`, n))
  );
  useCollectionStore.setState({ cards });
  const filters = { ...DEFAULT_POOL_FILTERS, source };
  return renderHook(() => useOwnedCubePool(filters, 'mine')).result.current.uniqueNames;
}

beforeEach(() => {
  useCubeStore.setState({ saved: [cube('mine', 'Mine-0'), cube('theirs', 'Theirs-0')] });
  useDecksStore.setState({
    decks: [
      {
        id: 'd',
        name: 'D',
        cards: [{ slotId: 's', card: { name: 'Decked' }, allocatedCopyId: 'Decked-0' }],
        sideboard: [],
        commander: null,
        partnerCommander: null,
      } as unknown as Deck,
    ],
  });
});

describe('useOwnedCubePool for the cube being edited', () => {
  it('counts its own copy as available', () => {
    expect(names('available', 1)).toEqual(['Mine']);
  });

  it('counts its own copy as spare, and no other claim', () => {
    expect(names('spares', 2)).toEqual(['Mine']);
  });
});
