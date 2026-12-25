// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { pending } from '@/test/pending';
import { flushSync } from '@/lib/sync';
import { setApplyingServer } from '@/lib/sync/applying-server';

// Wrap local-cards so persistence stays real by default but the hydrate
// error path can be forced per-test (ESM named exports aren't reassignable).
vi.mock('@/lib/sync/local-cards', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/sync/local-cards')>();
  return {
    ...actual,
    saveCollection: vi.fn(actual.saveCollection),
    loadCollection: vi.fn(actual.loadCollection),
    clearCollection: vi.fn(actual.clearCollection),
  };
});

import { useCollectionStore } from './collection';
import { buildEditedCards, printingStubFromEnriched } from '@/lib/collection/edit-card';
import { useDecksStore } from './decks';
import { useToastsStore } from './toasts';
import { useScannerSettings } from '@/lib/scanner/scanner-settings';
import { saveCollection, loadCollection, clearCollection } from '@/lib/sync/local-cards';
import {
  _resetForTests as resetPriceCache,
  getPrice,
  setPrices,
} from '@/lib/collection/card-prices';
import {
  _resetOwnedAlertsForTests,
  readOwnedAlertResult,
  useOwnedAlertStore,
} from '@/lib/collection/owned-price-alerts';
import { useCurrencyStore } from '@/lib/collection/currency';
import { captureCollectionSnapshot } from '@/lib/collection/collection-snapshot';
import { holdRemoval } from '@/lib/collection/removal-undo';
import { materializeBinders } from '@/lib/binder/materialize';
import {
  clearValueHistory,
  getValueHistory,
  recordValueSnapshot,
} from '@/lib/collection/value-history';
import type { BinderDef, BinderInput, EnrichedCard, ListEntry, UploadResponse } from '../types';
import type { SavedCube } from './cube';

function enriched(
  overrides: Partial<EnrichedCard> & { copyId: string; scryfallId: string }
): EnrichedCard {
  return {
    name: 'Sol Ring',
    setCode: 'CMR',
    setName: 'Commander Legends',
    collectorNumber: '1',
    rarity: 'uncommon',
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    oracleId: 'oracle-solring',
    ...overrides,
  } as EnrichedCard;
}

function uploadResponse(cards: EnrichedCard[]): UploadResponse {
  return {
    cards,
    totalRows: cards.length,
    scryfallHits: cards.length,
    scryfallMisses: 0,
    unresolvedNames: [],
    fetchErrors: [],
    malformedRows: [],
    skippedUnownedRows: 0,
    clampedRows: 0,
    detectedFormat: 'plain',
  };
}

function binderInput(over: Partial<BinderInput> = {}): BinderInput {
  return {
    name: 'B',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#000',
    ...over,
  } as BinderInput;
}

function makeBinder(over: Partial<BinderDef> = {}): BinderDef {
  return {
    id: 'b1',
    name: 'Pinned',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#000',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  } as BinderDef;
}

const RESET = {
  cards: [],
  binders: [],
  lists: [],
  fileName: '',
  scryfallHits: 0,
  scryfallMisses: 0,
  uploadedAt: null,
  unresolvedNames: [],
  detectedFormat: '',
  importHistory: [],
  hydrating: false,
  isLoading: false,
  isRefreshingPrices: false,
  pricesEverLoaded: false,
  error: null,
  activeTab: 'uncategorized',
  editingBinder: null,
  search: '',
};

beforeEach(async () => {
  vi.mocked(loadCollection).mockClear();
  vi.mocked(saveCollection).mockClear();
  vi.mocked(clearCollection).mockClear();
  await clearCollection();
  useDecksStore.setState({ decks: [], hydrated: true });
  useCollectionStore.setState({ ...RESET });
  // Add settings is a persisted singleton — reset so a test that changes a
  // default (foil/LP/Japanese) can't leak into the next one.
  useScannerSettings.setState({
    defaultFinish: 'nonfoil',
    defaultCondition: 'nm',
    defaultLanguage: '',
    sound: true,
    showTotal: true,
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  // Drop the push debounce a mutation armed, so no timer outlives the test.
  await flushSync();
});

describe('hydrateCards', () => {
  it('loads a stored collection and preserves an explicit import history', async () => {
    await saveCollection({
      fileName: 'mine.csv',
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      scryfallHits: 1,
      scryfallMisses: 0,
      uploadedAt: 1234,
      importHistory: [{ id: 'i1', name: 'mine.csv', count: 1, format: 'plain', addedAt: 1234 }],
      lists: [],
    });
    useCollectionStore.setState({ ...RESET, hydrating: true });

    await useCollectionStore.getState().hydrateCards();

    const s = useCollectionStore.getState();
    expect(s.hydrating).toBe(false);
    expect(s.cards.map((c) => c.copyId)).toEqual(['c1']);
    expect(s.importHistory).toEqual([
      { id: 'i1', name: 'mine.csv', count: 1, format: 'plain', addedAt: 1234 },
    ]);
  });

  it('yields an empty history when nothing was ever imported', async () => {
    await saveCollection({
      fileName: '',
      cards: [],
      scryfallHits: 0,
      scryfallMisses: 0,
      uploadedAt: 0,
      importHistory: [],
      lists: [],
    });
    await useCollectionStore.getState().hydrateCards();
    expect(useCollectionStore.getState().importHistory).toEqual([]);
  });

  it('sets error and still clears hydrating when the load fails', async () => {
    vi.mocked(loadCollection).mockRejectedValueOnce(new Error('disk gone'));
    useCollectionStore.setState({ ...RESET, hydrating: true });

    await useCollectionStore.getState().hydrateCards();

    const s = useCollectionStore.getState();
    expect(s.error).toBe('disk gone');
    expect(s.hydrating).toBe(false);
  });

  it('remaps deck allocations when hydrated cards are present', async () => {
    await saveCollection({
      fileName: 'm',
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      scryfallHits: 1,
      scryfallMisses: 0,
      uploadedAt: 1,
      importHistory: [{ id: 'i', name: 'm', count: 1, format: '', addedAt: 1 }],
      lists: [],
    });
    const remapAllocations = vi.fn();
    useDecksStore.setState({
      decks: [{ id: 'd1' } as never],
      hydrated: true,
      remapAllocations,
    } as never);

    await useCollectionStore.getState().hydrateCards();
    expect(remapAllocations).toHaveBeenCalledTimes(1);
  });
});

describe('deleteImports', () => {
  it('is a no-op for an empty id list', async () => {
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await useCollectionStore.getState().deleteImports([]);
    expect(useCollectionStore.getState().cards).toHaveLength(1);
    expect(saveCollection).not.toHaveBeenCalled();
  });

  it('removes only the targeted import, keeping legacy un-stamped cards', async () => {
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' }),
        enriched({ copyId: 'b', scryfallId: 'sfB', importId: 'imp2' }),
        enriched({ copyId: 'legacy', scryfallId: 'sfL' }), // no importId — untouched
      ],
      importHistory: [
        { id: 'imp1', name: 'one', count: 1, format: '', addedAt: 1 },
        { id: 'imp2', name: 'two', count: 1, format: '', addedAt: 2 },
      ],
      fileName: 'two',
    });

    await useCollectionStore.getState().deleteImports(['imp1']);

    const s = useCollectionStore.getState();
    expect(s.cards.map((c) => c.copyId).sort()).toEqual(['b', 'legacy']);
    expect(s.importHistory.map((h) => h.id)).toEqual(['imp2']);
    expect(saveCollection).toHaveBeenCalled();
  });

  it('resets top-level metadata and clears the cache when the last import goes', async () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' })],
      importHistory: [{ id: 'imp1', name: 'one', count: 1, format: 'plain', addedAt: 1 }],
      fileName: 'one',
      scryfallHits: 1,
      detectedFormat: 'plain',
      uploadedAt: 1,
    });

    await useCollectionStore.getState().deleteImports(['imp1']);

    const s = useCollectionStore.getState();
    expect(s.cards).toEqual([]);
    expect(s.importHistory).toEqual([]);
    expect(s.fileName).toBe('');
    expect(s.scryfallHits).toBe(0);
    expect(s.detectedFormat).toBe('');
    expect(s.uploadedAt).toBeNull();
    expect(clearCollection).toHaveBeenCalled();
  });
});

