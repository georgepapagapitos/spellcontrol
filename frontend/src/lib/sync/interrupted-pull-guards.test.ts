/**
 * Everything that must wait while the device holds only part of the account
 * (E1171): claim and binder corrections, value records, image stamps, trade
 * settlement, and the drift sweep's two protections.
 */
// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  card,
  deck,
  expectConverged,
  ids,
  openTab,
  put,
  putCard,
  putDeck,
  pushedDeletions,
  pushedUpserts,
  remove,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';

const spies = vi.hoisted(() => ({
  value: vi.fn(async () => {}),
  settled: vi.fn(async () => {}),
}));

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/collection/value-history', async (original) => ({
  ...(await original<typeof import('@/lib/collection/value-history')>()),
  recordValueSnapshot: spies.value,
  recordCollectionSnapshot: spies.value,
}));
vi.mock('@/lib/trade/trades-client', async (original) => ({
  ...(await original<typeof import('@/lib/trade/trades-client')>()),
  markTradeSettled: spies.settled,
  notifyTradesChanged: () => {},
}));
beforeEach(async () => {
  spies.value.mockClear();
  spies.settled.mockClear();
  await resetFake();
});

/** Refresh with one row per page, the second page failing: the tab stays partial. */
async function failOnPageTwo(tab: Tab): Promise<void> {
  server.pageSize = 1;
  server.failAt = server.served + 2;
  await tab.sync.refreshNow();
  await tab.settle();
  server.failAt = 0;
  server.pageSize = 10;
}

/**
 * Another device moved `ring` from deck d1 to deck d2. Page 1 brings d2's new
 * claim, so the stores hold the copy twice until d1's page lands.
 */
async function doubleClaim(): Promise<Tab> {
  const tab = await synced();
  putDeck(deck('d2', [['Sol Ring', 'ring']]));
  putDeck(deck('d1', [['Sol Ring', null]]));
  await failOnPageTwo(tab);
  return tab;
}

