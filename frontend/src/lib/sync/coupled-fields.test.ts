// @vitest-environment happy-dom
/**
 * A save rebased onto a row that changed underneath it must not store a mix
 * neither side had: fields that only make sense together come from one side
 * (E1201, field-groups.ts). The person's edits are the real store actions,
 * made between a pull's write and the stores' rebuild.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

type Row = Record<string, unknown>;

async function synced() {
  server.pageSize = 500;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  return tab;
}

/** Another device writes `theirs`; `mine` runs once this tab has it in IndexedDB. */
async function pullWithin(tab: Tab, kind: string, theirs: Row[], mine: () => unknown) {
  for (const row of theirs) put(kind, (row.id ?? row.copyId) as string, row);
  // The pull's own write is the first for this kind.
  const write = tab.estore.rewriteMany;
  let done = false;
  const spy = vi.spyOn(tab.estore, 'rewriteMany').mockImplementation(async (k, ids, build) => {
    const first = !done && k === kind;
    if (first) done = true;
    await write(k, ids, build);
    if (first) await mine();
  });
  await tab.sync.refreshNow();
  await tab.settle();
  spy.mockRestore();
  await tab.sync.refreshNow();
  await tab.settle();
  expect(done).toBe(true);
}

const onServer = (key: string) => server.rows.get(key)!.data as unknown as Row;

beforeEach(resetFake);

// ── Cubes ───────────────────────────────────────────────────────────────────

const pick = (o: string) => ({
  card: { oracleId: o, name: o, colors: [], cmc: 1, typeLine: 'Creature', manaCost: '{1}' },
  bucket: 'C',
  reason: 'r',
});
const slot = (o: string, i: number) => ({
  slotId: `${i}`,
  card: pick(o).card,
  allocatedCopyId: null,
  printingFinishKey: null,
});
const list = (names: string[]) => ({
  size: names.length,
  picks: names.map(pick),
  byBucket: { C: names.length },
  shortfall: 0,
  gaps: [],
  targetByBucket: {},
});
const cube = (names: string[], physical: boolean, more: Row = {}) => ({
  id: 'c1',
  name: 'Cube',
  size: names.length,
  cube: list(names),
  isPhysical: physical,
  savedAt: 1,
  picks: physical ? names.map(slot) : [],
  ...more,
});
const GROUP = ['cube', 'size', 'picks', 'isPhysical', 'locked', 'banned', 'settings', 'suppliers'];

describe.each([
  [
    'they rebuild, this one turns physical on',
    cube(['a', 'b'], false),
    cube(['x', 'y', 'z'], false, { name: 'Theirs' }),
    'setPhysical',
    ['c1', true, [slot('a', 0), slot('b', 1)]],
  ],
  [
    'they turn physical off, this one swaps a card',
    cube(['a', 'b'], true),
    cube(['a', 'b'], false, { name: 'Theirs' }),
    'swapPick',
    ['c1', 1, pick('n').card],
  ],
  [
    'they swap a card, this one removes another',
    cube(['a', 'b', 'c'], true),
    cube(['a', 'q', 'c'], true, { name: 'Theirs' }),
    'removePick',
    ['c1', 0],
  ],
  [
    'they ban a card, this one locks it',
    cube(['a', 'b'], true),
    cube(['b'], true, { name: 'Theirs', banned: ['a'], locked: [] }),
    'toggleLock',
    ['c1', 'a'],
  ],
] as const)('a cube: %s', (_what, base, theirs, action, args) => {
  it('takes the list and its reservations from one side, and their name', async () => {
    put('cube', 'c1', base);
    const tab = await synced();
    const { useCubeStore } = await import('@/store/cube');
    let mine: Row | undefined;
    await pullWithin(tab, 'cube', [theirs], () => {
      const state = useCubeStore.getState() as unknown as Record<string, (...a: unknown[]) => void>;
      state[action](...args);
      mine = useCubeStore.getState().saved[0] as unknown as Row;
    });
    const stored = onServer('cube:c1');
    for (const key of GROUP) expect(stored[key], key).toEqual(mine![key]);
    expect(stored.name).toBe('Theirs');
  });
});

// ── Cards ───────────────────────────────────────────────────────────────────