describe('updateCard / replaceAllCards / addCard', () => {
  it('updateCard patches the matching copy, preserving copyId and others', async () => {
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 1 }),
        enriched({ copyId: 'c2', scryfallId: 'sf2', purchasePrice: 1 }),
      ],
    });
    await useCollectionStore.getState().updateCard('c1', { purchasePrice: 9 });
    const cards = useCollectionStore.getState().cards;
    expect(cards.find((c) => c.copyId === 'c1')?.purchasePrice).toBe(9);
    expect(cards.find((c) => c.copyId === 'c2')?.purchasePrice).toBe(1);
    expect(saveCollection).toHaveBeenCalled();
  });

  it('replaceAllCards remaps when a copy is lost, and persists either way', async () => {
    const remapAllocations = vi.fn();
    useDecksStore.setState({
      decks: [{ id: 'd1' } as never],
      hydrated: true,
      remapAllocations,
    } as never);
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'c1', scryfallId: 'sf1' }),
        enriched({ copyId: 'c2', scryfallId: 'sf2' }),
      ],
    });

    // Lost a copy → remap.
    await useCollectionStore
      .getState()
      .replaceAllCards([enriched({ copyId: 'c1', scryfallId: 'sf1' })]);
    expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['c1']);
    expect(remapAllocations).toHaveBeenCalledTimes(1);

    // Superset (no lost copy) → no further remap.
    await useCollectionStore
      .getState()
      .replaceAllCards([
        enriched({ copyId: 'c1', scryfallId: 'sf1' }),
        enriched({ copyId: 'c3', scryfallId: 'sf3' }),
      ]);
    expect(remapAllocations).toHaveBeenCalledTimes(1);
    expect(saveCollection).toHaveBeenCalled();
  });

  it('replaceAllCards sets an honest error when the local save fails', async () => {
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    vi.mocked(saveCollection).mockRejectedValueOnce(new Error('quota exceeded'));

    await useCollectionStore
      .getState()
      .replaceAllCards([enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 5 })]);

    expect(useCollectionStore.getState().error).toMatch(/couldn't be saved locally/);
  });

  it('addCard appends a fresh copy from a Scryfall card and returns its copyId', async () => {
    const [copyId] = await useCollectionStore.getState().addCard(
      {
        id: 'sfX',
        name: 'Test',
        set: 'tst',
        set_name: 'Test Set',
        collector_number: '1',
        rarity: 'common',
        oracle_id: 'o1',
      } as never,
      'foil'
    );
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === copyId);
    expect(card?.scryfallId).toBe('sfX');
    expect(saveCollection).toHaveBeenCalled();
  });

  it('addCard quantity creates N copies stamped with condition/language', async () => {
    const ids = await useCollectionStore.getState().addCard(
      {
        id: 'sfY',
        name: 'Playset',
        set: 'tst',
        set_name: 'Test Set',
        collector_number: '2',
        rarity: 'common',
        oracle_id: 'o2',
      } as never,
      'nonfoil',
      { quantity: 4, condition: 'lp', language: 'ja' }
    );
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const rows = useCollectionStore.getState().cards.filter((c) => ids.includes(c.copyId));
    expect(rows).toHaveLength(4);
    expect(rows.every((c) => c.condition === 'lp' && c.language === 'ja')).toBe(true);
  });

  it('addCard with proxy flags every copy and prices it at $0', async () => {
    const ids = await useCollectionStore.getState().addCard(
      {
        id: 'sfP',
        name: "Gaea's Cradle",
        set: 'usg',
        set_name: "Urza's Saga",
        collector_number: '321',
        rarity: 'rare',
        oracle_id: 'oP',
        prices: { usd: '1649.66' },
      } as never,
      'nonfoil',
      { quantity: 2, proxy: true }
    );
    const rows = useCollectionStore.getState().cards.filter((c) => ids.includes(c.copyId));
    expect(rows).toHaveLength(2);
    expect(rows.every((c) => c.proxy === true && c.purchasePrice === 0)).toBe(true);
  });

  // Quick add passes no finish. It used to land as non-foil whatever the
  // printing was, so a foil-only printing (TMC Dark Ritual) became a copy
  // that can't exist, priced off the wrong column.
  it('addCard with no finish takes the printing’s own first finish', async () => {
    const base = { name: 'Dark Ritual', set: 'tmc', set_name: 'TMNT', rarity: 'common' };
    const [foilOnly] = await useCollectionStore.getState().addCard({
      ...base,
      id: 'fo',
      collector_number: '131',
      finishes: ['foil'],
      prices: { usd: null, usd_foil: '7.81' },
    } as never);
    const [both] = await useCollectionStore.getState().addCard({
      ...base,
      id: 'nf',
      collector_number: '82',
      finishes: ['nonfoil', 'foil'],
    } as never);
    const cards = useCollectionStore.getState().cards;
    const fo = cards.find((c) => c.copyId === foilOnly);
    expect(fo?.finish).toBe('foil');
    expect(fo?.purchasePrice).toBe(7.81);
    expect(cards.find((c) => c.copyId === both)?.finish).toBe('nonfoil');
  });

  // Add settings (T153) — the "no dropdown, no 'Not set' asks twice" store
  // shared with the scanner. A quick add is exactly the call above (no
  // finish, no extras); it picks up the saved defaults instead of always
  // landing NM/English/whatever finish the printing happens to fall back to.
  it('addCard applies the Add settings defaults on a quick add', async () => {
    useScannerSettings.setState({
      defaultFinish: 'foil',
      defaultCondition: 'lp',
      defaultLanguage: 'ja',
    });
    const [id] = await useCollectionStore.getState().addCard({
      id: 'q1',
      name: 'Quick',
      set: 'tst',
      set_name: 'Test Set',
      collector_number: '9',
      rarity: 'common',
      finishes: ['nonfoil', 'foil'],
    } as never);
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === id);
    expect(card?.finish).toBe('foil');
    expect(card?.condition).toBe('lp');
    expect(card?.language).toBe('ja');
  });

  it('addCard leaves an explicit extras object from the picker exactly as given', async () => {
    useScannerSettings.setState({
      defaultFinish: 'foil',
      defaultCondition: 'lp',
      defaultLanguage: 'ja',
    });
    const [id] = await useCollectionStore.getState().addCard(
      {
        id: 'q2',
        name: 'Explicit',
        set: 'tst',
        set_name: 'Test Set',
        collector_number: '10',
        rarity: 'common',
        finishes: ['nonfoil', 'foil'],
      } as never,
      'nonfoil',
      { quantity: 1, condition: 'mp', language: 'de' }
    );
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === id);
    expect(card?.finish).toBe('nonfoil');
    expect(card?.condition).toBe('mp');
    expect(card?.language).toBe('de');
  });

  it('addCard records nothing for the unmarked NM/English defaults', async () => {
    const [id] = await useCollectionStore.getState().addCard({
      id: 'q3',
      name: 'Unmarked',
      set: 'tst',
      set_name: 'Test Set',
      collector_number: '11',
      rarity: 'common',
      finishes: ['nonfoil', 'foil'],
    } as never);
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === id);
    expect(card?.condition).toBeUndefined();
    expect(card?.language).toBeUndefined();
  });

  it('addCard: a foil default on a nonfoil-only printing lands nonfoil', async () => {
    useScannerSettings.setState({ defaultFinish: 'foil' });
    const [id] = await useCollectionStore.getState().addCard({
      id: 'q4',
      name: 'NonfoilOnly',
      set: 'tst',
      set_name: 'Test Set',
      collector_number: '12',
      rarity: 'common',
      finishes: ['nonfoil'],
    } as never);
    const card = useCollectionStore.getState().cards.find((c) => c.copyId === id);
    expect(card?.finish).toBe('nonfoil');
  });

  it('addCard sets an honest error when the local save fails', async () => {
    vi.mocked(saveCollection).mockRejectedValueOnce(new Error('quota exceeded'));

    await useCollectionStore.getState().addCard({
      id: 'sfZ',
      name: 'Test',
      set: 'tst',
      set_name: 'Test Set',
      collector_number: '3',
      rarity: 'common',
      oracle_id: 'o3',
    } as never);

    expect(useCollectionStore.getState().error).toMatch(/couldn't be saved locally/);
  });
});

