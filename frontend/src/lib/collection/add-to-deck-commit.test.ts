// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
/**
 * The collection add's Undo is targeted: it removes only the slots the add
 * made and re-binds only the slots, seats and cube picks it emptied. Under
 * last-write-wins sync a whole-row snapshot would wipe whatever another tab
 * or device changed in those decks and cubes while the toast was up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore, type CubePickSlot, type SavedCube } from '@/store/cube';
import { buildAllocationMap, donorForCopy } from './allocations';
import { commitAddToDeck } from './add-to-deck-commit';

vi.mock('@/lib/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync')>()),
  persistDecksState: vi.fn().mockResolvedValue(undefined),
}));

const sf = (name: string) => ({ id: `sf-${name}`, name }) as ScryfallCard;

function deck(id: string, o: Partial<Deck> & { main?: Array<[string, string | null]> } = {}): Deck {
  const { main = [], ...rest } = o;
  return {
    id,
    name: id,
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: main.map(([name, copyId], i) => ({
      slotId: `${id}-${i}`,
      card: sf(name),
      allocatedCopyId: copyId,
    })),
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
    ...rest,
  } as Deck;
}

const pick = (slotId: string, name: string, copyId: string | null): CubePickSlot => ({
  slotId,
  card: { name } as never,
  allocatedCopyId: copyId,
  printingFinishKey: copyId ? `sf-${name}:nonfoil` : null,
});

function cube(picks: CubePickSlot[]): SavedCube {
  return {
    id: 'cube',
    name: 'Vintage Cube',
    size: 540,
    cube: { picks: [] } as never,
    picks,
    isPhysical: true,
    savedAt: 0,
  } as SavedCube;
}

const deckById = (id: string) => useDecksStore.getState().decks.find((d) => d.id === id)!;
const cubePicks = () => useCubeStore.getState().saved[0].picks;

/** Move `copyId` into the target deck the way the sheet does. */
function moveInto(target: string, copyId: string, name: string) {
  const s = useDecksStore.getState();
  const donor = donorForCopy(
    copyId,
    s.decks,
    buildAllocationMap(s.decks, useCubeStore.getState().saved)
  )!;
  return commitAddToDeck({
    deckId: target,
    zone: 'cards',
    entries: [{ card: sf(name), copyId }],
    pulls: [donor],
  });
}

beforeEach(() => {
  useDecksStore.setState({ decks: [], hydrated: true });
  useCubeStore.setState({ saved: [] });
});

