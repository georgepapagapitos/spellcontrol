/**
 * A person's own writes while a pull's pages are still landing (E1171): a
 * delete then Undo puts the very same row back and must reach the server,
 * while a row something else merely re-made (deck analysis, a price re-apply,
 * the oracle id backfill) is still unedited and must not.
 */
// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  betweenPages,
  card,
  deck,
  expectConverged,
  ids,
  openTab,
  put,
  putCard,
  putDeck,
  pushedUpserts,
  remove,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));
vi.mock('@/lib/api/combos', () => ({
  fetchOracleIds: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, `o-${id}`])),
}));

beforeEach(resetFake);

const live = (key: string) => server.rows.get(key)?.deletedAt === null;
const field = (key: string, name: string) =>
  (server.rows.get(key)!.data as unknown as Record<string, unknown>)[name];

/** The Undo button of the newest toast. */
async function undo(): Promise<void> {
  const { useToastsStore } = await import('@/store/toasts');
  const toasts = useToastsStore.getState().toasts.filter((t) => t.onAction);
  // Not awaited: see betweenPages.
  void toasts.at(-1)!.onAction!();
}

describe('delete, then Undo, between pages', () => {
  const rows = {
    card: (id: string) => card(id, 'Opt'),
    import: (id: string) => ({ id, name: id }),
    binder: (id: string) => ({ id, name: id }),
    list: (id: string) => ({ id, name: id, entries: [] }),
    deck: (id: string) => deck(id, []),
    cube: (id: string) => ({ id, name: id, picks: [], isPhysical: false }),
  };
  type Kind = keyof typeof rows;
  type Held = { id?: string; copyId?: string };

  async function held(tab: Tab, kind: Kind): Promise<Held[]> {
    const c = tab.useCollectionStore.getState();
    if (kind === 'card') return c.cards;
    if (kind === 'import') return c.importHistory;
    if (kind === 'binder') return c.binders;
    if (kind === 'list') return c.lists;
    if (kind === 'deck') return tab.useDecksStore.getState().decks;
    return (await import('@/store/cube')).useCubeStore.getState().saved;
  }
  const persist = (tab: Tab, kind: Kind, list: Held[]) => {
    const s = tab.sync;
    const rowsOf = list as never;
    if (kind === 'card') return s.persistCardsState(rowsOf);
    if (kind === 'import') return s.persistImportsState(rowsOf);
    if (kind === 'binder') return s.persistBindersState(rowsOf);
    if (kind === 'list') return s.persistListsState(rowsOf);
    if (kind === 'deck') return s.persistDecksState(rowsOf);
    return s.persistCubesState(rowsOf);
  };

  it.each(Object.keys(rows) as Kind[])('%s: the row comes back', async (kind) => {
    put(kind, 'x', rows[kind]('x'));
    put(kind, 'y', rows[kind]('y'));
    server.pageSize = 10;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    // Both rewritten elsewhere, one per page: page 1 (x) has landed.
    put(kind, 'x', { ...rows[kind]('x'), note: 'theirs' });
    put(kind, 'y', { ...rows[kind]('y'), note: 'theirs' });

    await betweenPages(tab, async () => {
      const before = await held(tab, kind);
      const rest = before.filter((r) => (r.copyId ?? r.id) !== 'x');
      await persist(tab, kind, rest);
      await tab.settle();
      expect(live(`${kind}:x`)).toBe(false);
      await persist(tab, kind, before);
    });

    expect(live(`${kind}:x`)).toBe(true);
    expect((await tab.estore.getAllLive(kind)).map((r) => r.id).sort()).toEqual(['x', 'y']);
  });

  it('an edit on a deck another device renamed is a conflict, the Undo too', async () => {
    const tab = await synced();
    putDeck({ ...deck('d2', []), name: 'From another device' });
    putDeck({ ...deck('d3', []), name: 'Also theirs' });
    await betweenPages(tab, async () => {
      const before = tab.useDecksStore.getState().decks;
      void tab.useDecksStore.getState().updateDeck('d2', { name: 'Mine' });
      await tab.settle();
      await tab.sync.persistDecksState(before);
    });
    // The tab never saw the other name, so neither write may replace it (E1186).
    expect(field('deck:d2', 'name')).toBe('From another device');
    const { useConflictsStore } = await import('@/store/conflicts');
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d2']);
  });

  it('a row the pull had already deleted comes back with the Undo', async () => {
    const tab = await synced();
    remove('deck', 'd2');
    putDeck({ ...deck('d3', []), name: 'Also theirs' });
    await betweenPages(tab, async () => {
      void tab.useDecksStore.getState().deleteDeck('d2');
      await tab.settle();
      await undo();
    });
    expect(live('deck:d2')).toBe(true);
    await expectConverged(tab);
  });

  it('a deck deleted from the editor, then the toast’s Undo', async () => {
    const tab = await synced();
    putDeck({ ...deck('d2', []), name: 'From another device' });
    putDeck({ ...deck('d3', []), name: 'Also theirs' });
    await betweenPages(tab, async () => {
      tab.useDecksStore.getState().deleteDeck('d2');
      await tab.settle();
      await undo();
    });
    expect(live('deck:d2')).toBe(true);
    await expectConverged(tab);
  });

  it('a binder deleted, then Undo', async () => {
    put('binder', 'b1', { id: 'b1', name: 'Rares' });
    put('binder', 'b2', { id: 'b2', name: 'Bulk' });
    const tab = await synced();
    put('binder', 'b1', { id: 'b1', name: 'Rares, renamed' });
    put('binder', 'b2', { id: 'b2', name: 'Bulk, renamed' });
    await betweenPages(tab, async () => {
      tab.useCollectionStore.getState().deleteBinder('b1');
      await tab.settle();
      await undo();
    });
    expect(live('binder:b1')).toBe(true);
  });

  it('bulk remove, then Undo with the same array', async () => {
    const tab = await synced();
    put('card', 'spare', { ...card('spare', 'Opt'), condition: 'lp' });
    putDeck({ ...deck('d3', []), name: 'x' });
    await betweenPages(tab, async () => {
      const all = tab.useCollectionStore.getState().cards;
      await tab.useCollectionStore.getState().replaceAllCards([]);
      await tab.settle();
      await tab.useCollectionStore.getState().replaceAllCards(all);
    });
    expect([live('card:ring'), live('card:spare')]).toEqual([true, true]);
  });

  it('clear collection, then Undo', async () => {
    const tab = await synced();
    put('card', 'spare', { ...card('spare', 'Opt'), condition: 'lp' });
    putDeck({ ...deck('d3', []), name: 'x' });
    let cleared: Promise<unknown> = Promise.resolve();
    await betweenPages(tab, async () => {
      const before = tab.useCollectionStore.getState().cards;
      // Not awaited: the clear ends with a pull, which waits for this one.
      cleared = tab.useCollectionStore.getState().clearCards();
      await vi.waitFor(() => expect(live('card:ring')).toBe(false));
      await vi.waitFor(async () => expect(await tab.estore.getAllLive('card')).toEqual([]));
      await tab.sync.persistCardsState(before);
    });
    await cleared;
    await tab.settle();
    expect([live('card:ring'), live('card:spare')]).toEqual([true, true]);
  });
});

