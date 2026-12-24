// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
/**
 * E1242: an Undo of a removal puts back the deck slot, commander seat, cube
 * pick and binder pin each copy held, one at a time, and only where nothing
 * newer has changed it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import type { BinderDef, EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore, type SavedCube } from '@/store/cube';
import { useToastsStore } from '@/store/toasts';
import { printingFinishKey } from './collection-mutations';
import { buildAllocationMap } from './allocations';
import { holdBindings } from './removal-bindings';

vi.mock('@/lib/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync')>()),
  persistDecksState: vi.fn().mockResolvedValue(undefined),
  persistCubesState: vi.fn().mockResolvedValue(undefined),
  persistBindersState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/sync/local-cards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync/local-cards')>()),
  saveCollection: async () => {},
  clearCollection: async () => {},
}));

const card = (copyId: string, name = 'Sol Ring', set = 'CMR'): EnrichedCard =>
  ({
    copyId,
    name,
    oracleId: `o-${name}`,
    scryfallId: `sf-${name}-${set}`,
    setCode: set,
    collectorNumber: '1',
    finish: 'nonfoil',
    foil: false,
    purchasePrice: 1,
    rarity: 'common',
    importId: 'imp',
  }) as EnrichedCard;

const scry = (name: string) =>
  ({ id: `sf-${name}-CMR`, name, oracle_id: `o-${name}` }) as ScryfallCard;

function deck(id: string, slots: Array<[string, string | null]>, o: Partial<Deck> = {}): Deck {
  return {
    id,
    name: id,
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: slots.map(([name, copyId], i) => ({
      slotId: `${id}-${i}`,
      card: scry(name),
      allocatedCopyId: copyId,
    })),
    sideboard: [],
    considering: [],
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
    ...o,
  } as Deck;
}

const cube = (picks: Array<[string, string | null]>): SavedCube =>
  ({
    id: 'cube',
    name: 'Cube',
    size: picks.length,
    cube: { picks: [] },
    isPhysical: true,
    savedAt: 0,
    picks: picks.map(([name, copyId], i) => ({
      slotId: String(i),
      card: { name, oracleId: `o-${name}` },
      allocatedCopyId: copyId,
      printingFinishKey: `sf-${name}-CMR:nonfoil`,
    })),
  }) as unknown as SavedCube;

function binder(cards: EnrichedCard[], o: Partial<BinderDef>): BinderDef {
  const keys = (ids: readonly string[] = []) =>
    ids.map((id) => printingFinishKey(cards.find((c) => c.copyId === id)!));
  return {
    id: 'b',
    name: 'B',
    position: 0,
    filterGroups: [],
    sorts: [],
    ...o,
    pinnedKeys: keys(o.pinnedCopyIds),
    excludedKeys: keys(o.excludedCopyIds),
    manualKeys: keys(o.manualOrder),
  } as unknown as BinderDef;
}

const collection = () => useCollectionStore.getState();
const deckById = (id: string) => useDecksStore.getState().decks.find((d) => d.id === id)!;
const slotCopies = (id: string) => deckById(id).cards.map((c) => c.allocatedCopyId);
const pickCopies = () => useCubeStore.getState().saved[0].picks.map((p) => p.allocatedCopyId);

/** Remove the copies the way the table does, and return its Undo. */
function remove(ids: string[]) {
  const gone = new Set(ids);
  const before = collection().cards;
  const held = holdBindings(useCollectionStore);
  void collection().replaceAllCards(before.filter((c) => !gone.has(c.copyId)));
  const putBack = held();
  return () =>
    putBack(
      () =>
        void collection().replaceAllCards([
          ...collection().cards,
          ...before.filter((c) => gone.has(c.copyId)),
        ])
    );
}

function seed(state: {
  cards: EnrichedCard[];
  decks?: Deck[];
  cubes?: SavedCube[];
  binders?: BinderDef[];
}) {
  useDecksStore.setState({ decks: state.decks ?? [], hydrated: true });
  useCubeStore.setState({ saved: state.cubes ?? [] });
  useCollectionStore.setState({
    cards: state.cards,
    binders: state.binders ?? [],
    lists: [],
    importHistory: [{ id: 'imp', name: 'file', count: 1, format: 'plain', addedAt: 1 }],
  });
}

const undoToast = () => {
  const toast = [...useToastsStore.getState().toasts].reverse().find((t) => t.onAction);
  toast!.onAction!();
};

