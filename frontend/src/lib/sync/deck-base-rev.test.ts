// @vitest-environment happy-dom
/**
 * A deck save claims the rev its edit was made on. A pull that landed before
 * the send used to raise it, so the server took the edit over another
 * device's change without a refusal (E1240).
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
const onServer = (id = 'd1') =>
  (server.rows.get(`deck:${id}`)!.data as unknown as { name: string } | null)?.name;
const theirs = (name: string, id = 'd1') =>
  putDeck({ ...deck(id, id === 'd1' ? [['Sol Ring', 'ring']] : []), name });
const shown = (tab: Tab, id = 'd1') =>
  tab.useDecksStore.getState().decks.find((d) => d.id === id)?.name;
// Not awaited: the mutator's promise is the legacy store's own.
const rename = async (tab: Tab, name: string, id = 'd1') => {
  void tab.useDecksStore.getState().updateDeck(id, { name });
  await pause();
};
/**
 * A second tab, and how to save in each of the two. A store subscriber's lazy
 * `import('@/lib/sync')` would reach the newest tab's driver, so it is held
 * off and the save is handed to the tab's own.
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
  // Opened last, so the panel read by `panel()` is this one's.
  const second = await openTab();
  await second.sync.startSync('u1');
  await second.settle();
  return { first, second, inFirst, inSecond: await saver(second) };
}
async function panel() {
  const { useConflictsStore } = await import('@/store/conflicts');
  return useConflictsStore.getState().queue.map((c) => [c.localDeck.name, c.serverDeck.name]);
}

beforeEach(resetFake);

describe('a pull between a deck save and its send', () => {
  it('does not let a save waiting behind another claim the pulled rev', async () => {
    const tab = await synced();
    const release = hold('request');
    await rename(tab, 'Slow', 'd2');
    await rename(tab, 'Mine');
    theirs('Theirs');
    await tab.sync.refreshNow();
    release();
    await tab.settle();
    expect(onServer()).toBe('Theirs');
    expect(await panel()).toEqual([['Mine', 'Theirs']]);
    expect(onServer('d2')).toBe('Slow');
  });

  it('does not raise the base of a save kept after a failure', async () => {
    const tab = await synced();
    server.pushFails = true;
    await rename(tab, 'Mine');
    theirs('Theirs');
    await tab.sync.refreshNow();
    expect(shown(tab)).toBe('Mine');
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toBe('Theirs');
    expect(await panel()).toEqual([['Mine', 'Theirs']]);
    expect(shown(tab)).toBe('Theirs');
  });

  it('keeps the base across a reload, and for an edit made on top', async () => {
    const tab = await synced();
    server.pushFails = true;
    await rename(tab, 'Mine');
    theirs('Theirs');
    const again = await openTab();
    await again.sync.startSync('u1');
    await again.settle();
    await rename(again, 'Mine again');
    server.pushFails = false;
    await again.sync.refreshNow();
    await again.settle();
    expect(onServer()).toBe('Theirs');
    expect(await panel()).toEqual([['Mine again', 'Theirs']]);
  });

  it('holds the base of an edit queued behind an accepted one', async () => {
    const tab = await synced();
    const release = hold('answer');
    await rename(tab, 'Mine');
    await rename(tab, 'Mine again');
    theirs('Theirs');
    await tab.sync.refreshNow();
    release();
    await tab.settle();
    expect(onServer()).toBe('Theirs');
    expect(await panel()).toEqual([['Mine again', 'Theirs']]);
  });

  it('does not put back over another device’s delete an edit made before it', async () => {
    const tab = await synced();
    server.pushFails = true;
    await rename(tab, 'Mine');
    remove('deck', 'd1');
    await tab.sync.refreshNow();
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toBeUndefined();
    expect(shown(tab)).toBeUndefined();
    const { useToastsStore } = await import('@/store/toasts');
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toContain(
      'Deck changed on another device. Kept the server version.'
    );
  });
});

describe('this device’s own writes coming back', () => {
  it.each(['pull first', 'retry first'])('a lost answer asks nothing (%s)', async (order) => {
    const tab = await synced();
    server.lostAnswers = 1;
    await rename(tab, 'Mine');
    if (order === 'pull first') await tab.sync.refreshNow();
    else await tab.sync.pushUnsyncedRows();
    await tab.settle();
    await rename(tab, 'Mine again');
    await tab.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Mine again');
  });

  it.each(['pull', 'no pull'])(
    'a lost answer, then another edit (%s), asks nothing',
    async (how) => {
      const tab = await synced();
      server.lostAnswers = 1;
      await rename(tab, 'Mine');
      server.pushFails = true;
      await rename(tab, 'Mine again');
      server.pushFails = false;
      if (how === 'pull') await tab.sync.refreshNow();
      else await tab.sync.pushUnsyncedRows();
      await tab.settle();
      await tab.sync.refreshNow();
      await tab.settle();
      expect(await panel()).toEqual([]);
      expect(onServer()).toBe('Mine again');
    }
  );

  it('a lost answer, then a reload, asks nothing', async () => {
    const tab = await synced();
    server.lostAnswers = 1;
    await rename(tab, 'Mine');
    const again = await openTab();
    await again.sync.startSync('u1');
    await again.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Mine');
  });

  it('a second tab’s pull while the save is in flight asks nothing', async () => {
    const { first, second, inFirst, inSecond } = await twoTabs();
    const release = hold('answer');
    await inFirst('Mine');
    await second.sync.refreshNow();
    await second.settle();
    release();
    await first.settle();
    await inSecond('Then this');
    await second.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Then this');
  });

  it('a deck moved back to the version it had is no clash', async () => {
    const tab = await synced();
    theirs('Elsewhere');
    theirs('Deck d1');
    await tab.sync.refreshNow();
    await rename(tab, 'Mine');
    await tab.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Mine');
  });
});

describe('what a reload and an open panel keep', () => {
  it('a lost answer, a reload, then another edit asks nothing', async () => {
    const tab = await synced();
    server.lostAnswers = 1;
    await rename(tab, 'Mine');
    server.pushFails = true;
    const again = await openTab();
    await again.sync.startSync('u1');
    await again.settle();
    await rename(again, 'Mine again');
    server.pushFails = false;
    await again.sync.refreshNow();
    await again.settle();
    expect(await panel()).toEqual([]);
    expect(onServer()).toBe('Mine again');
  });

  it('the panel compares against a newer copy, so Restore is about what it shows', async () => {
    const tab = await synced();
    theirs('Theirs');
    await rename(tab, 'Mine');
    await tab.settle();
    theirs('Theirs since');
    await tab.sync.refreshNow();
    expect(await panel()).toEqual([['Mine', 'Theirs since']]);
  });
});

describe('a second tab that has not seen the first tab’s edit', () => {
  it('is not rebased onto the first tab’s save', async () => {
    const { first, second, inFirst, inSecond } = await twoTabs();
    const release = hold('answer');
    await inFirst('Mine');
    await inSecond('Stale');
    await second.settle();
    release();
    await first.settle();
    expect(onServer()).toBe('Mine');
    expect(await panel()).toEqual([['Stale', 'Mine']]);
  });
});

describe('the other tab after a refusal', () => {
  it('stops showing the edit the server refused', async () => {
    // The tabs hear each other, as they do in a browser.
    vi.unstubAllGlobals();
    const { first, second, inFirst } = await twoTabs();
    server.pushFails = true;
    await inFirst('Mine');
    theirs('Theirs');
    await second.sync.refreshNow();
    await second.settle();
    expect(shown(second)).toBe('Mine');
    server.pushFails = false;
    await first.sync.refreshNow();
    await first.settle();
    await second.settle();
    expect(shown(second)).toBe('Theirs');
  });
});

describe('an edit made on a newer copy than the row holds', () => {
  it('claims the rev it was made on, so it asks nothing', async () => {
    const { second, inFirst, inSecond } = await twoTabs();
    theirs('Theirs');
    await second.sync.refreshNow();
    await second.settle();
    server.pushFails = true;
    // The first tab has not seen it: its save leaves the row on the older rev.
    await inFirst('Stale');
    await inSecond('Theirs, and more');
    server.pushFails = false;
    await second.sync.refreshNow();
    await second.settle();
    expect(onServer()).toBe('Theirs, and more');
    expect(await panel()).toEqual([]);
  });
});
