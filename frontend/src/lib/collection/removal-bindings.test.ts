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
import { remapAllAllocations } from '@/lib/cube/remap-cube-allocations';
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

describe('one copy, one holder, and only an owned one', () => {
  const lea = (slotName: string) => ({ ...scry(slotName), id: `sf-${slotName}-LEA` });

  it('fills both decks when an untouched copy is wanted by a slot changed since', async () => {
    const cards = [
      { ...card('x', 'Sol Ring', 'LEA'), importId: 'B' },
      // Spare, and earlier than y: a slot that loses x goes back to y, not this.
      { ...card('z', 'Sol Ring', 'LEA'), importId: 'B' },
      { ...card('y', 'Sol Ring', 'LEA'), importId: 'B' },
      { ...card('q'), importId: 'A' },
    ];
    const first = deck('first', [['Sol Ring', 'y']]);
    first.cards[0].card = lea('Sol Ring');
    seed({ cards, decks: [first, deck('second', [['Sol Ring', 'x']])] });
    await collection().deleteImports(['A']);
    expect(slotCopies('second')).toEqual(['x']);
    useDecksStore.getState().setCardAllocation('first', 'first-0', null);
    undoToast();
    expect([...slotCopies('first'), ...slotCopies('second')]).toEqual(['y', 'x']);
  });

  it('leaves a slot on a copy added since, which the Undo keeps', async () => {
    seed({
      cards: [card('a'), card('b')],
      decks: [deck('one', [['Sol Ring', 'a']]), deck('two', [['Sol Ring', 'b']])],
    });
    await collection().clearCards();
    const undo = [...useToastsStore.getState().toasts].reverse().find((t) => t.onAction)!;
    await collection().replaceAllCards([card('new')]);
    remapAllAllocations(collection().cards);
    expect(slotCopies('one')).toEqual(['new']);
    undo.onAction!();
    expect([...slotCopies('one'), ...slotCopies('two')]).toEqual(['new', 'b']);
    expect(collection().cards.map((c) => c.copyId)).toEqual(['a', 'b', 'new']);
  });

  const only = (c: EnrichedCard, importId: string) => ({ ...c, importId });

  it('hands a slot changed since its own choice back when the Undo moved it', async () => {
    seed({
      cards: [
        card('x', 'Sol Ring', 'LEA'),
        card('y', 'Sol Ring', 'LEA'),
        card('n', 'Sol Ring', 'LEA'),
        only(card('q'), 'A'),
      ],
      decks: [deck('first', [['Sol Ring', 'x']]), deck('second', [['Sol Ring', 'q']])],
    });
    await collection().deleteImports(['A']);
    useDecksStore.getState().setCardAllocation('first', 'first-0', 'n');
    undoToast();
    expect([...slotCopies('first'), ...slotCopies('second')]).toEqual(['n', 'q']);
  });

  it('gives a slot added since the stand-in when the Undo takes its copy back', async () => {
    seed({
      cards: [only(card('a'), 'A'), card('b')],
      decks: [deck('zero', []), deck('one', [['Sol Ring', 'a']])],
    });
    await collection().deleteImports(['A']);
    useDecksStore.getState().addCard('zero', scry('Sol Ring'));
    undoToast();
    expect([...slotCopies('zero'), ...slotCopies('one')]).toEqual(['b', 'a']);
  });

  it('does not write a copy the slot held that was already gone', () => {
    seed({ cards: [card('a'), card('b')], decks: [deck('one', [['Sol Ring', 'ghost']])] });
    const undo = remove(['a']);
    expect(slotCopies('one')).toEqual(['b']);
    undo();
    expect(slotCopies('one')).toEqual(['b']);
  });

  it('does not write a pin that names no copy', () => {
    const cards = [card('a'), card('b', 'Forest')];
    const b = binder(cards, { pinnedCopyIds: ['b'] });
    seed({ cards, binders: [{ ...b, pinnedCopyIds: ['b', 'ghost'] }] });
    const undo = remove(['a']);
    useCollectionStore.setState({
      binders: [{ ...collection().binders[0], pinnedCopyIds: ['b', 'ghost'] }],
    });
    undo();
    expect(collection().binders[0].pinnedCopyIds).toEqual(['b']);
  });

  it('keeps the printing a slot the removal left alone was holding', () => {
    seed({
      cards: [card('x', 'Sol Ring', 'LEA'), card('q')],
      decks: [deck('one', [['Sol Ring', 'x']])],
    });
    const undo = remove(['q']);
    undo();
    expect(slotCopies('one')).toEqual(['x']);
  });

  it('keeps a pin added since on a list the removal left alone', () => {
    const cards = [card('a'), card('x', 'Forest'), card('y', 'Opt')];
    seed({ cards, binders: [binder(cards, { pinnedCopyIds: ['x'] })] });
    const undo = remove(['a']);
    useCollectionStore.getState().pinCardToBinder('b', 'y');
    undo();
    expect(collection().binders[0].pinnedCopyIds).toEqual(['x', 'y']);
  });

  it('gives a pin its copy back beside one pinned since', () => {
    const cards = [card('a'), card('b'), card('c')];
    seed({ cards, binders: [binder(cards, { pinnedCopyIds: ['a'] })] });
    const undo = remove(['a']);
    useCollectionStore.getState().pinCardToBinder('b', 'c');
    undo();
    expect(collection().binders[0].pinnedCopyIds).toEqual(['a', 'c']);
  });

  it('writes a seat that takes over the copy a later slot gives up', () => {
    seed({
      cards: [card('a'), card('b')],
      decks: [
        deck('one', [['Sol Ring', 'b']]),
        deck('two', [], { commander: scry('Sol Ring'), commanderAllocatedCopyId: 'a' }),
      ],
    });
    const undo = remove(['a', 'b']);
    undo();
    expect(slotCopies('one')).toEqual(['b']);
    expect(deckById('two').commanderAllocatedCopyId).toBe('a');
  });

  it('finds a cube pick by its card after the picks are renumbered', () => {
    seed({
      cards: [card('a'), card('f', 'Forest')],
      cubes: [
        cube([
          ['Sol Ring', 'a'],
          ['Forest', 'f'],
        ]),
      ],
    });
    const undo = remove(['a', 'f']);
    const kept = useCubeStore.getState().saved[0].picks[1];
    useCubeStore.getState().updateSaved('cube', { picks: [{ ...kept, slotId: '0' }] });
    undo();
    expect(pickCopies()).toEqual(['f']);
  });
});