beforeEach(() => {
  useToastsStore.setState({ toasts: [] });
  seed({ cards: [] });
});

/** a is in a deck, b commands a second deck, c is in a cube; all are pinned. */
function seedEverywhere() {
  const cards = [card('a'), card('b'), card('c'), card('x', 'Forest')];
  seed({
    cards,
    decks: [
      deck('one', [['Sol Ring', 'a']]),
      deck('two', [], { commander: scry('Sol Ring'), commanderAllocatedCopyId: 'b' }),
    ],
    cubes: [cube([['Sol Ring', 'c']])],
    binders: [
      binder(cards, {
        pinnedCopyIds: ['a', 'b', 'c'],
        excludedCopyIds: ['x'],
        manualOrder: ['c', 'x', 'a', 'b'],
      }),
    ],
  });
}

function expectEverywhere() {
  expect(slotCopies('one')).toEqual(['a']);
  expect(deckById('two').commanderAllocatedCopyId).toBe('b');
  expect(pickCopies()).toEqual(['c']);
  const b = collection().binders[0];
  expect(b.pinnedCopyIds).toEqual(['a', 'b', 'c']);
  expect(b.excludedCopyIds).toEqual(['x']);
  expect(b.manualOrder).toEqual(['c', 'x', 'a', 'b']);
}

describe('undo of a removal', () => {
  it('gives every copy back its slot, seat, pick and pin', () => {
    seedEverywhere();
    const undo = remove(['a', 'b', 'c', 'x']);
    expect(slotCopies('one')).toEqual([null]);
    expect(collection().binders[0].pinnedCopyIds).toEqual([]);
    undo();
    expectEverywhere();
  });

  it('moves a slot back off the copy that stood in', () => {
    seed({ cards: [card('a'), card('b')], decks: [deck('one', [['Sol Ring', 'a']])] });
    const undo = remove(['a']);
    expect(slotCopies('one')).toEqual(['b']);
    undo();
    expect(slotCopies('one')).toEqual(['a']);
  });

  it('keeps a release or a removed slot made since', () => {
    seed({
      cards: [card('a'), card('b'), card('c'), card('spare')],
      decks: [
        deck('one', [
          ['Sol Ring', 'a'],
          ['Sol Ring', 'b'],
          ['Sol Ring', 'c'],
        ]),
      ],
    });
    const undo = remove(['a', 'b', 'c']);
    expect(slotCopies('one')).toEqual(['spare', null, null]);

    const decks = useDecksStore.getState();
    decks.releaseCopy('one', { slotId: 'one-1' });
    decks.removeCard('one', 'one-2');
    undo();

    expect(deckById('one').cards.map((c) => [c.slotId, c.allocatedCopyId])).toEqual([
      ['one-0', 'a'],
      ['one-1', null],
    ]);
    expect(deckById('one').cards[1].released).toBe(true);
  });

  it('leaves a slot the person gave another copy since', () => {
    seed({
      cards: [card('a'), card('b'), card('n', 'Sol Ring', 'LEA')],
      decks: [deck('one', [['Sol Ring', 'a']])],
    });
    const undo = remove(['a']);
    useDecksStore.getState().setCardAllocation('one', 'one-0', 'n');
    undo();
    expect(slotCopies('one')).toEqual(['n']);
  });

  it('does not bring back a pin the person removed since', () => {
    const cards = [card('a'), card('b')];
    seed({ cards, binders: [binder(cards, { pinnedCopyIds: ['a'] })] });
    const undo = remove(['a']);
    expect(collection().binders[0].pinnedCopyIds).toEqual(['b']);
    useCollectionStore.setState({
      binders: [{ ...collection().binders[0], pinnedCopyIds: [], pinnedKeys: [] }],
    });
    undo();
    expect(collection().binders[0].pinnedCopyIds).toEqual([]);
  });
});

describe('the store removals with an Undo', () => {
  it('clear collection', async () => {
    seedEverywhere();
    await collection().clearCards();
    undoToast();
    expectEverywhere();
  });

  it('delete an import', async () => {
    seedEverywhere();
    await collection().deleteImports(['imp']);
    undoToast();
    expectEverywhere();
  });

  it('delete one import while another copy stays to stand in', async () => {
    const cards = [card('a'), { ...card('b'), importId: 'kept' }];
    seed({
      cards,
      decks: [deck('one', [['Sol Ring', 'a']])],
      binders: [binder(cards, { pinnedCopyIds: ['a'] })],
    });
    await collection().deleteImports(['imp']);
    expect(slotCopies('one')).toEqual(['b']);
    undoToast();
    expect(slotCopies('one')).toEqual(['a']);
    expect(collection().binders[0].pinnedCopyIds).toEqual(['a']);
  });
});

