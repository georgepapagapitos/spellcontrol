// @vitest-environment happy-dom
/**
 * Signed out, a delete and its Undo wait in the queue as two ops on one row.
 * The last one must be what the account gets at sign-in (E1190).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(async () => {
  await resetFake();
  const { clear } = await import('./mutation-queue');
  await clear();
});

/** A signed-out tab whose queue only drains at sign-in. */
async function guest(cardCount = 2) {
  const tab = await openTab();
  await tab.sync.hydrateLocal();
  tab.sync._setAutoPushEnabledForTests(false);
  const { useCubeStore } = await import('@/store/cube');
  const { useToastsStore } = await import('@/store/toasts');
  const col = () => tab.useCollectionStore.getState();
  const cards = Array.from({ length: cardCount }, (_, i) => ({
    ...card(`c${i}`, 'Opt'),
    importId: 'imp',
  }));
  const imports = [{ id: 'imp', fileName: 'f.csv', name: 'f.csv', addedAt: 1, count: cardCount }];
  tab.useCollectionStore.setState({
    cards: cards as never,
    importHistory: imports as never,
  });
  await tab.sync.persistImportsState(imports);
  await tab.sync.persistCardsState(cards);
  const list = col().createList('Wants');
  const binder = col().createBinder({ name: 'Rares', filterGroups: [] } as never);
  tab.useDecksStore.getState().createDeck({ name: 'Deck', source: 'manual', commander: null });
  const deck = tab.useDecksStore.getState().decks[0].id;
  useCubeStore.setState({ saved: [{ id: 'cube', name: 'Cube', savedAt: 1 }] as never });
  await tab.settle();

  const remove = {
    deck: () => tab.useDecksStore.getState().deleteDeck(deck),
    list: () => col().deleteList(list),
    binder: () => col().deleteBinder(binder.id),
    cube: () => useCubeStore.getState().removeSaved('cube'),
    import: () => col().deleteImports(['imp']),
  };
  const id = { deck, list, binder: binder.id, cube: 'cube', import: 'imp' };
  /** The Undo button of the toast the last delete raised. */
  const undo = async () => {
    useToastsStore.getState().toasts.at(-1)!.onAction!();
    await tab.settle();
  };
  return { tab, remove, id, undo };
}

const live = (kind: string) =>
  [...server.rows.values()].filter((r) => r.kind === kind && r.deletedAt == null).map((r) => r.id);

async function signIn(tab: Tab) {
  server.pageSize = 10_000;
  tab.sync._setAutoPushEnabledForTests(true);
  await tab.sync.startSync('u1');
  await tab.settle();
}

const KINDS = ['deck', 'list', 'binder', 'cube', 'import'] as const;

describe('a delete and its Undo made signed out', () => {
  it.each(KINDS)('%s: the account gets the row', async (kind) => {
    const { tab, remove, id, undo } = await guest();
    await remove[kind]();
    await tab.settle();
    await undo();
    await signIn(tab);
    expect(live(kind)).toEqual([id[kind]]);
    expect((await tab.estore.getAllLive(kind)).map((r) => r.id)).toEqual([id[kind]]);
    // An import's cards come and go with it.
    expect(live('card').sort()).toEqual(['c0', 'c1']);
  });

  it.each(KINDS)('%s: a delete that was not undone still deletes', async (kind) => {
    const { tab, remove } = await guest();
    await remove[kind]();
    await tab.settle();
    await signIn(tab);
    expect(live(kind)).toEqual([]);
    expect(live('card')).toHaveLength(kind === 'import' ? 0 : 2);
  });

  it('holds when the delete and the Undo go in different batches', async () => {
    const { tab, remove, undo } = await guest(600);
    await remove.import();
    await tab.settle();
    await undo();
    await signIn(tab);
    expect(server.pushed.length).toBeGreaterThan(1);
    expect(live('card')).toHaveLength(600);
    expect(live('import')).toEqual(['imp']);
  });

  it('holds when the first push never reaches the server and is sent again', async () => {
    const { tab, remove, id, undo } = await guest();
    await remove.deck();
    await tab.settle();
    await undo();
    server.pushFails = true;
    await signIn(tab);
    expect(live('deck')).toEqual([]);
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(live('deck')).toEqual([id.deck]);
  });

  it('holds when the first push is applied but not answered and is sent again', async () => {
    const { tab, remove, id, undo } = await guest();
    await remove.deck();
    await tab.settle();
    await undo();
    server.lostAnswers = 1;
    await signIn(tab);
    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed.length).toBeGreaterThan(1);
    expect(live('deck')).toEqual([id.deck]);
  });
});