describe('a tab whose stores were read mid-pull', () => {
  /** What another tab finishing the pull leaves behind: rows, cursor, no mark. */
  async function finishElsewhere(tab: Tab): Promise<void> {
    await tab.estore.putMany(
      'deck',
      [...server.rows.values()]
        .filter((r) => r.kind === 'deck')
        .map((r) => ({ id: r.id, data: r.data, rev: r.rev, syncedRev: r.rev, deletedAt: null }))
    );
    localStorage.setItem('spellcontrol-sync-cursor', String(server.rev));
    localStorage.removeItem('spellcontrol-sync-partial');
  }

  it('keeps waiting after another tab finishes, then re-reads with nothing new', async () => {
    const tab = await doubleClaim();
    await finishElsewhere(tab);

    // The mark is gone, but this tab's stores are still the partial read.
    const { withAllocationHealDeferred } = await import('@/store/decks');
    withAllocationHealDeferred(() => {});
    await tab.useCollectionStore
      .getState()
      .replaceAllCards([...tab.useCollectionStore.getState().cards]);
    await tab.settle();
    expect(pushedUpserts()).toEqual([]);

    await tab.sync.refreshNow();
    await tab.settle();
    expect(pushedUpserts()).toEqual([]);
    await expectConverged(tab);
  });

  it('stops waiting at a boot whose pull brings nothing new', async () => {
    await synced();
    // The last page landed, but the tab closed before it cleared the mark.
    (await import('@/lib/sync/partial-pull')).markPullPartial();
    const next = await openTab();
    await next.sync.startSync('u1');
    await next.settle();

    expect((await import('@/lib/sync/partial-pull')).isPullPartial()).toBe(false);
  });

  it('waits while a written row has yet to reach the stores', async () => {
    // Between the last page, which clears the mark, and the rehydrate.
    const partial = await import('@/lib/sync/partial-pull');
    partial.unhydratedIds.set('card:ring', undefined);
    expect(partial.isPullPartial()).toBe(true);
    partial.unhydratedIds.clear();
    expect(partial.isPullPartial()).toBe(false);
  });

  it('heals no deck claim after a multi-deck move', async () => {
    const tab = await doubleClaim();
    const { withAllocationHealDeferred } = await import('@/store/decks');
    withAllocationHealDeferred(() => {});
    await tab.settle();
    expect(pushedUpserts()).toEqual([]);
  });

  it('heals no cube claim', async () => {
    const cube = (copyId: string | null) => ({
      id: 'c1',
      name: 'Cube',
      isPhysical: true,
      picks: [{ slotId: '0', card: { name: 'Sol Ring' }, allocatedCopyId: copyId }],
    });
    put('cube', 'c1', cube(null));
    const tab = await synced();
    const { installCubeClaimHeal } = await import('@/lib/cube/remap-cube-allocations');
    installCubeClaimHeal();
    // Elsewhere `ring` left deck d1 for the cube; d1's page is still to come.
    put('cube', 'c1', cube('ring'));
    putDeck(deck('d1', [['Sol Ring', null]]));
    await failOnPageTwo(tab);
    expect(pushedUpserts()).toEqual([]);
  });

  it('rebinds a cube claim once whole, on an account with no decks', async () => {
    putCard(card('ring', 'Sol Ring'));
    put('cube', 'c1', {
      id: 'c1',
      name: 'Cube',
      isPhysical: true,
      picks: [{ slotId: '0', card: { name: 'Sol Ring' }, allocatedCopyId: 'ring' }],
    });
    server.pageSize = 10;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    server.pushed.length = 0;
    remove('card', 'ring');
    putCard(card('ring2', 'Sol Ring'));

    await tab.sync.refreshNow();
    await tab.settle();

    const { useCubeStore } = await import('@/store/cube');
    expect(useCubeStore.getState().saved[0].picks[0].allocatedCopyId).toBe('ring2');
  });

  it('leaves binder pins alone, then re-matches them once whole', async () => {
    const binder = (name: string) => ({ id: 'b1', name, pinnedCopyIds: ['foil'] });
    put('binder', 'b1', binder('Rares'));
    const tab = await synced();
    // The pinned card is new, and arrives after the binder's page.
    put('binder', 'b1', binder('Rares!'));
    putCard(card('foil', 'Sol Ring', true));
    await failOnPageTwo(tab);

    await tab.useCollectionStore
      .getState()
      .replaceAllCards(tab.useCollectionStore.getState().cards.filter((c) => c.copyId !== 'spare'));
    await tab.settle();
    expect(ids(pushedUpserts())).toEqual([]);
    expect(ids(pushedDeletions())).toEqual(['card:spare']);

    await tab.sync.refreshNow();
    await tab.settle();
    const held = tab.useCollectionStore.getState().binders[0];
    expect(held.pinnedCopyIds).toEqual(['foil']);
    expect(held.pinnedKeys).toHaveLength(1);
  });

  it('records no collection value', async () => {
    const tab = await synced();
    putCard(card('later', 'Ponder'));
    putCard(card('latest', 'Ponder'));
    await failOnPageTwo(tab);
    spies.value.mockClear();

    const prices = await import('@/lib/collection/card-prices');
    prices.setPrices({
      'sf-Sol Ring': { usd: 2, pricedAt: Date.now() },
      'sf-Opt': { usd: 1, pricedAt: Date.now() },
      'sf-Ponder': { usd: 1, pricedAt: Date.now() },
    });
    tab.useCollectionStore.getState().reapplyCardPrices();
    await tab.useCollectionStore.getState().autoRefreshStalePrices();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ prices: {} })));
    await tab.useCollectionStore.getState().refreshPrices();
    await tab.settle();
    expect(spies.value).not.toHaveBeenCalled();

    await tab.sync.refreshNow();
    await tab.settle();
    expect(spies.value).toHaveBeenCalled();
  });

  it('swaps no stored image for a newer stamp', async () => {
    const url =
      'https://cards.scryfall.io/normal/front/a/b/00000000-0000-0000-0000-000000000001.webp';
    put('card', 'ring', { ...card('ring', 'Sol Ring'), imageNormal: `${url}?1` });
    const tab = await synced();
    put('card', 'ring', { ...card('ring', 'Sol Ring'), imageNormal: `${url}?1`, condition: 'lp' });
    putCard(card('later', 'Ponder'));
    await failOnPageTwo(tab);
    const images = await import('@/lib/cards/card-image-versions');
    images.setImageVersions({ '00000000-0000-0000-0000-000000000001': '2' });
    const apply = await import('@/lib/cards/refresh-image-versions');
    const stored = () => tab.useCollectionStore.getState().cards.map((c) => c.imageNormal);

    apply.applyImageVersionsToStores();
    expect(stored()).toContain(`${url}?1`);

    await tab.sync.refreshNow();
    await tab.settle();
    apply.applyImageVersionsToStores();
    expect(stored()).toContain(`${url}?2`);
  });

  it('settles no trade', async () => {
    const tab = await synced();
    putCard(card('later', 'Ponder'));
    putCard(card('latest', 'Ponder'));
    await failOnPageTwo(tab);
    const { settleTrade } = await import('@/lib/trade/use-trade-settlement');
    const offer = { id: 't1', status: 'accepted', settled: false, give: [], receive: [] };

    // Settlement catches up first; while that fails too, it must not settle.
    server.failAt = server.served + 1;
    expect(await settleTrade(offer as never)).toBe(false);
    expect(spies.settled).not.toHaveBeenCalled();

    server.failAt = 0;
    expect(await settleTrade(offer as never)).toBe(true);
  });
});