describe('refreshPrices', () => {
  it('returns early with no cards (no request)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await useCollectionStore.getState().refreshPrices();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useCollectionStore.getState().isRefreshingPrices).toBe(false);
  });

  it('returns early when there are no usable scryfall ids', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: '' })] });
    await useCollectionStore.getState().refreshPrices();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs no point when the refresh priced nothing — $0 would read as a deleted collection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) })
    );
    // An earlier test leaves sf1 in the device price cache, which the refresh
    // would carry over; this card has never been priced anywhere.
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    await recordValueSnapshot(420);
    try {
      useCollectionStore.setState({
        cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 0 })],
      });
      await useCollectionStore.getState().refreshPrices();
      await new Promise((r) => setTimeout(r, 0));
      expect((await getValueHistory()).map((p) => p.value)).toEqual([420]);
    } finally {
      await clearValueHistory();
    }
  });

  it('clears a previous run’s error banner on a successful refresh', async () => {
    // Nothing else cleared `error`, so one blip's message stuck on the
    // Collection page through every later successful refresh until the user
    // hit Dismiss.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) })
    );
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      error: 'Price refresh timed out.',
    });
    await useCollectionStore.getState().refreshPrices();
    expect(useCollectionStore.getState().error).toBeNull();
  });

  it('stamps hits, marks requested misses fresh, leaves non-requested cards alone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ prices: { 'sf-hit': { usd: 12.5, pricedAt: 5000 } } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'h', scryfallId: 'sf-hit', purchasePrice: 1 }),
        enriched({ copyId: 'm', scryfallId: 'sf-miss', purchasePrice: 2 }),
        enriched({ copyId: 'o', scryfallId: 'sf-other', purchasePrice: 3 }),
      ],
    });

    await useCollectionStore.getState().refreshPrices(['sf-hit', 'sf-miss', '']);

    const byId = Object.fromEntries(useCollectionStore.getState().cards.map((c) => [c.copyId, c]));
    expect(byId.h.purchasePrice).toBe(12.5);
    expect(byId.h.pricedAt).toBe(5000);
    expect(byId.m.purchasePrice).toBe(2);
    expect(typeof byId.m.pricedAt).toBe('number'); // requested-but-missing → freshly stamped
    expect(byId.o.pricedAt).toBeUndefined(); // not requested → untouched
    expect(useCollectionStore.getState().isRefreshingPrices).toBe(false);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.scryfallIds.sort()).toEqual(['sf-hit', 'sf-miss']);
  });

  it('raises the owned-card alert only once it is switched on (E1102)', async () => {
    const prices = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ prices: { sf1: { usd: 20, pricedAt: 9000 } } }),
    });
    const run = async () => {
      vi.stubGlobal('fetch', prices);
      useToastsStore.setState({ toasts: [] });
      useCollectionStore.setState({
        cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 10 })],
      });
      await useCollectionStore.getState().refreshPrices();
      return useToastsStore.getState().toasts.map((t) => t.message);
    };
    _resetOwnedAlertsForTests();
    expect(await run()).not.toContain('1 card you own moved past your price alert.');
    useOwnedAlertStore.getState().update({ enabled: true });
    expect(await run()).toContain('1 card you own moved past your price alert.');
    expect(readOwnedAlertResult('USD', Date.now())?.hits[0]).toMatchObject({
      before: 10,
      after: 20,
    });
    _resetOwnedAlertsForTests();
  });

  it('never carries a manual price override into the shared price cache', async () => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) })
    );
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 500, priceOverride: 500 }),
      ],
    });

    await useCollectionStore.getState().refreshPrices();

    expect(getPrice('sf1')).toBeUndefined();
  });

  it('a EUR price survives a save of the card (quantity edit, then reload)', async () => {
    resetPriceCache();
    setPrices({ sf1: { usd: 2, eur: 1.7, pricedAt: 7000 } });
    useCurrencyStore.getState().setCurrency('EUR');
    try {
      const one = enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 1.7, pricedAt: 7000 });
      await useCollectionStore.getState().replaceAllCards([one, { ...one, copyId: 'c2' }]);
      useCollectionStore.getState().reapplyCardPrices();

      expect(useCollectionStore.getState().cards.map((c) => c.purchasePrice)).toEqual([1.7, 1.7]);
      expect(getPrice('sf1')).toEqual({ usd: 2, eur: 1.7, pricedAt: 7000 });
    } finally {
      useCurrencyStore.getState().setCurrency('USD');
    }
  });

  it('stamps a foil copy with the foil price, not the non-foil one', async () => {
    // Server returns a per-finish block for the printing; the foil copy must
    // pick usdFoil, the non-foil copy usd — same scryfallId, different prices.
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        prices: { sf1: { usd: 2, usdFoil: 9, usdEtched: 0, pricedAt: 7000 } },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'nf', scryfallId: 'sf1', finish: 'nonfoil', purchasePrice: 0 }),
        enriched({ copyId: 'fo', scryfallId: 'sf1', finish: 'foil', purchasePrice: 0 }),
      ],
    });

    await useCollectionStore.getState().refreshPrices();

    const byId = Object.fromEntries(useCollectionStore.getState().cards.map((c) => [c.copyId, c]));
    expect(byId.nf.purchasePrice).toBe(2);
    expect(byId.fo.purchasePrice).toBe(9);
  });

  it('stores the EUR side of the server response and stamps it when EUR is active', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        prices: {
          sf1: {
            usd: 2,
            usdFoil: 0,
            usdEtched: 0,
            eur: 1.7,
            eurFoil: 0,
            eurEtched: 0,
            pricedAt: 7000,
          },
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 0 })],
    });
    useCurrencyStore.getState().setCurrency('EUR');
    try {
      await useCollectionStore.getState().refreshPrices();
      expect(useCollectionStore.getState().cards[0].purchasePrice).toBe(1.7);
      // The cached entry keeps BOTH currencies — reapply flips values in place.
      useCurrencyStore.getState().setCurrency('USD');
      useCollectionStore.getState().reapplyCardPrices();
      expect(useCollectionStore.getState().cards[0].purchasePrice).toBe(2);
    } finally {
      useCurrencyStore.getState().setCurrency('USD');
    }
  });

  it('reapplyCardPrices marks a pre-EUR cache entry as unpriced under EUR (stale → backfill)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ prices: { sf1: { usd: 2, pricedAt: 7000 } } }), // pre-EUR server shape
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 0 })],
    });
    await useCollectionStore.getState().refreshPrices();
    expect(useCollectionStore.getState().cards[0].purchasePrice).toBe(2);

    useCurrencyStore.getState().setCurrency('EUR');
    try {
      useCollectionStore.getState().reapplyCardPrices();
      const c = useCollectionStore.getState().cards[0];
      expect(c.purchasePrice).toBe(0);
      expect(c.pricedAt).toBeUndefined(); // counts as maximally stale
    } finally {
      useCurrencyStore.getState().setCurrency('USD');
    }
  });

  it('falls back to every unique collection id when called with no args', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ prices: {} }),
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'a', scryfallId: 'sf1' }),
        enriched({ copyId: 'b', scryfallId: 'sf1' }),
        enriched({ copyId: 'c', scryfallId: 'sf2' }),
      ],
    });
    await useCollectionStore.getState().refreshPrices();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.scryfallIds.sort()).toEqual(['sf1', 'sf2']);
  });

  it('sets an error from a non-ok response and clears the spinner', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: 'rate limited' }),
      })
    );
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    // Re-throws so callers (SettingsPage) can show a truthful error toast...
    await expect(
      useCollectionStore.getState().refreshPrices(undefined, { track: true })
    ).rejects.toThrow('rate limited');
    // ...while still recording the error and clearing the spinner + tracked progress.
    expect(useCollectionStore.getState().error).toBe('rate limited');
    expect(useCollectionStore.getState().isRefreshingPrices).toBe(false);
    expect(useCollectionStore.getState().priceRefreshProgress).toBeNull();
  });

  it('re-throws and sets an error when the request throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await expect(useCollectionStore.getState().refreshPrices()).rejects.toThrow('offline');
    expect(useCollectionStore.getState().error).toBe('offline');
    expect(useCollectionStore.getState().isRefreshingPrices).toBe(false);
    expect(useCollectionStore.getState().priceRefreshProgress).toBeNull();
  });

  it('retries a transient 502 and succeeds — the native boot-refresh symptom', async () => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    // A cold/restarting Fly machine answers the first attempt with a 502, then
    // recovers. This is the exact shape that made a native boot-time refresh
    // fail where the warm web app didn't. It must NOT surface — a retry wins.
    let call = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
      call++;
      if (call === 1) {
        return Promise.resolve({
          ok: false,
          status: 502,
          json: async () => ({ error: 'Bad Gateway' }),
        });
      }
      const { scryfallIds } = JSON.parse(init.body) as { scryfallIds: string[] };
      const prices = Object.fromEntries(
        scryfallIds.map((id) => [id, { usd: 5, usdFoil: 0, usdEtched: 0, pricedAt: 1000 }])
      );
      return Promise.resolve({ ok: true, json: async () => ({ prices }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });

    await expect(useCollectionStore.getState().refreshPrices()).resolves.toBeUndefined();

    expect(call).toBe(2); // one 502, one retry that succeeded
    expect(useCollectionStore.getState().error).toBeNull();
    expect(useCollectionStore.getState().cards[0].purchasePrice).toBe(5);
  });

  it('surfaces a 502 that never recovers after exhausting retries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => ({ error: 'Bad Gateway' }),
      })
    );
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await expect(useCollectionStore.getState().refreshPrices()).rejects.toThrow('Bad Gateway');
    expect(useCollectionStore.getState().isRefreshingPrices).toBe(false);
  });

  // E1122: the body read is inside the request's timeout and its retry now.
  // An OK response whose body never finishes, or whose JSON won't parse, is
  // retried like a request that failed, up to the same two retries.
  it.each([
    ['a body that never finishes', () => ({ ok: true, json: () => pending({}) })],
    [
      'JSON that will not parse',
      () => ({ ok: true, json: () => Promise.reject(new SyntaxError('Unexpected token <')) }),
    ],
  ])('retries %s on an OK response, and stops after two retries', async (_, bad) => {
    vi.useFakeTimers();
    try {
      resetPriceCache();
      localStorage.removeItem('spellcontrol:card-prices');
      let call = 0;
      const good = (init: { body: string }) => {
        const { scryfallIds } = JSON.parse(init.body) as { scryfallIds: string[] };
        const prices = Object.fromEntries(
          scryfallIds.map((id) => [id, { usd: 5, usdFoil: 0, usdEtched: 0, pricedAt: 1000 }])
        );
        return { ok: true, json: async () => ({ prices }) };
      };
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init: { body: string }) => {
          call++;
          return Promise.resolve(call === 1 ? bad() : good(init));
        })
      );
      useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
      const run = useCollectionStore.getState().refreshPrices();
      await vi.advanceTimersByTimeAsync(120_000);
      await run;
      expect(call).toBe(2);
      expect(useCollectionStore.getState().cards[0].purchasePrice).toBe(5);

      // Never good: the first try and two retries, then it surfaces.
      call = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          call++;
          return Promise.resolve(bad());
        })
      );
      const failing = useCollectionStore
        .getState()
        .refreshPrices(['sf1'])
        .then(
          () => null,
          (e: Error) => e
        );
      await vi.advanceTimersByTimeAsync(3 * 120_000);
      expect(await failing).toBeInstanceOf(Error);
      expect(call).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pages a >1000-printing collection into chunks and prices ALL of it', async () => {
    // The server caps each request at 1000 ids; without client paging a large
    // collection only prices its first 1000 (and which 1000 is array-order
    // dependent → cross-device $0 divergence). Echo a price for every id asked.
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    const fetchMock = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
      const { scryfallIds } = JSON.parse(init.body) as { scryfallIds: string[] };
      const prices = Object.fromEntries(scryfallIds.map((id) => [id, { usd: 5, pricedAt: 1000 }]));
      return Promise.resolve({ ok: true, json: async () => ({ prices }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: Array.from({ length: 1001 }, (_, i) =>
        enriched({ copyId: `c${i}`, scryfallId: `sf${i}`, purchasePrice: 0 })
      ),
    });

    await useCollectionStore.getState().refreshPrices();

    expect(fetchMock).toHaveBeenCalledTimes(2); // 1000 + 1
    const cards = useCollectionStore.getState().cards;
    expect(cards).toHaveLength(1001);
    expect(cards.every((c) => c.purchasePrice === 5)).toBe(true); // none left at $0
  });

  it('surfaces chunk progress while a tracked (manual) refresh runs, then clears it', async () => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    const seen: Array<{ done: number; total: number } | null> = [];
    const fetchMock = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
      // Snapshot the live progress as each chunk's request is issued.
      seen.push(useCollectionStore.getState().priceRefreshProgress);
      const { scryfallIds } = JSON.parse(init.body) as { scryfallIds: string[] };
      const prices = Object.fromEntries(scryfallIds.map((id) => [id, { usd: 5, pricedAt: 1000 }]));
      return Promise.resolve({ ok: true, json: async () => ({ prices }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: Array.from({ length: 1001 }, (_, i) =>
        enriched({ copyId: `c${i}`, scryfallId: `sf${i}`, purchasePrice: 0 })
      ),
    });

    await useCollectionStore.getState().refreshPrices(undefined, { track: true });

    // 2 chunks: chunk 1's request sees 0/2, chunk 2's sees 1/2 (prior chunk done).
    expect(seen).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
    ]);
    expect(useCollectionStore.getState().priceRefreshProgress).toBeNull(); // cleared after
  });

  it('keeps prices from earlier chunks when a later chunk drops (no all-or-nothing $0)', async () => {
    // The flaky-network bug: a multi-chunk refresh used to persist only after
    // ALL chunks landed, so one dropped chunk discarded everything → the whole
    // collection stuck at $0. Now each chunk persists as it lands.
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    let call = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
      call++;
      // Chunk 1 succeeds; chunk 2 drops the connection on every (retried) attempt.
      if (call >= 2) return Promise.reject(new Error('network'));
      const { scryfallIds } = JSON.parse(init.body) as { scryfallIds: string[] };
      const prices = Object.fromEntries(scryfallIds.map((id) => [id, { usd: 5, pricedAt: 1000 }]));
      return Promise.resolve({ ok: true, json: async () => ({ prices }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: Array.from({ length: 1001 }, (_, i) =>
        enriched({ copyId: `c${i}`, scryfallId: `sf${i}`, purchasePrice: 0 })
      ),
    });

    await expect(useCollectionStore.getState().refreshPrices()).rejects.toThrow();

    // Chunk 1's 1000 cards are priced despite chunk 2 failing — not stuck at $0.
    const cards = useCollectionStore.getState().cards;
    expect(cards.filter((c) => c.purchasePrice === 5)).toHaveLength(1000);
  });

  it('leaves progress null for an untracked (background) refresh', async () => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    let sawProgress = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        if (useCollectionStore.getState().priceRefreshProgress !== null) sawProgress = true;
        return Promise.resolve({ ok: true, json: async () => ({ prices: {} }) });
      })
    );
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });

    await useCollectionStore.getState().refreshPrices(); // no track → silent

    expect(sawProgress).toBe(false);
    expect(useCollectionStore.getState().priceRefreshProgress).toBeNull();
  });

  it('does not freeze a server-miss $0 card as fresh (keeps it stale to retry)', async () => {
    // A card the server has no price for must stay stale, not be stamped fresh —
    // otherwise a refresh run while the server cache was cold freezes it at $0
    // forever (the cross-device blank-prices bug).
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) })
    );
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'x', scryfallId: 'sfx', purchasePrice: 0 })],
    });

    await useCollectionStore.getState().refreshPrices();

    const card = useCollectionStore.getState().cards[0];
    expect(card.purchasePrice).toBe(0);
    expect(card.pricedAt).toBeUndefined(); // NOT stamped → still counts as stale
  });

  it('carries a POSITIVE last-known price over a transient server miss', async () => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) })
    );
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'p', scryfallId: 'sfp', purchasePrice: 7 })],
    });

    await useCollectionStore.getState().refreshPrices();

    const card = useCollectionStore.getState().cards[0];
    expect(card.purchasePrice).toBe(7); // kept, not flashed to $0
    expect(typeof card.pricedAt).toBe('number'); // refreshed timestamp
  });
});

