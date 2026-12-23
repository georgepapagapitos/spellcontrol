// @vitest-environment happy-dom
/**
 * A server row held behind an unanswered write arrives when that write is
 * answered, undone or given up. It is another device's change as much as a
 * pulled row is: the deck's undo history, built on the row it replaces, goes
 * with it (E1205).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openTab,
  putDeck,
  deck,
  remove,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';
import { pending } from '@/test/pending';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const gate = () => {
  let open = () => {};
  return { shut: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
};
const onServer = (id = 'd2') => server.rows.get(`deck:${id}`)!;
const serverName = (id = 'd2') => onServer(id).data?.name;
const theirs = (name = 'Theirs') => putDeck({ ...deck('d2', []), name });

async function historyOf(tab: Tab) {
  const { useDeckHistoryStore } = await import('@/store/deck-history');
  const { useToastsStore } = await import('@/store/toasts');
  const rename = (name: string) =>
    useDeckHistoryStore.getState().record('d2', 'Rename', () => {
      tab.useDecksStore.getState().updateDeck('d2', { name });
    });
  return {
    rename,
    canUndo: () => useDeckHistoryStore.getState().canUndo('d2'),
    undo: () => useDeckHistoryStore.getState().undo('d2'),
    toasts: () => useToastsStore.getState().toasts.map((t) => t.message),
  };
}
const nameIn = (tab: Tab) => tab.useDecksStore.getState().decks.find((d) => d.id === 'd2')?.name;
const RESET = expect.stringContaining('Undo history reset');

beforeEach(resetFake);

describe('a held deck taking the local row’s place', () => {
  it('on the answer to our push: resets undo and says so', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    const answer = gate();
    server.answerGate = answer.shut;
    history.rename('Mine');
    await tab.settleIdb();
    expect(serverName()).toBe('Mine'); // committed, unanswered
    theirs();
    await tab.sync.refreshNow();
    server.answerGate = null;
    answer.open();
    await tab.settle();

    expect(nameIn(tab)).toBe('Theirs');
    expect(history.canUndo()).toBe(false);
    expect(history.toasts()).toContainEqual(RESET);
    history.undo();
    await tab.settle();
    expect(serverName()).toBe('Theirs');
  });

  it('on restoring a deck another tab deleted and another device wrote', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    history.rename('Mine');
    await tab.settle();
    // Another tab deleted it and closed before sending: the tombstone is all
    // this tab has of that, its stores still hold the deck.
    await tab.estore.markDeleted('deck', ['d2']);
    theirs();
    await tab.sync.refreshNow();
    await tab.settle();

    expect(nameIn(tab)).toBe('Theirs');
    expect(history.canUndo()).toBe(false);
    expect(history.toasts()).toContainEqual(RESET);
  });

  it('on reverting a delete that failed: resets undo and says so', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    history.rename('Mine');
    await tab.settle();
    const send = gate();
    server.pushGate = send.shut;
    tab.useDecksStore.getState().deleteDeck('d2');
    await tab.settleIdb();
    theirs();
    await tab.sync.refreshNow();
    server.pushFails = true;
    server.pushGate = null;
    send.open();
    await tab.settle();

    expect(nameIn(tab)).toBe('Theirs');
    expect(history.canUndo()).toBe(false);
    expect(history.toasts()).toContainEqual(RESET);
  });

  it('keeps undo when the server only confirms our own write', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    history.rename('Mine');
    await tab.settle();
    await tab.sync.refreshNow();
    await tab.settle();
    expect(history.canUndo()).toBe(true);
    expect(history.toasts()).not.toContainEqual(RESET);
  });

  it('does not bring back a deck another device deleted after our write', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    const answer = gate();
    server.answerGate = answer.shut;
    history.rename('Mine');
    await tab.settleIdb();
    remove('deck', 'd2');
    await tab.sync.refreshNow();
    server.answerGate = null;
    answer.open();
    await tab.settle();

    expect(nameIn(tab)).toBeUndefined();
    history.undo();
    await tab.settle();
    expect(onServer().deletedAt).not.toBeNull();
  });
});

describe('a conflict answered with a row older than the one held', () => {
  it('does not put that row back over the later write', async () => {
    const tab = await synced();
    const history = await historyOf(tab);
    theirs('Unseen'); // our save will be refused against this
    const answer = gate();
    server.answerGate = answer.shut;
    history.rename('Mine');
    await tab.settleIdb();
    theirs('Later'); // written after the refusal, pulled before it arrives
    await tab.sync.refreshNow();
    server.answerGate = null;
    answer.open();
    await tab.settle();

    expect(serverName()).toBe('Later');
    expect(nameIn(tab)).toBe('Later');
    expect(history.canUndo()).toBe(false);
  });
});

describe('a collection clear during the first pull', () => {
  it('sends no owed delete until the stopped page has been asked for again', async () => {
    const first = await synced();
    server.dies = 'unsent';
    first.useDecksStore.getState().deleteDeck('d2');
    await first.settleIdb();
    first.kill();
    theirs();
    const tab = await openTab();
    let cleared = false;
    server.after.set(server.served + 1, async () => {
      cleared = true;
      await tab.sync.clearCollectionRemote();
    });
    await tab.sync.startSync('u1');
    await tab.settle();

    expect(cleared).toBe(true);
    expect(onServer().deletedAt).toBeNull();
    expect(serverName()).toBe('Theirs');
    // And the follow-up did what the stopped pull left.
    expect(tab.sync.hasPulledOnce()).toBe(true);
    expect(nameIn(tab)).toBe('Theirs');
    expect(await tab.sync.countPendingNow()).toBe(0);
  });
});

describe('the first pull and a push that hangs', () => {
  it('counts as pulled, and later pulls still run', async () => {
    const first = await synced();
    server.dies = 'unsent';
    first.useDecksStore.getState().deleteDeck('d3');
    await first.settleIdb();
    first.kill();
    const tab = await openTab();
    server.pushGate = pending();
    void tab.sync.startSync('u1');
    await tab.settleIdb();
    expect(tab.sync.hasPulledOnce()).toBe(true);
    theirs();
    await tab.sync.refreshNow();
    await tab.settleIdb();
    expect(nameIn(tab)).toBe('Theirs');
    tab.kill();
  });
});
