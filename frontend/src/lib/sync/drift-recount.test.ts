// @vitest-environment happy-dom
/**
 * The counts a pull carries are only as fresh as its last page. A save made
 * while they travel must not read as drift and refetch the account (E1200),
 * and a device that really is missing rows still must (E291).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deck, put, resetFake, server, synced, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

/** A pull in a fresh session, with `act` run once its counts have been taken. */
async function pullWith(act: (tab: Tab) => unknown) {
  await synced();
  const { openTab } = await import('@/test/fake-sync-server');
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  server.asked.length = 0;
  server.after.set(server.served + 1, async () => {
    await act(tab);
    await tab.settle();
  });
  await tab.sync.refreshNow();
  await tab.settle();
  return tab;
}

const wholeFetches = () => server.asked.filter((since) => since === 0).length;
const liveOnDevice = async (tab: Tab, kind: 'deck' | 'card') =>
  (await tab.estore.getAllLive(kind)).length;

describe('the drift check against a save made while the pull was out', () => {
  it('does not refetch for a new row', async () => {
    const tab = await pullWith((t) => {
      void t.useDecksStore
        .getState()
        .createDeck({ name: 'New', source: 'manual', commander: null });
    });
    expect(wholeFetches()).toBe(0);
    expect(await liveOnDevice(tab, 'deck')).toBe(4);
  });

  it('does not refetch for rows removed', async () => {
    const tab = await pullWith((t) => {
      t.useDecksStore.getState().deleteDecks(['d2', 'd3']);
    });
    expect(wholeFetches()).toBe(0);
    expect(await liveOnDevice(tab, 'deck')).toBe(1);
  });

  it('still refetches a device that is missing rows', async () => {
    const tab = await pullWith(async (t) => {
      await t.estore.deleteMany('card', ['spare']); // lost here, never tombstoned
    });
    expect(wholeFetches()).toBe(1);
    expect(await liveOnDevice(tab, 'card')).toBe(2);
  });

  it('leaves the pull successful when the second request fails, and checks next time', async () => {
    await synced();
    const { openTab } = await import('@/test/fake-sync-server');
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    await tab.estore.deleteMany('card', ['spare']);
    put('deck', 'd4', deck('d4', []));
    server.failAt = server.served + 2;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(tab.sync.hasPullError()).toBe(false);
    // The first pull's row reached the stores.
    expect(tab.useDecksStore.getState().decks.map((d) => d.id)).toContain('d4');

    server.asked.length = 0;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(wholeFetches()).toBe(1);
    expect(await liveOnDevice(tab, 'card')).toBe(2);
  });

  it('waits for the next pull when this one is not quiet', async () => {
    await synced();
    const { openTab } = await import('@/test/fake-sync-server');
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    await tab.estore.deleteMany('card', ['spare']);
    server.asked.length = 0;
    // A save lands while the second count is out.
    server.after.set(server.served + 2, async () => {
      void tab.useDecksStore
        .getState()
        .createDeck({ name: 'N', source: 'manual', commander: null });
      await tab.settle();
    });
    await tab.sync.refreshNow();
    await tab.settle();
    expect(wholeFetches()).toBe(0);

    await tab.sync.refreshNow();
    await tab.settle();
    expect(wholeFetches()).toBe(1);
    expect(await liveOnDevice(tab, 'card')).toBe(2);
  });
});