describe('refreshPrices — binder auto-move notifications (T21)', () => {
  beforeEach(() => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    useToastsStore.getState().clear();
  });

  const highValueBinder = (over: Partial<BinderDef> = {}): BinderDef =>
    makeBinder({
      id: 'bhv',
      name: 'High Value',
      filterGroups: [{ filter: { priceMin: 50 } }],
      ...over,
    });

  const priceResponse = (prices: Record<string, number>) =>
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        prices: Object.fromEntries(
          Object.entries(prices).map(([id, usd]) => [id, { usd, pricedAt: 1000 }])
        ),
      }),
    });

  it('toasts a move INTO a binder when a price crosses the threshold', async () => {
    vi.stubGlobal('fetch', priceResponse({ 't21-a': 60 }));
    useCollectionStore.setState({
      binders: [highValueBinder()],
      cards: [enriched({ copyId: 'a', scryfallId: 't21-a', name: 'Sol Ring', purchasePrice: 40 })],
    });

    await useCollectionStore.getState().refreshPrices();

    const toasts = useToastsStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe('Sol Ring moved to High Value (price ↑)');
    expect(toasts[0].tone).toBe('info');
    expect(toasts[0].actionLabel).toBe('View binder');
  });

  it('toasts a move OUT to Uncategorized when a price drops below the threshold', async () => {
    vi.stubGlobal('fetch', priceResponse({ 't21-a': 40 }));
    useCollectionStore.setState({
      binders: [highValueBinder()],
      cards: [enriched({ copyId: 'a', scryfallId: 't21-a', name: 'Sol Ring', purchasePrice: 60 })],
    });

    await useCollectionStore.getState().refreshPrices();

    const toasts = useToastsStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe('Sol Ring left High Value (price ↓)');
    // No destination binder to open → plain (actionless) toast.
    expect(toasts[0].actionLabel).toBeUndefined();
  });

  it('does not toast when membership is unchanged', async () => {
    vi.stubGlobal('fetch', priceResponse({ 't21-a': 70 }));
    useCollectionStore.setState({
      binders: [highValueBinder()],
      cards: [enriched({ copyId: 'a', scryfallId: 't21-a', purchasePrice: 60 })], // stays >= 50
    });

    await useCollectionStore.getState().refreshPrices();
    expect(useToastsStore.getState().toasts).toHaveLength(0);
  });

  it('collapses into a single digest toast when more cards move than the cap', async () => {
    const ids = ['t21-1', 't21-2', 't21-3', 't21-4', 't21-5'];
    vi.stubGlobal('fetch', priceResponse(Object.fromEntries(ids.map((id) => [id, 60]))));
    useCollectionStore.setState({
      binders: [highValueBinder()],
      cards: ids.map((id, i) =>
        enriched({ copyId: `c${i}`, scryfallId: id, name: `Card ${i}`, purchasePrice: 40 })
      ),
    });

    await useCollectionStore.getState().refreshPrices();

    const toasts = useToastsStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe('Prices updated. 5 cards moved between binders.');
    expect(toasts[0].actionLabel).toBe('View');
  });

  it('does not count deck-allocated copies as moves for hideDeckAllocated binders', async () => {
    vi.stubGlobal('fetch', priceResponse({ 't21-a': 60 }));
    useDecksStore.setState({
      decks: [
        {
          id: 'd1',
          name: 'Deck',
          color: '#000',
          cards: [{ slotId: 's1', card: { id: 'x', name: 'Sol Ring' }, allocatedCopyId: 'a' }],
          sideboard: [],
        } as unknown as ReturnType<typeof useDecksStore.getState>['decks'][number],
      ],
      hydrated: true,
    });
    useCollectionStore.setState({
      binders: [highValueBinder({ hideDeckAllocated: false })],
      cards: [enriched({ copyId: 'a', scryfallId: 't21-a', name: 'Sol Ring', purchasePrice: 40 })],
    });

    await useCollectionStore.getState().refreshPrices();
    expect(useToastsStore.getState().toasts).toHaveLength(0);
  });
});

describe('autoRefreshStalePrices', () => {
  const THROTTLE_KEY = 'spellcontrol:lastPriceAutoRefreshAttempt.2';
  beforeEach(() => localStorage.removeItem(THROTTLE_KEY));

  it('no-ops with an empty collection', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips when every price is fresh (priced within the last day)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', pricedAt: Date.now() })],
    });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still re-values the log when prices are fresh — the authed-boot catch-all', async () => {
    // The authed boot writes `cards` from sync's rehydrate, under the
    // applyingServer guard, so the store subscriber never sees them arrive;
    // with prices restored fresh from the device cache no refresh runs either.
    // Without this catch-all the hero keeps reporting a stale $0.
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await recordValueSnapshot(0);
    try {
      useCollectionStore.setState({
        cards: [
          enriched({ copyId: 'c1', scryfallId: 'sf1', pricedAt: Date.now(), purchasePrice: 30 }),
          enriched({ copyId: 'c2', scryfallId: 'sf2', pricedAt: Date.now(), purchasePrice: 12 }),
        ],
      });
      await useCollectionStore.getState().autoRefreshStalePrices();
      expect(fetchMock).not.toHaveBeenCalled();
      await vi.waitFor(async () => {
        const points = await getValueHistory();
        expect(points[points.length - 1].value).toBe(42);
      });
    } finally {
      await clearValueHistory();
    }
  });

  it('refreshes when a price is stale and records the attempt timestamp', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) });
    vi.stubGlobal('fetch', fetchMock);
    // no pricedAt → maximally stale
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Number(localStorage.getItem(THROTTLE_KEY))).toBeGreaterThan(0);
  });

  it('skips when an attempt fired within the retry window', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem(THROTTLE_KEY, String(Date.now()));
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swallows the refresh error so a background run never rejects', async () => {
    // refreshPrices re-throws on failure (so SettingsPage can toast); the
    // background auto-refresh must absorb it — no unhandled rejection on boot.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await expect(useCollectionStore.getState().autoRefreshStalePrices()).resolves.toBeUndefined();
  });

  it('leaves no error banner behind when the background run fails', async () => {
    // Swallowing the rejection is not enough: refreshPrices writes the message
    // into `error`, which CollectionPage renders as a banner. A refresh the user
    // never asked for must not put a raw network exception on screen — on native
    // this surfaced OkHttp's 'Unable to resolve host "spellcontrol.com"…' at
    // launch whenever the radio hadn't re-associated before the boot refresh.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('Unable to resolve host "spellcontrol.com"'))
    );
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(useCollectionStore.getState().error).toBeNull();
  });

  it('skips when the browser reports offline', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const desc = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
    try {
      await useCollectionStore.getState().autoRefreshStalePrices();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (desc) Object.defineProperty(navigator, 'onLine', desc);
      else Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    }
  });

  it('shows the progress pill when the whole collection is unpriced (fresh device)', async () => {
    // Capture priceRefreshProgress at fetch time — the pill is live during the
    // run, then cleared. A freshly-synced device is unpriced everywhere.
    let progressDuringFetch: unknown = null;
    const fetchMock = vi.fn().mockImplementation(async () => {
      progressDuringFetch = useCollectionStore.getState().priceRefreshProgress;
      return { ok: true, json: async () => ({ prices: {} }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 0 }),
        enriched({ copyId: 'c2', scryfallId: 'sf2', purchasePrice: 0 }),
      ],
    });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).toHaveBeenCalled();
    expect(progressDuringFetch).not.toBeNull();
    expect(useCollectionStore.getState().priceRefreshProgress).toBeNull(); // cleared after
  });

  it('stays silent (no pill) when some cards are already priced (routine staleness)', async () => {
    let progressDuringFetch: unknown = 'unset';
    const fetchMock = vi.fn().mockImplementation(async () => {
      progressDuringFetch = useCollectionStore.getState().priceRefreshProgress;
      return { ok: true, json: async () => ({ prices: {} }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    // Stale (priced back at epoch) but a real price exists → a normal daily
    // refresh, not a fresh fill, so the pill must not flash.
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 2, pricedAt: 1 })],
    });
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).toHaveBeenCalled();
    expect(progressDuringFetch).toBeNull();
  });

  // B3-02: `pricesEverLoaded` is the widened pending guard that stops a fresh
  // sync from flashing a confident $0 — it must flip true on every exit path
  // (not just the ones that actually fetch), or a collection with nothing
  // stale would shimmer forever instead of settling.
  it('resolves pricesEverLoaded on every exit path', async () => {
    const cases: Array<{ name: string; setup: () => void; fetch: () => unknown }> = [
      { name: 'empty collection', setup: () => {}, fetch: vi.fn() },
      {
        name: 'nothing stale',
        setup: () =>
          useCollectionStore.setState({
            cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', pricedAt: Date.now() })],
          }),
        fetch: vi.fn(),
      },
      {
        name: 'throttled',
        setup: () => {
          localStorage.setItem(THROTTLE_KEY, String(Date.now()));
          useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] });
        },
        fetch: vi.fn(),
      },
      {
        name: 'stale, refresh succeeds',
        setup: () =>
          useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] }),
        fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) }),
      },
      {
        name: 'stale, refresh fails',
        setup: () =>
          useCollectionStore.setState({ cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })] }),
        fetch: vi.fn().mockRejectedValue(new Error('offline')),
      },
    ];

    for (const { setup, fetch } of cases) {
      localStorage.removeItem(THROTTLE_KEY);
      useCollectionStore.setState({ ...RESET });
      setup();
      vi.stubGlobal('fetch', fetch);
      expect(useCollectionStore.getState().pricesEverLoaded).toBe(false);
      await useCollectionStore.getState().autoRefreshStalePrices();
      expect(useCollectionStore.getState().pricesEverLoaded).toBe(true);
    }
  });
});

describe('backup snapshot / restore', () => {
  it('builds a snapshot with a populated collection', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      fileName: 'mine.csv',
      binders: [makeBinder()],
      importHistory: [{ id: 'i', name: 'mine.csv', count: 1, format: '', addedAt: 1 }],
    });
    const backup = useCollectionStore.getState().buildBackupSnapshot();
    expect(backup.collection?.cards).toHaveLength(1);
    expect(backup.collection?.fileName).toBe('mine.csv');
    expect(backup.binders).toHaveLength(1);
  });

  it('builds a snapshot with a null collection when there are no cards', () => {
    useCollectionStore.setState({ cards: [], binders: [makeBinder()] });
    const backup = useCollectionStore.getState().buildBackupSnapshot();
    expect(backup.collection).toBeNull();
    expect(backup.binders).toHaveLength(1);
  });

  it('restores cards + binders from a backup and persists', async () => {
    const backup = {
      format: 'spellcontrol-backup' as const,
      version: 1,
      exportedAt: 1,
      collection: {
        fileName: 'restored.csv',
        cards: [enriched({ copyId: 'r1', scryfallId: 'sf1' })],
        scryfallHits: 1,
        scryfallMisses: 0,
        uploadedAt: 42,
        importHistory: [{ id: 'i', name: 'restored.csv', count: 1, format: '', addedAt: 42 }],
        lists: [],
      },
      binders: [makeBinder({ id: 'rb' })],
    };
    await useCollectionStore.getState().restoreFromBackup(backup);
    const s = useCollectionStore.getState();
    expect(s.cards.map((c) => c.copyId)).toEqual(['r1']);
    expect(s.fileName).toBe('restored.csv');
    expect(s.activeTab).toBe('rb');
    expect(saveCollection).toHaveBeenCalled();
    expect((await loadCollection())?.cards).toHaveLength(1);
  });

  it('restoring a collection-less backup empties cards and clears the cache', async () => {
    useCollectionStore.setState({ cards: [enriched({ copyId: 'x', scryfallId: 'sf1' })] });
    const backup = {
      format: 'spellcontrol-backup' as const,
      version: 1,
      exportedAt: 1,
      collection: null,
      binders: [],
    };
    await useCollectionStore.getState().restoreFromBackup(backup);
    const s = useCollectionStore.getState();
    expect(s.cards).toEqual([]);
    expect(s.activeTab).toBe('uncategorized');
    expect(clearCollection).toHaveBeenCalled();
  });

  // Guard (E1083): the JSON backup used to omit cubes entirely, so a guest had
  // no cube backup path. Present = replace; absent = leave alone.
  it('restores saved cubes from a backup and leaves them alone when the backup has none', async () => {
    const { useCubeStore } = await import('./cube');
    const keep = { id: 'c-keep', name: 'Keep', size: 360, picks: [] } as unknown as SavedCube;
    const fromBackup = {
      id: 'c-new',
      name: 'Restored',
      size: 540,
      picks: [],
    } as unknown as SavedCube;
    useCubeStore.setState({ saved: [keep], loadedId: 'c-keep' });
    const base = {
      format: 'spellcontrol-backup' as const,
      exportedAt: 1,
      collection: null,
      binders: [],
    };

    // Old-format backup (no cubes key): existing cubes untouched.
    await useCollectionStore.getState().restoreFromBackup({ ...base, version: 1 });
    expect(useCubeStore.getState().saved).toEqual([keep]);
    expect(useCubeStore.getState().loadedId).toBe('c-keep');

    // Backup with cubes: replaced wholesale, a dangling loadedId is cleared.
    await useCollectionStore
      .getState()
      .restoreFromBackup({ ...base, version: 2, cubes: [fromBackup] });
    expect(useCubeStore.getState().saved).toEqual([fromBackup]);
    expect(useCubeStore.getState().loadedId).toBeNull();
  });
});

