// @vitest-environment happy-dom
/**
 * An edit to a deck another device deleted is offered back, not dropped (E1251).
 * Then what "Restore" may act on, and the rules that decide which edit is sent,
 * on which rev, and when the person is asked.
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

  it('comes back private when it was created public', async () => {
    const tab = await synced();
    void tab.useDecksStore.getState().updateDeck('d1', { initialVisibility: 'public' } as never);
    await pause();
    await tab.settle();
    server.pushFails = true;
    await rename(tab, 'Mine');
    remove('deck', 'd1');
    server.pushFails = false;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    await restore(tab);
    expect(server.rows.get('deck:d1')!.data).toMatchObject({ initialVisibility: 'private' });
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

describe('restoring is about the version the panel showed', () => {
  /** A refused save: the panel holds 'Mine' against 'Theirs'. */
  async function refused() {
    const tab = await synced();
    theirs('Theirs');
    await rename(tab, 'Mine');
    await tab.settle();
    return tab;
  }
  const restoreShown = async (tab: Tab, shownOffer: Awaited<ReturnType<typeof conflicts>>[0]) => {
    const { restoreConflict } = await import('@/lib/sync/restore-conflict');
    const done = restoreConflict(shownOffer);
    await pause();
    await tab.settle();
    return done;
  };

  it('saves the offered edit over the copy it showed, asking nothing more', async () => {
    const tab = await refused();
    await restore(tab);
    expect(onServer()).toBe('Mine');
    expect(await panel()).toEqual([]);
  });

  it('claims the rev it showed once a newer copy has reached the stores', async () => {
    const tab = await refused();
    const [shownOffer] = await conflicts();
    theirs('Theirs since');
    await tab.sync.refreshNow();
    await tab.settle();
    expect(shown(tab)).toBe('Theirs since');
    await restoreShown(tab, shownOffer);
    expect(onServer()).toBe('Theirs since');
  });

  it('is written where the stores have not re-read the delete yet', async () => {
    const tab = await synced();
    await rename(tab, 'Mine');
    await tab.settle();
    const localDeck = tab.useDecksStore.getState().decks.find((d) => d.id === 'd1')!;
    remove('deck', 'd1');
    const rev = server.rows.get('deck:d1')!.rev;
    // The pull's page is on the device; the stores still hold the deck.
    await tab.estore.putMany('deck', [{ id: 'd1', data: null, rev, deletedAt: Date.now() }]);
    await restoreShown(tab, {
      id: 'd1',
      localDeck,
      serverDeck: null,
      serverRev: rev,
      owner: 'u1',
      detectedAt: 0,
    });
    expect(onServer()).toBe('Mine');
  });

  it('turns into the deleted offer when the deck is deleted while it waits', async () => {
    const tab = await refused();
    remove('deck', 'd1');
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await panel()).toEqual([['Mine', null]]);
    await restore(tab);
    expect(onServer()).toBe('Mine');
  });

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

describe('an offer belongs to the account it was raised for', () => {
  async function offered() {
    const tab = await synced();
    server.pushFails = true;
    await rename(tab, 'Mine');
    remove('deck', 'd1');
    server.pushFails = false;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    expect(await panel()).toEqual([['Mine', null]]);
    return tab;
  }

  it.each(['signing out', 'another account signing in'])('is gone after %s', async (how) => {
    const tab = await offered();
    if (how === 'signing out') await tab.sync.stopSyncAndWipeLocal();
    else await tab.sync.startSync('u2');
    expect(await panel()).toEqual([]);
  });

  it('cannot be restored into another account', async () => {
    const tab = await offered();
    const [offer] = await conflicts();
    await tab.sync.stopSyncAndWipeLocal();
    await tab.sync.startSync('u2');
    await tab.settle();
    const pushed = server.pushed.length;
    const { restoreConflict } = await import('@/lib/sync/restore-conflict');
    expect(restoreConflict(offer)).toBe(false);
    await pause();
    await tab.settle();
    expect(server.pushed).toHaveLength(pushed);
    expect(shown(tab)).toBeUndefined();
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