/**
 * Random collections, decks, a cube and binder refs; random removals; random
 * newer changes; Undo. The model is one table of holder to copy: a holder
 * changed since the removal keeps what it has, every other one goes back.
 */
describe('random removals against a model', () => {
  let state = 1;
  const rand = (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  const chance = (p: number) => rand(100) < p;
  const sample = <T>(list: readonly T[], p: number) => list.filter(() => chance(p));
  const NAMES = ['Sol Ring', 'Forest', 'Opt'];

  const holders = (): Map<string, string | null> => {
    const out = new Map<string, string | null>();
    for (const d of useDecksStore.getState().decks) {
      for (const c of d.cards) out.set(c.slotId, c.released ? 'released' : c.allocatedCopyId);
      if (d.commander) out.set(`${d.id}:commander`, d.commanderAllocatedCopyId);
    }
    useCubeStore
      .getState()
      .saved[0].picks.forEach((p, i) => out.set(`pick${i}`, p.allocatedCopyId));
    return out;
  };
  const refs = () =>
    collection().binders.map((b) => [b.pinnedCopyIds, b.excludedCopyIds, b.manualOrder]);

  function seedRandom(run: number) {
    state = run;
    const cards = Array.from({ length: 3 + rand(10) }, (_, i) =>
      card(`c${i}`, NAMES[rand(3)], chance(70) ? 'CMR' : 'LEA')
    );
    const free = [...cards];
    const take = (name: string) => {
      const i = free.findIndex((c) => c.name === name);
      return i < 0 || chance(25) ? null : free.splice(i, 1)[0].copyId;
    };
    const slots = (): Array<[string, string | null]> =>
      Array.from({ length: rand(4) }, () => {
        const name = NAMES[rand(3)];
        return [name, take(name)];
      });
    const decks = [deck('one', slots()), deck('two', slots())];
    decks[1].commander = scry('Sol Ring');
    decks[1].commanderAllocatedCopyId = take('Sol Ring');
    const picks = slots();
    const binders = ['p', 'q'].map((id) => {
      const ids = () => sample(cards, 30).map((c) => c.copyId);
      return binder(cards, {
        id,
        pinnedCopyIds: ids(),
        excludedCopyIds: ids(),
        manualOrder: ids(),
      });
    });
    seed({ cards, decks, cubes: [cube(picks)], binders });
  }

  it('returns exactly what was there when nothing else changed', () => {
    for (let run = 1; run <= 400; run++) {
      seedRandom(run);
      const before = holders();
      const pins = refs();
      const undo = remove(sample(collection().cards, 45).map((c) => c.copyId));
      undo();
      expect(holders(), `run ${run}`).toEqual(before);
      expect(refs(), `run ${run}`).toEqual(pins);
    }
  });

  it('keeps every newer change and puts the rest back', () => {
    for (let run = 1000; run < 1400; run++) {
      seedRandom(run);
      const before = holders();
      const undo = remove(sample(collection().cards, 45).map((c) => c.copyId));

      // Newer changes: release slots, or hand them a copy that is free now.
      const newer = new Set<string>();
      const decks = () => useDecksStore.getState();
      for (const d of decks().decks) {
        for (const c of d.cards) {
          if (!chance(25)) continue;
          const claimed = buildAllocationMap(decks().decks, useCubeStore.getState().saved);
          const spare = collection().cards.find(
            (x) => x.name === c.card.name && !claimed.has(x.copyId)
          );
          if (spare) decks().setCardAllocation(d.id, c.slotId, spare.copyId);
          else decks().releaseCopy(d.id, { slotId: c.slotId });
          newer.add(c.slotId);
        }
      }
      const atUndo = holders();
      undo();

      const after = holders();
      // A newer claim on a copy wins over giving it back.
      const taken = new Set([...newer].map((key) => atUndo.get(key)));
      for (const [key, copy] of before) {
        const kept = newer.has(key) || (!!copy && copy !== 'released' && taken.has(copy));
        expect(after.get(key), `run ${run} ${key}`).toBe(kept ? atUndo.get(key) : copy);
      }
      const held = [...after.values()].filter((v) => v && v !== 'released');
      expect(new Set(held).size, `run ${run} double claim`).toBe(held.length);
    }
  });
});