describe('binder card customization', () => {
  it('pinCardToBinder pins once, captures the durable key, and is idempotent', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1', finish: 'nonfoil' })],
      binders: [makeBinder()],
    });
    expect(useCollectionStore.getState().pinCardToBinder('b1', 'c1')).toBe(true);
    let b = useCollectionStore.getState().binders[0];
    expect(b.pinnedCopyIds).toEqual(['c1']);
    expect(b.pinnedKeys).toEqual(['sf1:nonfoil']);

    // Second pin of the same copy is a no-op.
    expect(useCollectionStore.getState().pinCardToBinder('b1', 'c1')).toBe(false);
    b = useCollectionStore.getState().binders[0];
    expect(b.pinnedCopyIds).toEqual(['c1']);
  });

  // Guard for the rules → manual flip. Pinning a card that broke a rules
  // binder's rules used to switch the binder to manual, which paused its rules
  // and sent every rule-matched card out: one commander moved into "Mana
  // rocks" and the eight mana rocks left. A pin must add the card and nothing else.
  it('pinCardToBinder keeps a rules binder on its rules when the card breaks them', () => {
    const mythics = { rarities: { chips: [{ value: 'mythic', negate: false }], joiners: [] } };
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'm1', scryfallId: 'sfm1', name: 'Mana Crypt', rarity: 'mythic' }),
        enriched({ copyId: 'm2', scryfallId: 'sfm2', name: 'Chrome Mox', rarity: 'mythic' }),
        enriched({ copyId: 'c1', scryfallId: 'sf1', rarity: 'uncommon' }),
      ],
      binders: [makeBinder({ mode: 'rules', filterGroups: [{ filter: mythics }] })],
    });
    expect(useCollectionStore.getState().pinCardToBinder('b1', 'c1')).toBe(true);
    expect(useCollectionStore.getState().pinCardToBinder('nope', 'c1')).toBe(false);

    const { cards, binders } = useCollectionStore.getState();
    expect(binders[0].mode).toBe('rules');
    expect(binders[0].pinnedCopyIds).toEqual(['c1']);
    const [binder] = materializeBinders(cards, binders, { search: '' }).binders;
    const held = binder.sections.flatMap((s) => s.cards.map((c) => c.copyId)).sort();
    expect(held).toEqual(['c1', 'm1', 'm2']);
  });

  it('removeCardFromBinder excludes a rule-matched card, idempotently', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder()],
    });
    useCollectionStore.getState().removeCardFromBinder('b1', 'c1', true);
    let b = useCollectionStore.getState().binders[0];
    expect(b.excludedCopyIds).toEqual(['c1']);
    const keysAfterFirst = b.excludedKeys;
    useCollectionStore.getState().removeCardFromBinder('b1', 'c1', true);
    b = useCollectionStore.getState().binders[0];
    expect(b.excludedCopyIds).toEqual(['c1']);
    expect(b.excludedKeys).toEqual(keysAfterFirst);
  });

  it('removeCardFromBinder drops a non-rule card from pins and manual order', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder({ pinnedCopyIds: ['c1'], pinnedKeys: ['sf1:nonfoil'] })],
    });
    useCollectionStore.getState().setBinderManualOrder('b1', ['c1']);
    useCollectionStore.getState().removeCardFromBinder('b1', 'c1', false);
    const b = useCollectionStore.getState().binders[0];
    expect(b.pinnedCopyIds).toEqual([]);
    expect(b.manualOrder).toEqual([]);
  });

  it('restoreExcludedCard removes a card from the exclusion list', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder({ excludedCopyIds: ['c1'], excludedKeys: ['sf1:nonfoil'] })],
    });
    useCollectionStore.getState().restoreExcludedCard('b1', 'c1');
    expect(useCollectionStore.getState().binders[0].excludedCopyIds).toEqual([]);
  });

  it('setBinderMode and setBinderManualOrder (set + clear)', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder()],
    });
    useCollectionStore.getState().setBinderMode('b1', 'manual');
    expect(useCollectionStore.getState().binders[0].mode).toBe('manual');

    useCollectionStore.getState().setBinderManualOrder('b1', ['c1']);
    expect(useCollectionStore.getState().binders[0].manualOrder).toEqual(['c1']);
    expect(useCollectionStore.getState().binders[0].manualKeys).toEqual(['sf1:nonfoil']);

    useCollectionStore.getState().setBinderManualOrder('b1', undefined);
    expect(useCollectionStore.getState().binders[0].manualOrder).toBeUndefined();
    expect(useCollectionStore.getState().binders[0].manualKeys).toBeUndefined();
  });

  it('seedManualOrder snapshots the current order with durable keys', () => {
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'c1', scryfallId: 'sf1' }),
        enriched({ copyId: 'c2', scryfallId: 'sf2' }),
      ],
      binders: [makeBinder()],
    });
    useCollectionStore.getState().seedManualOrder('b1', ['c2', 'c1']);
    const b = useCollectionStore.getState().binders[0];
    expect(b.manualOrder).toEqual(['c2', 'c1']);
    expect(b.manualKeys).toEqual(['sf2:nonfoil', 'sf1:nonfoil']);
  });

  it('binder customization actions no-op on an unknown binder id', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder()],
    });
    const before = useCollectionStore.getState().binders[0];
    useCollectionStore.getState().removeCardFromBinder('nope', 'c1', true);
    useCollectionStore.getState().restoreExcludedCard('nope', 'c1');
    useCollectionStore.getState().setBinderMode('nope', 'manual');
    useCollectionStore.getState().setBinderManualOrder('nope', ['c1']);
    useCollectionStore.getState().seedManualOrder('nope', ['c1']);
    expect(useCollectionStore.getState().binders[0]).toEqual(before);
  });

  it('acknowledgeBinderCard applies a surgical add/remove to the review baseline', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [
        makeBinder({
          lastReviewedSnapshot: { at: 1, keys: ['sf1:nonfoil'], cardSnapshots: {} },
        }),
      ],
    });
    useCollectionStore.getState().acknowledgeBinderCard('b1', 'sf1:nonfoil', 'removed');
    expect(useCollectionStore.getState().binders[0].lastReviewedSnapshot?.keys).toEqual([]);

    const card = enriched({ copyId: 'c2', scryfallId: 'sf2', purchasePrice: 4.5 });
    useCollectionStore.getState().acknowledgeBinderCard('b1', 'sf2:nonfoil', 'added', card);
    const b = useCollectionStore.getState().binders[0];
    expect(b.lastReviewedSnapshot?.keys).toEqual(['sf2:nonfoil']);
    expect(b.lastReviewedSnapshot?.cardSnapshots['sf2:nonfoil']).toEqual({ price: 4.5 });
  });

  it('acknowledgeBinderCard no-ops on a binder with no baseline yet', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [makeBinder()],
    });
    const before = useCollectionStore.getState().binders[0];
    useCollectionStore.getState().acknowledgeBinderCard('b1', 'sf1:nonfoil', 'removed');
    expect(useCollectionStore.getState().binders[0]).toEqual(before);
  });

  it('acknowledgeBinderCard with a counterpart stamps both baselines in one mutation (one move = one confirmation)', () => {
    const card = enriched({ copyId: 'c1', scryfallId: 'sf1', purchasePrice: 2 });
    useCollectionStore.setState({
      cards: [card],
      binders: [
        makeBinder({
          id: 'src',
          lastReviewedSnapshot: {
            at: 1,
            keys: ['sf1:nonfoil'],
            cardSnapshots: { 'sf1:nonfoil': { price: 6 } },
          },
        }),
        makeBinder({
          id: 'dst',
          position: 1,
          lastReviewedSnapshot: { at: 1, keys: [], cardSnapshots: {} },
        }),
      ],
    });
    // "Moved it" clicked in the source binder: removed there, added in dst.
    useCollectionStore
      .getState()
      .acknowledgeBinderCard('src', 'sf1:nonfoil', 'removed', card, 'dst');
    const [src, dst] = useCollectionStore.getState().binders;
    expect(src.lastReviewedSnapshot?.keys).toEqual([]);
    expect(src.lastReviewedSnapshot?.cardSnapshots['sf1:nonfoil']).toBeUndefined();
    expect(dst.lastReviewedSnapshot?.keys).toEqual(['sf1:nonfoil']);
    expect(dst.lastReviewedSnapshot?.cardSnapshots['sf1:nonfoil']).toEqual({ price: 2 });
  });

  it('acknowledgeBinderCard skips a counterpart with no baseline, primary side still applies', () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'c1', scryfallId: 'sf1' })],
      binders: [
        makeBinder({ id: 'dst', lastReviewedSnapshot: { at: 1, keys: [], cardSnapshots: {} } }),
        makeBinder({ id: 'src', position: 1 }), // never reviewed — no snapshot to clear
      ],
    });
    // "Added it" clicked in the destination: added there, removed in src (skipped).
    useCollectionStore
      .getState()
      .acknowledgeBinderCard('dst', 'sf1:nonfoil', 'added', undefined, 'src');
    const [dst, src] = useCollectionStore.getState().binders;
    expect(dst.lastReviewedSnapshot?.keys).toEqual(['sf1:nonfoil']);
    expect(src.lastReviewedSnapshot).toBeUndefined();
  });
});