describe('the drift sweep', () => {
  /** A device row the server no longer has, so the counts disagree. */
  async function drifted(): Promise<Tab> {
    const tab = await synced();
    await tab.estore.putMany('card', [
      { id: 'stale', data: card('stale', 'Gone'), rev: 1, syncedRev: 1, deletedAt: null },
    ]);
    const next = await openTab();
    return next;
  }
  const cardIds = async (tab: Tab) => (await tab.estore.getAllLive('card')).map((r) => r.id).sort();

  it('keeps a row written while the refetch ran', async () => {
    const tab = await drifted();
    server.pageSize = 10;
    // Pull 1 is the delta, pull 2 the refetch. The edit can't be sent.
    server.before.set(server.served + 2, async () => {
      server.pushFails = true;
      const all = tab.useCollectionStore.getState().cards;
      await tab.useCollectionStore
        .getState()
        .replaceAllCards(all.map((c) => (c.copyId === 'stale' ? { ...c, condition: 'lp' } : c)));
      await tab.settle();
    });
    await tab.sync.startSync('u1');
    await tab.settle();
    expect(await cardIds(tab)).toEqual(['ring', 'spare', 'stale']);
  });

  it('does not re-create a row it has just swept', async () => {
    const tab = await drifted();
    server.pageSize = 10;
    // The stores hold the swept row until the rehydrate: save them right as
    // the sweep's delete is made.
    const real = IDBObjectStore.prototype.delete;
    let saved: Promise<void> | null = null;
    const hook = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
      this: IDBObjectStore,
      key
    ) {
      const request = real.call(this, key);
      if (!saved && JSON.stringify(key).includes('stale')) {
        const held = tab.useCollectionStore.getState().cards;
        expect(held.map((c) => c.copyId)).toContain('stale');
        saved = tab.sync.persistCardsState(held);
      }
      return request;
    });
    await tab.sync.startSync('u1');
    await saved;
    await tab.settle();
    hook.mockRestore();
    expect(saved).not.toBeNull();
    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });
});
