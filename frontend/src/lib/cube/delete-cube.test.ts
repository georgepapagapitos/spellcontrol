import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useCubeStore, type SavedCube } from '@/store/cube';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';
import { installCubeClaimHeal } from './remap-cube-allocations';
import { deleteCube } from './delete-cube';
import type { EnrichedCard } from '@/types';

// E1199: Undo after deleting a physical cube put its old bindings back at the
// front of the list, so the claim heal took the copies from the NEWER cube.
const copy = (copyId: string) =>
  ({ copyId, name: 'Bolt', scryfallId: 's', finish: 'nonfoil', foil: false }) as EnrichedCard;
const cube = (id: string, copyId: string | null) =>
  ({
    id,
    name: id,
    size: 180,
    cube: { size: 180, picks: [] },
    isPhysical: true,
    savedAt: 0,
    picks: [
      {
        slotId: '0',
        card: { name: 'Bolt', oracleId: 'o' },
        allocatedCopyId: copyId,
        printingFinishKey: null,
      },
    ],
  }) as unknown as SavedCube;
const deck = {
  id: 'd',
  name: 'D',
  cards: [{ slotId: 's', card: { name: 'Bolt' }, allocatedCopyId: 'c1' }],
  sideboard: [],
  considering: [],
  commander: null,
  partnerCommander: null,
} as unknown as Deck;

const held = (id: string) =>
  useCubeStore.getState().saved.find((c) => c.id === id)!.picks[0].allocatedCopyId;
const messages = () => useToastsStore.getState().toasts.map((t) => t.message);
const heal = () => Promise.resolve();

async function deleteTakeUndo(take: () => void) {
  deleteCube('old');
  const undo = useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo')!;
  take();
  await heal();
  undo.onAction!();
  await heal();
}
const newerCube = () => useCubeStore.setState((s) => ({ saved: [cube('new', 'c1'), ...s.saved] }));
const byDeck = () => useDecksStore.setState({ decks: [deck] });

beforeAll(() => installCubeClaimHeal());
beforeEach(() => {
  useDecksStore.setState({ decks: [] });
  useCubeStore.setState({ saved: [cube('old', 'c1')] });
  useCollectionStore.setState({ cards: [copy('c1')] });
  useToastsStore.setState({ toasts: [] });
});

describe('undoing a cube delete', () => {
  it('gets its copy back when nothing took it', async () => {
    await deleteTakeUndo(() => {});
    expect(held('old')).toBe('c1');
  });

  it.each([
    ['cube', newerCube],
    ['deck', byDeck],
  ])('leaves a copy a later %s took, and says so', async (_who, take) => {
    await deleteTakeUndo(take);
    expect(held('old')).toBeNull();
    if (_who === 'cube') expect(held('new')).toBe('c1');
    expect(messages()).toContain("Restored old, but 1 card has no free copy and isn't reserved.");
  });

  it.each([
    ['cube', newerCube],
    ['deck', byDeck],
  ])('takes another free copy when a later %s took its own', async (_who, take) => {
    useCollectionStore.setState({ cards: [copy('c1'), copy('c2')] });
    await deleteTakeUndo(take);
    expect(held('old')).toBe('c2');
    expect(messages().some((m) => m.startsWith('Restored'))).toBe(false);
  });

  it('leaves a pick that had no copy without one', async () => {
    useCubeStore.setState({ saved: [cube('old', null)] });
    await deleteTakeUndo(() => {});
    expect(held('old')).toBeNull();
  });
});