describe('a row something else re-made is still unedited', () => {
  it('a deck analysis result, then an edit to another deck', async () => {
    const tab = await synced();
    const { setApplyingAnalysis } = await import('@/lib/sync/applying-analysis');
    putDeck({ ...deck('d2', []), name: 'From another device' });
    remove('deck', 'd3');
    putDeck(deck('d9', []));
    server.pageSize = 1;
    server.before.set(server.served + 3, async () => {
      const analysis = { bracketEstimation: null } as never;
      setApplyingAnalysis(true);
      tab.useDecksStore.getState().updateDeck('d2', analysis, true);
      tab.useDecksStore.getState().updateDeck('d3', analysis, true);
      setApplyingAnalysis(false);
      tab.useDecksStore.getState().updateDeck('d1', { name: 'Mine' });
      await tab.settle();
    });
    await tab.sync.refreshNow();
    await tab.settle();

    expect(ids(pushedUpserts())).toEqual(['deck:d1']);
    expect(field('deck:d2', 'name')).toBe('From another device');
    expect(live('deck:d3')).toBe(false);
  });

  /** Page 1 rewrites `ring`, page 2 deletes `spare`, page 3 is still to come. */
  async function midCardPull(act: (tab: Tab) => Promise<unknown> | unknown): Promise<void> {
    const tab = await synced();
    put('card', 'ring', { ...card('ring', 'Sol Ring'), condition: 'lp' });
    remove('card', 'spare');
    putCard(card('later', 'Ponder'));
    server.pageSize = 1;
    server.before.set(server.served + 3, async () => {
      await act(tab);
      const all = tab.useCollectionStore.getState().cards;
      await tab.useCollectionStore
        .getState()
        .replaceAllCards([...all, card('new', 'Opt') as never]);
      await tab.settle();
    });
    await tab.sync.refreshNow();
    await tab.settle();
  }

  const expectOnlyTheNewCard = () => {
    expect(ids(pushedUpserts())).toEqual(['card:new']);
    expect(field('card:ring', 'condition')).toBe('lp');
    expect(live('card:spare')).toBe(false);
  };

  it('a price re-apply, then an added card', async () => {
    await midCardPull(async (tab) => {
      const prices = await import('@/lib/collection/card-prices');
      prices.setPrices({
        'sf-Sol Ring': { usd: 2, pricedAt: Date.now() },
        'sf-Opt': { usd: 1, pricedAt: Date.now() },
      });
      tab.useCollectionStore.getState().reapplyCardPrices();
    });
    expectOnlyTheNewCard();
  });

  it('the oracle id backfill, then an added card', async () => {
    localStorage.removeItem('spellcontrol:oracleIdBackfillDone');
    await midCardPull(async (tab) => {
      await tab.sync.backfillOracleIds();
      expect(tab.useCollectionStore.getState().cards[0]).toHaveProperty('oracleId');
    });
    expectOnlyTheNewCard();
  });
});

describe('storage that refuses the mark', () => {
  it('still waits for the whole account', async () => {
    putDeck(deck('d1', [['Sol Ring', 'foil']]));
    putCard(card('plain', 'Sol Ring'));
    putCard(card('foil', 'Sol Ring', true));
    const real = localStorage.setItem.bind(localStorage);
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'spellcontrol-sync-partial') throw new DOMException('full', 'QuotaExceededError');
      real(key, value);
    });
    server.pageSize = 1;
    server.failAt = 2;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();

    expect(full).toHaveBeenCalled();
    expect(server.pushed).toEqual([]);
    expect(tab.useDecksStore.getState().decks[0].cards[0].allocatedCopyId).toBe('foil');
    full.mockRestore();
  });
});