describe('binder CRUD', () => {
  it('createBinder appends and activates the new binder', () => {
    const created = useCollectionStore.getState().createBinder(binderInput({ name: 'Lands' }));
    expect(created.name).toBe('Lands');
    expect(created.position).toBe(0);
    expect(useCollectionStore.getState().binders).toHaveLength(1);
    expect(useCollectionStore.getState().activeTab).toBe(created.id);
  });

  it('createBinders (E496) lands every input in ONE operation, sequentially positioned after what already exists', () => {
    useCollectionStore.setState({ binders: [makeBinder({ id: 'existing', position: 0 })] });
    const created = useCollectionStore
      .getState()
      .createBinders([
        binderInput({ name: 'White' }),
        binderInput({ name: 'Blue' }),
        binderInput({ name: 'Everything else' }),
      ]);
    expect(created.map((b) => b.name)).toEqual(['White', 'Blue', 'Everything else']);
    expect(created.map((b) => b.position)).toEqual([1, 2, 3]);
    const ids = new Set(created.map((b) => b.id));
    expect(ids.size).toBe(3); // every id distinct
    const all = useCollectionStore.getState().binders;
    expect(all).toHaveLength(4);
    expect(all[0].id).toBe('existing'); // untouched, still first
    expect(useCollectionStore.getState().activeTab).toBe(created[0].id);
  });

  it('createBinders with an empty list is a no-op', () => {
    useCollectionStore.setState({ binders: [makeBinder({ id: 'existing', position: 0 })] });
    expect(useCollectionStore.getState().createBinders([])).toEqual([]);
    expect(useCollectionStore.getState().binders).toHaveLength(1);
  });

  it('updateBinder merges fields but keeps the id', () => {
    useCollectionStore.setState({ binders: [makeBinder({ id: 'b1', name: 'Old' })] });
    useCollectionStore.getState().updateBinder('b1', { name: 'New' } as Partial<BinderInput>);
    const b = useCollectionStore.getState().binders[0];
    expect(b.id).toBe('b1');
    expect(b.name).toBe('New');
  });

  it("updateBinder clears the review baseline when a rules-mode binder's filterGroups change (E88)", () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({
          id: 'b1',
          mode: 'rules',
          filterGroups: [{ filter: { rarities: { chips: [], joiners: [] } } }],
          lastReviewedSnapshot: { at: 1, keys: ['sf1:nonfoil'], cardSnapshots: {} },
        }),
      ],
    });
    useCollectionStore.getState().updateBinder('b1', {
      filterGroups: [
        { filter: { rarities: { chips: [{ value: 'mythic', negate: false }], joiners: [] } } },
      ],
    });
    expect(useCollectionStore.getState().binders[0].lastReviewedSnapshot).toBeUndefined();
  });

  it('updateBinder keeps the review baseline when filterGroups are unchanged or absent from the input', () => {
    const groups = [
      { filter: { rarities: { chips: [], joiners: [] } } },
    ] as BinderInput['filterGroups'];
    useCollectionStore.setState({
      binders: [
        makeBinder({
          id: 'b1',
          mode: 'rules',
          filterGroups: groups,
          lastReviewedSnapshot: { at: 1, keys: ['sf1:nonfoil'], cardSnapshots: {} },
        }),
      ],
    });
    // Same content, new array reference — a deep-equal edit shouldn't re-baseline.
    useCollectionStore
      .getState()
      .updateBinder('b1', { filterGroups: JSON.parse(JSON.stringify(groups)) });
    expect(useCollectionStore.getState().binders[0].lastReviewedSnapshot).toBeDefined();

    // No filterGroups in the input at all (e.g. a sort-only edit) — untouched.
    useCollectionStore.getState().updateBinder('b1', { name: 'Renamed' } as Partial<BinderInput>);
    expect(useCollectionStore.getState().binders[0].lastReviewedSnapshot).toBeDefined();
  });

  it('updateBinder does not re-baseline a manual-mode binder on filterGroups changes', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({
          id: 'b1',
          mode: 'manual',
          filterGroups: [{ filter: {} }],
          lastReviewedSnapshot: { at: 1, keys: ['sf1:nonfoil'], cardSnapshots: {} },
        }),
      ],
    });
    useCollectionStore.getState().updateBinder('b1', {
      filterGroups: [
        { filter: { rarities: { chips: [{ value: 'mythic', negate: false }], joiners: [] } } },
      ],
    });
    expect(useCollectionStore.getState().binders[0].lastReviewedSnapshot).toBeDefined();
  });

  it('deleteBinder renumbers positions and re-points the active tab', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({ id: 'b1', position: 0 }),
        makeBinder({ id: 'b2', position: 1 }),
        makeBinder({ id: 'b3', position: 2 }),
      ],
      activeTab: 'b2',
    });
    useCollectionStore.getState().deleteBinder('b2');
    const s = useCollectionStore.getState();
    expect(s.binders.map((b) => b.id)).toEqual(['b1', 'b3']);
    expect(s.binders.map((b) => b.position)).toEqual([0, 1]);
    expect(s.activeTab).toBe('b1');
  });

  it('deleteBinder of the last binder falls back to uncategorized', () => {
    useCollectionStore.setState({ binders: [makeBinder({ id: 'b1' })], activeTab: 'b1' });
    useCollectionStore.getState().deleteBinder('b1');
    expect(useCollectionStore.getState().activeTab).toBe('uncategorized');
  });

  it('deleteAllBinders clears everything', () => {
    useCollectionStore.setState({
      binders: [makeBinder({ id: 'b1' }), makeBinder({ id: 'b2' })],
      activeTab: 'b2',
    });
    useCollectionStore.getState().deleteAllBinders();
    expect(useCollectionStore.getState().binders).toEqual([]);
    expect(useCollectionStore.getState().activeTab).toBe('uncategorized');
  });

  it('deleteAllLists clears every list', () => {
    useCollectionStore.getState().createList('Wishlist');
    useCollectionStore.getState().createList('Trade pile');
    expect(useCollectionStore.getState().lists).toHaveLength(2);
    useCollectionStore.getState().deleteAllLists();
    expect(useCollectionStore.getState().lists).toEqual([]);
  });

  it('deleteBinders (bulk) removes the set, renumbers, and re-points active tab', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({ id: 'b1', position: 0 }),
        makeBinder({ id: 'b2', position: 1 }),
        makeBinder({ id: 'b3', position: 2 }),
      ],
      activeTab: 'b2',
    });
    useCollectionStore.getState().deleteBinders(['b1', 'b2']);
    const s = useCollectionStore.getState();
    expect(s.binders.map((b) => b.id)).toEqual(['b3']);
    expect(s.binders.map((b) => b.position)).toEqual([0]);
    expect(s.activeTab).toBe('b3');
  });

  it('deleteLists (bulk) removes the set and reorders the rest', () => {
    const a = useCollectionStore.getState().createList('A');
    useCollectionStore.getState().createList('B');
    const c = useCollectionStore.getState().createList('C');
    useCollectionStore.getState().deleteLists([a, c]);
    const lists = useCollectionStore.getState().lists;
    expect(lists.map((l) => l.name)).toEqual(['B']);
    expect(lists.map((l) => l.order)).toEqual([0]);
  });

  it('moveBinder swaps neighbors and no-ops at the boundary / unknown id', () => {
    useCollectionStore.setState({
      binders: [makeBinder({ id: 'b1', position: 0 }), makeBinder({ id: 'b2', position: 1 })],
    });
    useCollectionStore.getState().moveBinder('b2', 'up');
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b2', 'b1']);

    // b2 is now first — moving it up again is a boundary no-op.
    useCollectionStore.getState().moveBinder('b2', 'up');
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b2', 'b1']);

    // Unknown id is a no-op.
    useCollectionStore.getState().moveBinder('ghost', 'down');
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b2', 'b1']);
  });

  it('moveBinderAbove re-seats a binder ahead of its target and renumbers', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({ id: 'a', position: 0 }),
        makeBinder({ id: 'b', position: 1 }),
        makeBinder({ id: 'c', position: 2 }),
      ],
    });
    useCollectionStore.getState().moveBinderAbove('c', 'b');
    const order = () =>
      [...useCollectionStore.getState().binders]
        .sort((x, y) => x.position - y.position)
        .map((b) => `${b.id}${b.position}`);
    expect(order()).toEqual(['a0', 'c1', 'b2']);

    // Moving down works the same way: above its new neighbor.
    useCollectionStore.getState().moveBinderAbove('a', 'b');
    expect(order()).toEqual(['c0', 'a1', 'b2']);

    // Unknown ids and self-targets change nothing.
    useCollectionStore.getState().moveBinderAbove('ghost', 'b');
    useCollectionStore.getState().moveBinderAbove('a', 'ghost');
    useCollectionStore.getState().moveBinderAbove('a', 'a');
    expect(order()).toEqual(['c0', 'a1', 'b2']);
  });
});

