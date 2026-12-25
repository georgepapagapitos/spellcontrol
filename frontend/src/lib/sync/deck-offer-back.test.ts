// @vitest-environment happy-dom
/**
 * A version of a deck that does not stand is offered back, not dropped: an edit
 * to a deck another device deleted, and a save that replaced another tab's
 * unsent one (E1251). Then the rules that decide which edit is sent, on which
 * rev, and when the person is asked.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deck,
  openTab,
  putDeck,
  remove,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';

/** Holds the next push before the server sees it, or its answer afterwards. */
const gate = vi.hoisted(() => ({
  request: undefined as Promise<void> | undefined,
  answer: undefined as Promise<void> | undefined,
}));
vi.mock('@/lib/account/auth-api', async () => {
  const { authApi } = await import('@/test/fake-sync-server');
  return {
    ...authApi,
    pushSync: async (body: Parameters<typeof authApi.pushSync>[0]) => {
      const { request, answer } = gate;
      gate.request = gate.answer = undefined;
      await request;
      const result = await authApi.pushSync(body);
      await answer;
      return result;
    },
  };
});
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const hold = (which: keyof typeof gate) => {
  let release = () => {};
  gate[which] = new Promise<void>((done) => (release = done));
  return release;
};
const pause = () => new Promise((r) => setTimeout(r, 30));
type Named = { name: string } | null;
const onServer = (id = 'd1') => (server.rows.get(`deck:${id}`)!.data as unknown as Named)?.name;
const theirs = (name: string) => putDeck({ ...deck('d1', [['Sol Ring', 'ring']]), name });
const shown = (tab: Tab, id = 'd1') =>
  tab.useDecksStore.getState().decks.find((d) => d.id === id)?.name;
// Not awaited: the mutator's promise is the legacy store's own.
const rename = async (tab: Tab, name: string) => {
  void tab.useDecksStore.getState().updateDeck('d1', { name });
  await pause();
};
/** The panel's queue, in the newest tab's store. */
async function conflicts() {
  const { useConflictsStore } = await import('@/store/conflicts');
  return useConflictsStore.getState().queue;
}
const panel = async () =>
  (await conflicts()).map((c) => [c.localDeck.name, c.serverDeck?.name ?? null]);
/** "Restore" on the first conflict, as the panel's button does it. */
async function restore(tab: Tab) {
  const [first] = await conflicts();
  const { restoreConflict } = await import('@/lib/sync/restore-conflict');
  restoreConflict(first);
  const { useConflictsStore } = await import('@/store/conflicts');
  useConflictsStore.getState().dismiss(first.id);
  await pause();
  await tab.settle();
}

/**
 * A second tab, and how to save in each of the two. A store subscriber's lazy
 * `import('@/lib/sync')` would reach the newest tab's driver, so it is held off
 * and the save is handed to the tab's own.
 */
async function twoTabs() {
  const saver = async (tab: Tab) => {
    const { setApplyingServer } = await import('@/lib/sync/applying-server');
    return async (name: string) => {
      setApplyingServer(true);
      void tab.useDecksStore.getState().updateDeck('d1', { name });
      setApplyingServer(false);
      void tab.sync.persistDecksState(tab.useDecksStore.getState().decks);
      await pause();
    };
  };
  const first = await synced();
  const inFirst = await saver(first);
  // Opened last, so the panel read by `conflicts()` is this one's.
  const second = await openTab();
  await second.sync.startSync('u1');
  await second.settle();
  return { first, second, inFirst, inSecond: await saver(second) };
}

/** A write nobody made by hand, marked the way the stores mark one. */
async function derive(tab: Tab, name: string) {
  const { carryDerived } = await import('@/lib/sync/held-rows');
  const { setApplyingServer } = await import('@/lib/sync/applying-server');
  const before = tab.useDecksStore.getState().decks;
  const next = before.map((d) => (d.id === 'd1' ? { ...d, name } : d));
  carryDerived('deck', before, next);
  setApplyingServer(true);
  tab.useDecksStore.setState({ decks: next });
  setApplyingServer(false);
  void tab.sync.persistDecksState(next);
  await pause();
}

beforeEach(resetFake);

describe('an edit to a deck another device deleted', () => {
  /** Edited offline, deleted elsewhere, then back online. */
  async function deletedMeanwhile(how: 'pull first' | 'send first') {
    const tab = await synced();
    server.pushFails = true;
    await rename(tab, 'Mine');
    remove('deck', 'd1');
    if (how === 'pull first') await tab.sync.refreshNow();
    server.pushFails = false;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    return tab;
  }

  it.each(['pull first', 'send first'] as const)('is offered back (%s)', async (how) => {
    const tab = await deletedMeanwhile(how);
    expect(onServer()).toBeUndefined();
    expect(shown(tab)).toBeUndefined();
    expect(await panel()).toEqual([['Mine', null]]);
  });

  it('comes back as the same deck, which a later pull leaves alone', async () => {
    const tab = await deletedMeanwhile('pull first');
    await restore(tab);
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toBe('Mine');
    expect(shown(tab)).toBe('Mine');
    expect(tab.useDecksStore.getState().decks.filter((d) => d.name === 'Mine')).toHaveLength(1);
    // Another device, from scratch, gets the one deck too.
    localStorage.removeItem('spellcontrol:sync:cursor');
    const other = await openTab();
    await other.sync.startSync('u1');
    await other.settle();
    expect(shown(other)).toBe('Mine');
    expect(await panel()).toEqual([]);
  });

  it('stays deleted when the person leaves it', async () => {
    const tab = await deletedMeanwhile('send first');
    const { useConflictsStore } = await import('@/store/conflicts');
    useConflictsStore.getState().dismiss('d1');
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toBeUndefined();
    expect(shown(tab)).toBeUndefined();
  });
});