describe('commitAddToDeck undo', () => {
  it('keeps edits made to the donor and the target after the move', () => {
    useDecksStore.setState({
      decks: [deck('target'), deck('donor', { main: [['Sol Ring', 'ring']] })],
    });
    const undo = moveInto('target', 'ring', 'Sol Ring');
    expect(deckById('donor').cards[0].allocatedCopyId).toBeNull();

    // Another tab edits both decks while the toast is up.
    const s = useDecksStore.getState();
    s.renameDeck('donor', 'Donor, renamed');
    s.addCard('donor', sf('Arcane Signet'));
    s.addCard('target', sf('Command Tower'));

    undo();
    const donor = deckById('donor');
    expect(donor.name).toBe('Donor, renamed');
    expect(donor.cards.map((c) => [c.card.name, c.allocatedCopyId])).toEqual([
      ['Sol Ring', 'ring'],
      ['Arcane Signet', null],
    ]);
    expect(deckById('target').cards.map((c) => c.card.name)).toEqual(['Command Tower']);
  });

  it('leaves a donor slot alone when it has taken another copy since', () => {
    useDecksStore.setState({
      decks: [deck('target'), deck('donor', { main: [['Sol Ring', 'ring']] })],
    });
    const undo = moveInto('target', 'ring', 'Sol Ring');
    useDecksStore.getState().setCardAllocation('donor', 'donor-0', 'other-ring');
    undo();
    expect(deckById('donor').cards[0].allocatedCopyId).toBe('other-ring');
    expect(deckById('target').cards).toEqual([]);
  });

  it('re-seats the copy in a commander seat, and only if the seat still wants it', () => {
    const atraxa = sf("Atraxa, Praetors' Voice");
    useDecksStore.setState({
      decks: [
        deck('target', { format: 'modern' }),
        deck('donor', { commander: atraxa, commanderAllocatedCopyId: 'atraxa' }),
      ],
    });
    const undo = moveInto('target', 'atraxa', atraxa.name);
    expect(deckById('donor').commander?.name).toBe(atraxa.name);
    expect(deckById('donor').commanderAllocatedCopyId).toBeNull();
    useDecksStore.getState().addCard('donor', sf('Sol Ring'));
    undo();
    expect(deckById('donor').commanderAllocatedCopyId).toBe('atraxa');
    expect(deckById('donor').cards.map((c) => c.card.name)).toEqual(['Sol Ring']);

    // A seat that changed hands keeps its new commander.
    const redo = moveInto('target', 'atraxa', atraxa.name);
    useDecksStore.getState().setCommander('donor', sf('Ghave, Guru of Spores'), null);
    redo();
    expect(deckById('donor').commander?.name).toBe('Ghave, Guru of Spores');
    expect(deckById('donor').commanderAllocatedCopyId).toBeNull();
  });

  it('re-claims the one cube pick and keeps every other pick as it is now', () => {
    useDecksStore.setState({ decks: [deck('target')] });
    useCubeStore.setState({
      saved: [cube([pick('0', 'Sol Ring', 'ring'), pick('1', 'Mox Pearl', 'pearl')])],
    });
    const undo = moveInto('target', 'ring', 'Sol Ring');
    expect(cubePicks()[0].allocatedCopyId).toBeNull();
    // Meanwhile the cube lets go of another pick.
    useCubeStore.getState().releaseCubePick('cube', 'pearl');
    undo();
    expect(cubePicks().map((p) => [p.slotId, p.allocatedCopyId, p.printingFinishKey])).toEqual([
      ['0', 'ring', 'sf-Sol Ring:nonfoil'],
      ['1', null, null],
    ]);
    expect(deckById('target').cards).toEqual([]);
  });

  // A pick's slotId is its position: a remove renumbers the picks below it.
  it.each([
    ['moved up a place', [pick('0', 'Sol Ring', null), pick('1', 'Mox Pearl', null)], 'Sol Ring'],
    ['gone', [pick('1', 'Mox Pearl', null)], null],
  ])('finds the released cube pick by its card when it has %s', (_, later, holder) => {
    useDecksStore.setState({ decks: [deck('target')] });
    useCubeStore.setState({
      saved: [cube([pick('0', 'Black Lotus', null), pick('1', 'Sol Ring', 'ring')])],
    });
    // Sol Ring starts at position 1; afterwards it is at 0, or not there.
    const donor = donorForCopy('ring', [], buildAllocationMap([], useCubeStore.getState().saved))!;
    const undo = commitAddToDeck({
      deckId: 'target',
      zone: 'cards',
      entries: [{ card: sf('Sol Ring'), copyId: 'ring' }],
      pulls: [donor],
    });
    useCubeStore.setState({ saved: [cube(later)] });
    undo();
    expect(
      cubePicks()
        .filter((p) => p.allocatedCopyId)
        .map((p) => p.card.name)
    ).toEqual(holder ? [holder] : []);
  });

  it('does not put a copy back that something else has claimed since', () => {
    useDecksStore.setState({
      decks: [deck('target'), deck('third'), deck('donor', { main: [['Sol Ring', 'ring']] })],
    });
    const undo = moveInto('target', 'ring', 'Sol Ring');
    // Another device moved it on from the target to a third deck.
    const s = useDecksStore.getState();
    s.removeCard('target', deckById('target').cards[0].slotId);
    s.addCard('third', sf('Sol Ring'), 'ring');
    undo();
    expect(deckById('donor').cards[0].allocatedCopyId).toBeNull();
    expect(deckById('third').cards[0].allocatedCopyId).toBe('ring');
  });
});
