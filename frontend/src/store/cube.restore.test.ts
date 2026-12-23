import { beforeEach, describe, expect, it } from 'vitest';
import { useCubeStore, type SavedCube } from './cube';
import type { Deck } from './decks';
import type { EnrichedCard } from '../types';

// E1199: Undo after a rebuild gives the old reservations back, except a copy
// something else took in the meantime.
const card = {
  name: 'Bolt',
  oracleId: 'o',
  colors: ['R'],
  cmc: 1,
  typeLine: 'Instant',
  role: null,
};
const slot = (allocatedCopyId: string | null) => ({
  slotId: '0',
  card,
  allocatedCopyId,
  printingFinishKey: null,
});
const cube = (id: string, copy: string | null): SavedCube =>
  ({
    id,
    name: id,
    size: 180,
    cube: { size: 180, picks: [], byBucket: {}, targetByBucket: {}, gaps: [] },
    picks: copy ? [slot(copy)] : [],
    isPhysical: true,
    savedAt: 0,
  }) as unknown as SavedCube;
const collection = [{ copyId: 'c1', name: 'Bolt' }] as EnrichedCard[];
const deck = {
  id: 'd',
  name: 'D',
  cards: [{ slotId: 's', card: { name: 'Bolt' }, allocatedCopyId: 'c1' }],
  sideboard: [],
  commander: null,
  partnerCommander: null,
} as unknown as Deck;

const bound = () => useCubeStore.getState().saved[0].picks[0].allocatedCopyId;

describe('restoreCube', () => {
  const before = cube('a', 'c1');
  beforeEach(() => useCubeStore.setState({ saved: [cube('a', null)] }));

  it('rebinds a copy that is still free', () => {
    useCubeStore.getState().restoreCube(before, collection, []);
    expect(bound()).toBe('c1');
  });

  it('leaves a copy a deck took with the deck', () => {
    useCubeStore.getState().restoreCube(before, collection, [deck]);
    expect(bound()).toBeNull();
  });

  it('leaves a copy another cube took with that cube', () => {
    useCubeStore.setState({ saved: [cube('a', null), cube('b', 'c1')] });
    useCubeStore.getState().restoreCube(before, collection, []);
    expect(bound()).toBeNull();
  });
});

// E1199: undoing a removal bound the old copy without looking, so one physical
// card could be reserved twice.
describe('undoing a removal', () => {
  const was = { index: 0, reason: 'x', slot: slot('c1') };
  const undo = (decks: Deck[] = []) =>
    useCubeStore.getState().addPick('a', card, collection, decks, was);
  const reserved = () => useCubeStore.getState().saved[0].picks[0].allocatedCopyId;
  beforeEach(() => useCubeStore.setState({ saved: [cube('a', null)] }));

  it('gives the copy back when it is still free', () => {
    undo();
    expect(reserved()).toBe('c1');
  });

  it('leaves it with the deck that took it', () => {
    undo([deck]);
    expect(reserved()).toBeNull();
  });

  it('leaves it with the cube that took it', () => {
    useCubeStore.setState({ saved: [cube('a', null), cube('b', 'c1')] });
    undo();
    expect(reserved()).toBeNull();
  });
});