describe('a save over another tab’s unsent version', () => {
  it('offers that version back, and restoring it saves it', async () => {
    const { second, inFirst, inSecond } = await twoTabs();
    server.pushFails = true;
    await inFirst('From the first');
    server.pushFails = false;
    await inSecond('From the second');
    await second.settle();
    expect(onServer()).toBe('From the second');
    expect(await panel()).toEqual([['From the first', 'From the second']]);
    expect((await conflicts())[0].tab).toBe(true);
    // Its own save coming back leaves it a question about two tabs.
    await second.sync.refreshNow();
    await second.settle();
    expect((await conflicts())[0].tab).toBe(true);
    await restore(second);
    expect(onServer()).toBe('From the first');
    expect(await panel()).toEqual([]);
  });

  it('keeps the offer when the server then refuses the save', async () => {
    const { second, inFirst, inSecond } = await twoTabs();
    server.pushFails = true;
    await inFirst('From the first');
    theirs('From another device');
    server.pushFails = false;
    await inSecond('From the second');
    await second.settle();
    expect(await panel()).toEqual([
      // The two-tab offer now compares against the copy that stands.
      ['From the first', 'From another device'],
      ['From the second', 'From another device'],
    ]);
    const { useConflictsStore } = await import('@/store/conflicts');
    useConflictsStore.getState().dismiss('d1');
    expect(await panel()).toEqual([['From the second', 'From another device']]);
  });

  it('asks nothing of tabs taking turns', async () => {
    // The tabs hear each other, as they do in a browser.
    vi.unstubAllGlobals();
    const { first, second, inFirst, inSecond } = await twoTabs();
    server.pushFails = true;
    await inFirst('One');
    await pause();
    await second.settle();
    server.pushFails = false;
    await inSecond('Two');
    await second.settle();
    await first.sync.refreshNow();
    await first.settle();
    await inFirst('Three');
    await first.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Three');
  });
});

describe('restoring is about the version the panel showed', () => {
  it('asks again when the deck has moved on since', async () => {
    const tab = await synced();
    theirs('Theirs');
    await rename(tab, 'Mine');
    await tab.settle();
    theirs('Theirs since');
    // Reaches the device without this panel hearing of it, as through another tab.
    const rev = server.rows.get('deck:d1')!.rev;
    await tab.estore.putMany('deck', [
      {
        id: 'd1',
        data: server.rows.get('deck:d1')!.data,
        rev,
        syncedRev: rev,
        deletedAt: null,
      },
    ]);
    await restore(tab);
    expect(onServer()).toBe('Theirs since');
    expect(await panel()).toEqual([['Mine', 'Theirs since']]);
  });
});

describe('which save is sent, on which rev, and when to ask', () => {
  it('asks nothing when the two versions differ only in when they were edited', async () => {
    const tab = await synced();
    putDeck({ ...deck('d1', [['Sol Ring', 'ring']]), name: 'Same', updatedAt: 5 });
    await rename(tab, 'Same');
    await tab.settle();
    expect(server.conflicted).toEqual(['deck:d1']);
    expect(await panel()).toEqual([]);
  });

  it('drops a save that waited behind a refused one', async () => {
    const tab = await synced();
    theirs('Theirs');
    const release = hold('request');
    await rename(tab, 'Mine');
    await rename(tab, 'Mine again');
    release();
    await tab.settle();
    // The row the refusal left has a rev of its own: nothing more goes out.
    expect(server.pushed).toHaveLength(1);
    expect(await panel()).toEqual([['Mine again', 'Theirs']]);
  });

  it('moves a save queued behind an accepted one onto the accepted rev', async () => {
    const tab = await synced();
    const release = hold('answer');
    await rename(tab, 'One');
    await rename(tab, 'Two');
    release();
    await tab.settle();
    expect(server.conflicted).toEqual([]);
    expect(onServer()).toBe('Two');
  });

  it('knows its own lost write under two later edits', async () => {
    const tab = await synced();
    server.lostAnswers = 1;
    await rename(tab, 'One');
    server.pushFails = true;
    await rename(tab, 'Two');
    await rename(tab, 'Three');
    await tab.sync.refreshNow();
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Three');
  });

  it('keeps an edit made on the server’s copy when an older refusal arrives', async () => {
    const { first, second, inFirst, inSecond } = await twoTabs();
    theirs('Theirs');
    const release = hold('answer');
    await inFirst('Old');
    theirs('Theirs later');
    await inSecond('Newer');
    await second.settle();
    // The second tab's own refusal brought the server's copy; it edits that.
    server.pushFails = true;
    await inSecond('On theirs');
    release();
    await first.settle();
    server.pushFails = false;
    await second.sync.refreshNow();
    await second.settle();
    expect(onServer()).toBe('On theirs');
  });

  it('lets a pull take over an automatic write still to be sent', async () => {
    const tab = await synced();
    server.pushFails = true;
    await derive(tab, 'Rebound');
    theirs('Theirs');
    await tab.sync.refreshNow();
    await tab.settle();
    expect(shown(tab)).toBe('Theirs');
    expect(await panel()).toEqual([]);
  });

  it('asks nothing when an automatic write is refused', async () => {
    const tab = await synced();
    server.pushFails = true;
    await derive(tab, 'Rebound');
    theirs('Theirs');
    server.pushFails = false;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Theirs');
  });
});