const printing = {
  ...card('k', 'Opt'),
  scryfallId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  setCode: 'NEO',
  setName: 'Kamigawa',
  collectorNumber: '100',
  rarity: 'rare',
  imageNormal:
    'https://cards.scryfall.io/normal/front/a/a/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg',
};
const reprint = {
  ...printing,
  scryfallId: 'P1',
  setCode: '2X2',
  setName: 'Double Masters 2022',
  collectorNumber: '55',
  rarity: 'mythic',
  imageNormal: 'p1.jpg',
  imageNormalBack: 'p1-back.jpg',
};

describe('a card', () => {
  it('two printing changes of one copy end as one of the two printings', async () => {
    put('card', 'k', printing);
    const tab = await synced();
    const { buildEditedCards } = await import('@/lib/collection/edit-card');
    const col = () => tab.useCollectionStore.getState();
    await pullWithin(tab, 'card', [{ ...reprint, notes: 'theirs' }], () => {
      const editing = col().cards.find((c) => c.copyId === 'k')!;
      const to = {
        id: 'P2',
        name: 'Opt',
        set: 'neo',
        set_name: 'Kamigawa',
        collector_number: '300',
        rarity: 'rare',
        image_uris: { normal: 'p2.jpg', small: 's', large: 'l' },
        prices: {},
      };
      const selection = { card: to, finish: 'nonfoil', quantity: 1 } as never;
      void col().replaceAllCards(buildEditedCards(editing, selection, col().cards, 'k'));
    });
    const stored = onServer('card:k');
    expect(stored).toMatchObject({
      scryfallId: 'P2',
      setCode: 'NEO',
      collectorNumber: '300',
      rarity: 'rare',
      imageNormal: 'p2.jpg',
      notes: 'theirs',
    });
    // Their back face goes with their printing.
    expect(stored.imageNormalBack).toBeUndefined();
  });

  it('a refreshed image URL does not count as a change of printing', async () => {
    put('card', 'k', printing);
    const tab = await synced();
    const { setImageVersions } = await import('@/lib/cards/card-image-versions');
    const col = () => tab.useCollectionStore.getState();
    await pullWithin(tab, 'card', [reprint], () => {
      setImageVersions({ [printing.scryfallId]: '999' });
      const next = col().cards.map((c) => ({
        ...c,
        imageNormal: `${printing.imageNormal}?999`,
        condition: 'lp' as const,
      }));
      void col().replaceAllCards(next);
    });
    expect(onServer('card:k')).toMatchObject({ scryfallId: 'P1', setCode: '2X2', condition: 'lp' });
  });

  it('a bulk edit keeps the other device’s change on every row', async () => {
    const ids = Array.from({ length: 300 }, (_, i) => `b${i}`);
    for (const id of ids) put('card', id, card(id, 'Opt'));
    const tab = await synced();
    const col = () => tab.useCollectionStore.getState();
    const theirs = ids.map((id) => ({ ...card(id, 'Opt'), notes: 'theirs' }));
    await pullWithin(tab, 'card', theirs, () => {
      void col().replaceAllCards(col().cards.map((c) => ({ ...c, condition: 'lp' as const })));
    });
    for (const id of ids) {
      expect(onServer(`card:${id}`)).toMatchObject({ notes: 'theirs', condition: 'lp' });
    }
  });
});

// ── Binders ─────────────────────────────────────────────────────────────────

describe('a binder', () => {
  it('does not end with a copy both pinned and excluded', async () => {
    const binder = {
      id: 'b1',
      name: 'B',
      position: 0,
      color: '#000',
      filterGroups: [],
      sorts: [],
      pocketSize: null,
      doubleSided: false,
      fixedCapacity: null,
      mode: 'rules',
      pinnedCopyIds: ['other'],
      pinnedKeys: ['ko'],
    };
    put('card', 'k', card('k', 'Opt'));
    put('card', 'other', card('other', 'Opt'));
    put('binder', 'b1', binder);
    const tab = await synced();
    const col = () => tab.useCollectionStore.getState();
    const pinned = { ...binder, pinnedCopyIds: ['other', 'k'], pinnedKeys: ['ko', 'kk'] };
    await pullWithin(tab, 'binder', [{ ...pinned, color: '#fff' }], () => {
      void col().removeCardFromBinder('b1', 'k', true);
    });
    const stored = onServer('binder:b1') as { pinnedCopyIds: string[]; excludedCopyIds: string[] };
    expect(stored.excludedCopyIds).toEqual(['k']);
    expect(stored.pinnedCopyIds).not.toContain('k');
    expect(stored).toMatchObject({ color: '#fff' });
  });
});