describe('binder / list delete — Undo restores exact state', () => {
  const undoToast = () => useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');

  beforeEach(() => {
    useToastsStore.setState({ toasts: [] });
  });

  it('deleteBinder: toast carries Undo, which restores the exact binder — id, position, and cascaded pins', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({ id: 'b1', position: 0 }),
        makeBinder({
          id: 'b2',
          position: 1,
          name: 'Pinned two',
          pinnedCopyIds: ['c1'],
          pinnedKeys: ['k1'],
        }),
        makeBinder({ id: 'b3', position: 2 }),
      ],
    });
    useCollectionStore.getState().deleteBinder('b2');
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b1', 'b3']);

    const t = undoToast();
    expect(t?.actionLabel).toBe('Undo');
    // Carries the consequence a confirm dialog used to state (T157 dropped
    // the confirm for a single delete, so the toast says where the cards go).
    expect(t?.message).toBe('Deleted Pinned two and moved its cards to other binders');

    t!.onAction!();
    const restored = useCollectionStore.getState().binders;
    expect(restored.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    const b2 = restored.find((b) => b.id === 'b2')!;
    expect(b2.position).toBe(1);
    expect(b2.pinnedCopyIds).toEqual(['c1']);
    expect(b2.pinnedKeys).toEqual(['k1']);
  });

  it('deleteBinders (bulk): Undo restores every removed binder at its original position', () => {
    useCollectionStore.setState({
      binders: [
        makeBinder({ id: 'b1', position: 0 }),
        makeBinder({ id: 'b2', position: 1 }),
        makeBinder({ id: 'b3', position: 2 }),
      ],
    });
    useCollectionStore.getState().deleteBinders(['b1', 'b2']);
    const t = undoToast();
    expect(t?.message).toBe('Deleted 2 binders');
    t!.onAction!();
    const restored = useCollectionStore.getState().binders;
    expect(restored.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(restored.map((b) => b.position)).toEqual([0, 1, 2]);
  });

  it('deleteAllBinders: Undo restores every binder', () => {
    useCollectionStore.setState({
      binders: [makeBinder({ id: 'b1', position: 0 }), makeBinder({ id: 'b2', position: 1 })],
    });
    useCollectionStore.getState().deleteAllBinders();
    expect(useCollectionStore.getState().binders).toEqual([]);
    undoToast()!.onAction!();
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('deleteList: toast carries Undo, which restores the exact list — id, order, and its entries', () => {
    const id = useCollectionStore.getState().createList('Wants');
    useCollectionStore.getState().createList('Trade pile');
    const entry: ListEntry = {
      id: 'e1',
      name: 'Sol Ring',
      scryfallId: 'sf1',
      setCode: 'CMR',
      collectorNumber: '1',
      finish: 'nonfoil',
      quantity: 2,
    };
    useCollectionStore.setState({
      lists: useCollectionStore
        .getState()
        .lists.map((l) => (l.id === id ? { ...l, entries: [entry] } : l)),
    });

    useCollectionStore.getState().deleteList(id);
    expect(useCollectionStore.getState().lists.map((l) => l.id)).not.toContain(id);

    const t = undoToast();
    expect(t?.actionLabel).toBe('Undo');
    expect(t?.message).toBe('Deleted Wants');
    t!.onAction!();

    const restored = useCollectionStore.getState().lists;
    const wants = restored.find((l) => l.id === id)!;
    expect(wants).toBeDefined();
    expect(wants.order).toBe(0);
    expect(wants.entries).toEqual([entry]);
  });

  it('deleteLists (bulk): Undo restores every removed list at its original order', () => {
    const a = useCollectionStore.getState().createList('A');
    const b = useCollectionStore.getState().createList('B');
    useCollectionStore.getState().createList('C');
    useCollectionStore.getState().deleteLists([a, b]);
    const t = undoToast();
    expect(t?.message).toBe('Deleted 2 lists');
    t!.onAction!();
    const restored = useCollectionStore.getState().lists;
    expect(restored.map((l) => l.name)).toEqual(['A', 'B', 'C']);
  });

  it('deleteAllLists: Undo restores every list', () => {
    useCollectionStore.getState().createList('A');
    useCollectionStore.getState().createList('B');
    useCollectionStore.getState().deleteAllLists();
    expect(useCollectionStore.getState().lists).toEqual([]);
    undoToast()!.onAction!();
    expect(useCollectionStore.getState().lists.map((l) => l.name)).toEqual(['A', 'B']);
  });
});

describe('loadSampleBinders', () => {
  it('creates only the sample binders when no import response is given', async () => {
    const ids = await useCollectionStore.getState().loadSampleBinders(null);
    const s = useCollectionStore.getState();
    expect(ids.length).toBeGreaterThan(0);
    expect(s.binders).toHaveLength(ids.length);
    expect(s.cards).toEqual([]);
    expect(s.activeTab).toBe(ids[0]);
  });

  it('imports the bundled pack in replace mode when the collection is empty', async () => {
    await useCollectionStore
      .getState()
      .loadSampleBinders(uploadResponse([enriched({ copyId: 's1', scryfallId: 'sf1' })]));
    const s = useCollectionStore.getState();
    expect(s.cards.map((c) => c.copyId)).toEqual(['s1']);
    expect(s.importHistory.some((h) => h.isSample)).toBe(true);
  });

  it('imports the bundled pack in merge mode when cards already exist', async () => {
    useCollectionStore.setState({
      cards: [enriched({ copyId: 'existing', scryfallId: 'sfE', importId: 'old' })],
      importHistory: [{ id: 'old', name: 'x', count: 1, format: '', addedAt: 1 }],
    });
    await useCollectionStore
      .getState()
      .loadSampleBinders(uploadResponse([enriched({ copyId: 's1', scryfallId: 'sf1' })]));
    const ids = useCollectionStore.getState().cards.map((c) => c.copyId);
    expect(ids).toContain('existing');
    expect(ids).toContain('s1');
  });
});

describe('UI / config setters', () => {
  it('sets simple UI flags and values', () => {
    const g = useCollectionStore.getState();
    g.setActiveTab('tab-x');
    g.setEditingBinder('b9');
    g.setSearch('bolt');
    g.setLoading(true);
    g.setError('boom');
    const s = useCollectionStore.getState();
    expect(s.activeTab).toBe('tab-x');
    expect(s.editingBinder).toBe('b9');
    expect(s.search).toBe('bolt');
    expect(s.isLoading).toBe(true);
    expect(s.error).toBe('boom');
  });
});

describe('destructive-op undo', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const undoToast = () => useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');

  beforeEach(() => {
    useToastsStore.setState({ toasts: [] });
  });

  describe('clearCards', () => {
    it('offers an Undo toast that restores cards, history and metadata', async () => {
      useCollectionStore.setState({
        cards: [
          enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' }),
          enriched({ copyId: 'b', scryfallId: 'sfB', importId: 'imp1' }),
        ],
        importHistory: [{ id: 'imp1', name: 'box.csv', count: 2, format: 'manabox', addedAt: 7 }],
        fileName: 'box.csv',
        scryfallHits: 2,
        detectedFormat: 'manabox',
        uploadedAt: 7,
      });

      await useCollectionStore.getState().clearCards();

      // Cleared in memory…
      expect(useCollectionStore.getState().cards).toEqual([]);
      expect(useCollectionStore.getState().importHistory).toEqual([]);
      // …and an Undo affordance was surfaced.
      const t = undoToast();
      expect(t?.message).toBe('Collection cleared.');

      t!.onAction!();
      await flush();

      const s = useCollectionStore.getState();
      expect(s.cards.map((c) => c.copyId).sort()).toEqual(['a', 'b']);
      expect(s.importHistory).toEqual([
        { id: 'imp1', name: 'box.csv', count: 2, format: 'manabox', addedAt: 7 },
      ]);
      expect(s.fileName).toBe('box.csv');
      expect(s.scryfallHits).toBe(2);
      expect(s.detectedFormat).toBe('manabox');
      expect(s.uploadedAt).toBe(7);
      // Restore persisted the rehydrated collection.
      expect(saveCollection).toHaveBeenCalled();
    });

    it('resets the value log so no surface keeps showing the deleted total', async () => {
      await recordValueSnapshot(420);
      try {
        useCollectionStore.setState({ cards: [enriched({ copyId: 'a', scryfallId: 'sfA' })] });
        await useCollectionStore.getState().clearCards();
        await vi.waitFor(async () => {
          expect(await getValueHistory()).toEqual([]);
        });
      } finally {
        await clearValueHistory();
      }
    });

    it('re-values the log when another device changes the collection (server-applied)', async () => {
      await recordValueSnapshot(420);
      try {
        setApplyingServer(true);
        try {
          useCollectionStore.setState({
            cards: [enriched({ copyId: 'b', scryfallId: 'sfB', purchasePrice: 500 })],
          });
        } finally {
          setApplyingServer(false);
        }
        await vi.waitFor(async () => {
          expect((await getValueHistory()).map((p) => p.value)).toEqual([500]);
        });
      } finally {
        await clearValueHistory();
      }
    });

    it('never reads a server-applied empty (logout blanking the stores) as a delete', async () => {
      await recordValueSnapshot(420);
      try {
        useCollectionStore.setState({
          cards: [enriched({ copyId: 'a', scryfallId: 'sfA', purchasePrice: 420 })],
        });
        await flush();
        setApplyingServer(true);
        try {
          useCollectionStore.setState({ cards: [] });
        } finally {
          setApplyingServer(false);
        }
        await flush();
        expect((await getValueHistory()).map((p) => p.value)).toEqual([420]);
      } finally {
        await clearValueHistory();
      }
    });

    it('re-values the log when cards come back, without waiting for a price refresh', async () => {
      await recordValueSnapshot(420);
      try {
        useCollectionStore.setState({ cards: [enriched({ copyId: 'a', scryfallId: 'sfA' })] });
        await useCollectionStore.getState().clearCards();
        await flush();

        // Re-import: prices come straight off the warm device cache, so no
        // refresh fires — the subscriber is the only thing that unsticks the $0.
        useCollectionStore.setState({
          cards: [
            enriched({ copyId: 'b', scryfallId: 'sfB', purchasePrice: 12 }),
            enriched({ copyId: 'c', scryfallId: 'sfC', purchasePrice: 8 }),
          ],
        });
        // The subscriber's write is fire-and-forget, so poll rather than
        // assume one macrotask is enough (it isn't on a loaded CI box).
        await vi.waitFor(async () => {
          const points = await getValueHistory();
          expect(points[points.length - 1].value).toBe(20);
        });
      } finally {
        await clearValueHistory();
      }
    });

    it('does not offer Undo when the collection was already empty', async () => {
      useCollectionStore.setState({ ...RESET });
      await useCollectionStore.getState().clearCards();
      expect(undoToast()).toBeUndefined();
    });

    it('re-derives deck allocations from the restored cards on undo', async () => {
      const restored = [enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' })];
      useCollectionStore.setState({
        cards: restored,
        importHistory: [{ id: 'imp1', name: 'm', count: 1, format: '', addedAt: 1 }],
      });
      await useCollectionStore.getState().clearCards();

      const remapAllocations = vi.fn();
      useDecksStore.setState({
        decks: [{ id: 'd1' } as never],
        hydrated: true,
        remapAllocations,
      } as never);

      undoToast()!.onAction!();
      await flush();

      // The cross-entity self-heal: the decks store is asked to re-derive its
      // allocations against the exact cards we restored.
      expect(remapAllocations).toHaveBeenCalledTimes(1);
      expect(remapAllocations.mock.calls[0][0].map((c: { copyId: string }) => c.copyId)).toEqual([
        'a',
      ]);
    });

    it('undoRemoval (the Undo path itself) sets an honest error when the save fails', async () => {
      const restored = [enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' })];
      useCollectionStore.setState({
        cards: restored,
        importHistory: [{ id: 'imp1', name: 'm', count: 1, format: '', addedAt: 1 }],
      });
      const snap = captureCollectionSnapshot(useCollectionStore.getState());
      useCollectionStore.setState({ cards: [], importHistory: [] });
      const removal = holdRemoval(snap, captureCollectionSnapshot(useCollectionStore.getState()));
      vi.mocked(saveCollection).mockRejectedValueOnce(new Error('quota exceeded'));

      await useCollectionStore.getState().undoRemoval(removal);

      // The restore itself still applied in memory…
      expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['a']);
      // …but the user is told it didn't durably persist.
      expect(useCollectionStore.getState().error).toMatch(/couldn't be saved locally/);
    });
  });

  describe('deleteImports', () => {
    it('offers an Undo toast counting removed cards and restores them', async () => {
      useCollectionStore.setState({
        cards: [
          enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' }),
          enriched({ copyId: 'b', scryfallId: 'sfB', importId: 'imp1' }),
          enriched({ copyId: 'keep', scryfallId: 'sfK', importId: 'imp2' }),
        ],
        importHistory: [
          { id: 'imp1', name: 'one', count: 2, format: '', addedAt: 1 },
          { id: 'imp2', name: 'two', count: 1, format: '', addedAt: 2 },
        ],
      });

      await useCollectionStore.getState().deleteImports(['imp1']);

      expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['keep']);
      const t = undoToast();
      expect(t?.message).toBe('Removed 2 cards');

      t!.onAction!();
      await flush();

      expect(
        useCollectionStore
          .getState()
          .cards.map((c) => c.copyId)
          .sort()
      ).toEqual(['a', 'b', 'keep']);
      expect(useCollectionStore.getState().importHistory.map((h) => h.id)).toEqual([
        'imp1',
        'imp2',
      ]);
    });

    it('singularizes the message for a one-card import', async () => {
      useCollectionStore.setState({
        cards: [enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' })],
        importHistory: [{ id: 'imp1', name: 'one', count: 1, format: '', addedAt: 1 }],
      });
      await useCollectionStore.getState().deleteImports(['imp1']);
      expect(undoToast()?.message).toBe('Removed 1 card');
    });

    it('offers no Undo when nothing matched the ids', async () => {
      useCollectionStore.setState({
        cards: [enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' })],
        importHistory: [{ id: 'imp1', name: 'one', count: 1, format: '', addedAt: 1 }],
      });
      await useCollectionStore.getState().deleteImports(['nope']);
      expect(undoToast()).toBeUndefined();
    });
  });

  describe('importCards replace mode', () => {
    it('offers Undo when replacing a non-empty collection and restores the prior cards', async () => {
      const prior = enriched({ copyId: 'old', scryfallId: 'sfOld', importId: 'impOld' });
      useCollectionStore.setState({
        cards: [prior],
        importHistory: [{ id: 'impOld', name: 'old.csv', count: 1, format: '', addedAt: 1 }],
        fileName: 'old.csv',
      });

      const incoming = enriched({ copyId: 'new', scryfallId: 'sfNew' });
      await useCollectionStore
        .getState()
        .importCards(uploadResponse([incoming]), 'new.csv', 'replace');

      expect(useCollectionStore.getState().cards.map((c) => c.copyId)).toEqual(['new']);
      const t = undoToast();
      expect(t?.message).toBe('Collection replaced on import.');

      t!.onAction!();
      await flush();

      const s = useCollectionStore.getState();
      expect(s.cards.map((c) => c.copyId)).toEqual(['old']);
      expect(s.fileName).toBe('old.csv');
      expect(s.importHistory.map((h) => h.id)).toEqual(['impOld']);
    });

    it('offers no Undo for the first import into an empty collection', async () => {
      useCollectionStore.setState({ ...RESET });
      await useCollectionStore
        .getState()
        .importCards(
          uploadResponse([enriched({ copyId: 'x', scryfallId: 'sfX' })]),
          'f.csv',
          'replace'
        );
      expect(undoToast()).toBeUndefined();
    });

    it('offers no Undo for a merge import (additive, not destructive)', async () => {
      useCollectionStore.setState({
        cards: [enriched({ copyId: 'old', scryfallId: 'sfOld', importId: 'impOld' })],
        importHistory: [{ id: 'impOld', name: 'old.csv', count: 1, format: '', addedAt: 1 }],
      });
      await useCollectionStore
        .getState()
        .importCards(
          uploadResponse([enriched({ copyId: 'add', scryfallId: 'sfAdd' })]),
          'add.csv',
          'merge'
        );
      expect(undoToast()).toBeUndefined();
      expect(
        useCollectionStore
          .getState()
          .cards.map((c) => c.copyId)
          .sort()
      ).toEqual(['add', 'old']);
    });
  });
});

describe('importCards into a new binder', () => {
  it('keeps the page settings and trade flag chosen on the import screen', async () => {
    useCollectionStore.setState({ binders: [], cards: [] });
    const card = enriched({ copyId: 'c1', scryfallId: 's1' });
    await useCollectionStore.getState().importCards(uploadResponse([card]), 'list.csv', 'binder', {
      binderName: 'Trade binder',
      binderColor: '#123456',
      binderLayout: { pocketSize: 12, doubleSided: true, fixedCapacity: 480, tradeable: true },
    });
    const [binder] = useCollectionStore.getState().binders;
    expect(binder).toMatchObject({
      name: 'Trade binder',
      color: '#123456',
      mode: 'manual',
      pocketSize: 12,
      doubleSided: true,
      fixedCapacity: 480,
      tradeable: true,
    });
  });

  it('falls back to the old defaults when no layout is given', async () => {
    useCollectionStore.setState({ binders: [], cards: [] });
    const card = enriched({ copyId: 'c2', scryfallId: 's2' });
    await useCollectionStore
      .getState()
      .importCards(uploadResponse([card]), 'list.csv', 'binder', { binderName: 'Plain' });
    const [binder] = useCollectionStore.getState().binders;
    expect(binder).toMatchObject({ pocketSize: null, doubleSided: false, fixedCapacity: null });
    expect(binder.tradeable).toBeUndefined();
  });
});

describe('deleteImports in a tab another tab took the device from (E1126)', () => {
  const twoCards = () => ({
    cards: [
      enriched({ copyId: 'a', scryfallId: 'sfA', importId: 'imp1' }),
      enriched({ copyId: 'b', scryfallId: 'sfB', importId: 'imp2' }),
    ],
    importHistory: [
      { id: 'imp1', name: 'one', count: 1, format: '', addedAt: 1 },
      { id: 'imp2', name: 'two', count: 1, format: '', addedAt: 2 },
    ],
    error: null,
  });

  it('says nothing when the save is refused: no "saved locally" error, no "Removed" toast', async () => {
    const { _resetDeviceSessionForTests, markForeignSession } =
      await import('@/lib/sync/device-session');
    _resetDeviceSessionForTests(() => {});
    useToastsStore.setState({ toasts: [] });
    useCollectionStore.setState(twoCards());
    vi.mocked(saveCollection).mockRejectedValueOnce(new Error('refused'));
    markForeignSession();
    await useCollectionStore.getState().deleteImports(['imp1']);
    expect(useCollectionStore.getState().error).toBeNull();
    expect(useToastsStore.getState().toasts).toEqual([]);
    _resetDeviceSessionForTests(() => {});
  });

  it('still reports a refused save in a tab that holds the device', async () => {
    useToastsStore.setState({ toasts: [] });
    useCollectionStore.setState(twoCards());
    vi.mocked(saveCollection).mockRejectedValueOnce(new Error('disk full'));
    await useCollectionStore.getState().deleteImports(['imp1']);
    expect(useCollectionStore.getState().error).toMatch(/couldn't be saved locally/);
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toEqual(['Removed 1 card']);
  });
});

describe('refreshPrices publishes once', () => {
  const ids = Array.from({ length: 2500 }, (_, i) => `bulk-${i}`);
  const answer = (batch: string[]) => ({
    ok: true,
    json: async () => ({
      prices: Object.fromEntries(batch.map((id) => [id, { usd: 3, pricedAt: 5000 }])),
    }),
  });
  const reply = (init: RequestInit) =>
    answer((JSON.parse(init.body as string) as { scryfallIds: string[] }).scryfallIds);
  const owned = (pricedAt?: number) =>
    ids.map((id) => enriched({ copyId: id, scryfallId: id, purchasePrice: 1, pricedAt }));

  /** How many times a refresh replaced `cards` and wrote the price cache. */
  async function run(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', fetchMock);
    let publishes = 0;
    const stop = useCollectionStore.subscribe((s, prev) => {
      if (s.cards !== prev.cards) publishes++;
    });
    const writes = vi.spyOn(localStorage, 'setItem');
    await useCollectionStore
      .getState()
      .refreshPrices()
      .catch(() => {});
    stop();
    const cacheWrites = writes.mock.calls.filter(([k]) => k === 'spellcontrol:card-prices').length;
    writes.mockRestore();
    return { publishes, cacheWrites };
  }

  beforeEach(() => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
  });
  afterEach(() => clearValueHistory());

  it('one publish and one cache write for a collection already priced', async () => {
    useCollectionStore.setState({ cards: owned(1) });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => reply(init));
    expect(await run(fetchMock)).toEqual({ publishes: 1, cacheWrites: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(useCollectionStore.getState().cards.every((c) => c.purchasePrice === 3)).toBe(true);
  });

  it('fills a never-priced collection chunk by chunk', async () => {
    useCollectionStore.setState({ cards: owned() });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => reply(init));
    expect(await run(fetchMock)).toEqual({ publishes: 3, cacheWrites: 3 });
  });

  it('keeps and publishes once what arrived before a failure', async () => {
    useCollectionStore.setState({ cards: owned(1) });
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      ++calls < 3 ? reply(init) : { ok: false, status: 400, json: async () => ({}) }
    );
    expect(await run(fetchMock)).toEqual({ publishes: 1, cacheWrites: 1 });
    expect(getPrice('bulk-1999')?.usd).toBe(3);
    expect(useCollectionStore.getState().cards[1999].purchasePrice).toBe(3);
    expect(useCollectionStore.getState().cards[2000].purchasePrice).toBe(1);
  });

  it('keeps fetched prices when the page is closed mid-run', async () => {
    useCollectionStore.setState({ cards: owned(1) });
    let calls = 0;
    let atClose: number | undefined;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (++calls === 2) {
        window.dispatchEvent(new Event('pagehide'));
        atClose = getPrice('bulk-0')?.usd;
      }
      return reply(init);
    });
    await run(fetchMock);
    expect(atClose).toBe(3);
  });

  it('a background refresh asks only for the printings that are stale', async () => {
    const now = Date.now();
    setPrices({ proxy: { usd: 1, pricedAt: now }, manual: { usd: 1, pricedAt: now } });
    useCollectionStore.setState({
      cards: [
        enriched({ copyId: 'a', scryfallId: 'fresh', pricedAt: now }),
        enriched({ copyId: 'b', scryfallId: 'proxy', proxy: true, purchasePrice: 0 }),
        enriched({ copyId: 'c', scryfallId: 'manual', priceOverride: 9, purchasePrice: 9 }),
        enriched({ copyId: 'd', scryfallId: 'old', pricedAt: 1 }),
        enriched({ copyId: 'e', scryfallId: 'zero', purchasePrice: 0 }),
      ],
    });
    localStorage.removeItem('spellcontrol:lastPriceAutoRefreshAttempt.2');
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => reply(init));
    vi.stubGlobal('fetch', fetchMock);

    await useCollectionStore.getState().autoRefreshStalePrices();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).scryfallIds).toEqual([
      'old',
      'zero',
    ]);
  });
});