describe('two removals undone oldest first', () => {
  const three = () => [card('a'), card('b'), card('c')];

  it('ends on the copy the slot started with', () => {
    seed({ cards: three(), decks: [deck('one', [['Sol Ring', 'a']])] });
    const first = remove(['a']);
    const second = remove(['b']);
    expect(slotCopies('one')).toEqual(['c']);
    first();
    second();
    expect(slotCopies('one')).toEqual(['a']);
  });

  it('ends on the pin the binder started with', () => {
    const cards = three();
    seed({ cards, binders: [binder(cards, { pinnedCopyIds: ['a'] })] });
    const first = remove(['a']);
    const second = remove(['b']);
    expect(collection().binders[0].pinnedCopyIds).toEqual(['c']);
    first();
    second();
    expect(collection().binders[0].pinnedCopyIds).toEqual(['a']);
  });

  it('leaves a choice made between the two Undos', () => {
    seed({
      cards: [...three(), card('n', 'Sol Ring', 'LEA')],
      decks: [deck('one', [['Sol Ring', 'a']])],
    });
    const first = remove(['a']);
    const second = remove(['b']);
    first();
    useDecksStore.getState().setCardAllocation('one', 'one-0', 'n');
    second();
    expect(slotCopies('one')).toEqual(['n']);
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
