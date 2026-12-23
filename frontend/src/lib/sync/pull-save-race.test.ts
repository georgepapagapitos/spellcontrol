// @vitest-environment happy-dom
/**
 * A save made after a pull has written a row to IndexedDB, and before the
 * stores are rebuilt from it, is built on the old row. It must put only what
 * the person changed onto the new one (E1201).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  betweenPages,
  card,
  deck,
  openTab,
  put,
  putDeck,
  resetFake,
  server,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const KINDS = ['card', 'import', 'list', 'binder', 'cube'] as const;
type Kind = (typeof KINDS)[number];
type Row = Record<string, unknown>;

const seed = (kind: Kind): Row => ({
  ...(kind === 'card' ? card('x', 'Opt') : { id: 'x' }),
  name: 'old',
  color: 'old',
  note: 'kept',
});
const onServer = () => server.rows.get(`${kindUnderTest}:x`)!.data as unknown as Row;
let kindUnderTest: Kind = 'binder';

async function synced(kind: Kind): Promise<Tab> {
  kindUnderTest = kind;
  put(kind, 'x', seed(kind));
  server.pageSize = 100;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  return tab;
}

/** What the tab's store holds, and a person's save of one changed row. */
async function tabStore(tab: Tab, kind: Kind) {
  const { useCubeStore } = await import('@/store/cube');
  const { setApplyingServer } = await import('./applying-server');
  const field = { card: 'cards', import: 'importHistory', list: 'lists', binder: 'binders' };
  const rows = (): Row[] =>
    kind === 'cube'
      ? (useCubeStore.getState().saved as unknown as Row[])
      : ((tab.useCollectionStore.getState() as unknown as Record<string, Row[]>)[
          field[kind]
        ] as Row[]);
  const persist = {
    card: (r: Row[]) => tab.sync.persistCardsState(r as never),
    import: tab.sync.persistImportsState,
    list: tab.sync.persistListsState,
    binder: tab.sync.persistBindersState,
    cube: tab.sync.persistCubesState,
  }[kind] as (r: Row[]) => Promise<void>;
  const save = (patch: Row) => {
    const next = rows().map((r) => ({ ...r, ...patch }));
    setApplyingServer(true); // the store's own subscriber stays out
    if (kind === 'cube') useCubeStore.setState({ saved: next as never });
    else tab.useCollectionStore.setState({ [field[kind]]: next });
    setApplyingServer(false);
    return persist(next);
  };
  return { row: () => rows()[0], save };
}

/**
 * Another device changes x, and `act` runs once this tab's pull has written
 * that to IndexedDB, before the stores are rebuilt.
 */
async function pullWithin(tab: Tab, theirs: Row, act: () => unknown) {
  put(kindUnderTest, 'x', theirs);
  // The pull's own write is the first for this kind.
  const write = tab.estore.rewriteMany;
  let done = false;
  const spy = vi.spyOn(tab.estore, 'rewriteMany').mockImplementation(async (k, ids, build) => {
    const first = !done && k === kindUnderTest;
    if (first) done = true;
    await write(k, ids, build);
    if (first) await act();
  });
  await tab.sync.refreshNow();
  await tab.settle();
  spy.mockRestore();
  expect(done).toBe(true);
}

beforeEach(resetFake);

describe.each(KINDS)('%s: a save while a pull is landing', (kind) => {
  const theirs = () => ({ ...seed(kind), color: 'theirs' });
  const both = { name: 'mine', color: 'theirs', note: 'kept' };

  it('keeps the other device’s field, on the server and here', async () => {
    const tab = await synced(kind);
    const store = await tabStore(tab, kind);
    let saved: Promise<void> | undefined;
    await pullWithin(tab, theirs(), () => {
      saved = store.save({ name: 'mine' });
    });
    await saved;
    await tab.settle();
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toMatchObject(both);
    expect(store.row()).toMatchObject(both);
  });

  it('keeps it when the save lands between two pages', async () => {
    const tab = await synced(kind);
    const store = await tabStore(tab, kind);
    put(kind, 'x', theirs());
    putDeck(deck('z', []));
    await betweenPages(tab, () => void store.save({ name: 'mine' }));
    expect(onServer()).toMatchObject(both);
    expect(store.row()).toMatchObject(both);
  });

  it('keeps it through a second save before the stores are rebuilt', async () => {
    const tab = await synced(kind);
    const store = await tabStore(tab, kind);
    put(kind, 'x', theirs());
    putDeck(deck('z', []));
    await betweenPages(tab, async () => {
      void store.save({ name: 'mine' });
      await tab.settle();
      void store.save({ note: 'mine too' });
    });
    expect(onServer()).toMatchObject({ name: 'mine', color: 'theirs', note: 'mine too' });
  });

  it('takes this save for a field both changed, and drops a field it removed', async () => {
    const tab = await synced(kind);
    const store = await tabStore(tab, kind);
    put(kind, 'x', theirs());
    putDeck(deck('z', []));
    await betweenPages(tab, () => void store.save({ color: 'mine', note: undefined }));
    expect(onServer()).toMatchObject({ name: 'old', color: 'mine' });
    expect(onServer().note).toBeUndefined();
  });
});