describe('a euro viewer and USD figures (E1209)', () => {
  const SC = 'sf-eur';
  beforeEach(() => {
    resetPriceCache();
    localStorage.removeItem('spellcontrol:card-prices');
    useCurrencyStore.getState().setCurrency('EUR');
  });
  afterEach(() => useCurrencyStore.getState().setCurrency('USD'));

  const row = (over: Partial<EnrichedCard> = {}) =>
    enriched({ copyId: 'c1', scryfallId: SC, purchasePrice: 9, pricedAt: 100, ...over });
  /** An edit while the printings lookup is down, as the three editors do it. */
  async function editWithStub(card: EnrichedCard, details: Record<string, unknown>) {
    useCollectionStore.setState({ cards: [card] });
    const next = buildEditedCards(
      card,
      { card: printingStubFromEnriched(card), finish: 'nonfoil', quantity: 1, details },
      [card]
    );
    await useCollectionStore.getState().replaceAllCards(next);
    return useCollectionStore.getState().cards[0];
  }

  it('a note edit keeps the euro figure out of usd', async () => {
    setPrices({ [SC]: { usd: 10, eur: 9, pricedAt: 100 } });
    const after = await editWithStub(row(), { notes: 'signed' });
    expect(getPrice(SC)).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
    expect(after.purchasePrice).toBe(9);
  });

  it('clearing a price override does not cache the old override', async () => {
    setPrices({ [SC]: { usd: 10, eur: 9, pricedAt: 100 } });
    const card = row({ purchasePrice: 500, priceOverride: 500, priceOverrideCurrency: 'EUR' });
    const after = await editWithStub(card, { priceOverride: undefined });
    expect(getPrice(SC)).toEqual({ usd: 10, eur: 9, pricedAt: 100 });
    expect(after.purchasePrice).toBe(9);
  });

  it('a newly added foil is unpriced, not the non-foil euro price', async () => {
    setPrices({ q9: { usd: 1, eur: 0.9, pricedAt: Date.now() - 1000 } });
    useCollectionStore.setState({ cards: [] });
    await useCollectionStore.getState().addCard(
      {
        id: 'q9',
        name: 'Foil',
        set: 'tst',
        set_name: 'Test Set',
        collector_number: '1',
        rarity: 'common',
        finishes: ['nonfoil', 'foil'],
        prices: { usd: '1', usd_foil: '5' },
      } as never,
      'foil'
    );
    const [foil] = useCollectionStore.getState().cards;
    expect(foil.purchasePrice).toBe(0);
    expect(foil.pricedAt).toBeUndefined();
  });

  it('refetches a wiped euro price despite an attempt made just before the fix', async () => {
    setPrices({ [SC]: { usd: 9, pricedAt: Date.now() } });
    localStorage.setItem('spellcontrol:lastPriceAutoRefreshAttempt', String(Date.now()));
    localStorage.removeItem('spellcontrol:lastPriceAutoRefreshAttempt.2');
    useCollectionStore.setState({ cards: [row({ purchasePrice: 0, pricedAt: undefined })] });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: {} }) });
    vi.stubGlobal('fetch', fetchMock);
    await useCollectionStore.getState().autoRefreshStalePrices();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
