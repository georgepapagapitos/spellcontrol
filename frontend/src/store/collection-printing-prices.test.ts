// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from '@/lib/sync';
import { clearCollection } from '@/lib/sync/local-cards';
import { useCollectionStore } from './collection';
import { useDecksStore } from './decks';
import { _resetForTests, getPrice, setPrices } from '@/lib/collection/card-prices';
import { useCurrencyStore } from '@/lib/collection/currency';
import { buildEditedCards, printingStubFromEnriched } from '@/lib/collection/edit-card';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard, Finish } from '@/types/index';

const printing = (id: string, prices: Record<string, string | null>) =>
  ({
    id,
    oracle_id: 'o1',
    name: 'Sheoldred',
    set: 'dmu',
    set_name: 'Dominaria United',
    collector_number: '107',
    rarity: 'mythic',
    finishes: ['nonfoil', 'foil'],
    prices,
  }) as unknown as ScryfallCard;

const copy = (copyId: string, finish: Finish): EnrichedCard => ({
  copyId,
  name: 'Sheoldred',
  setCode: 'DMU',
  setName: 'Dominaria United',
  collectorNumber: '107',
  rarity: 'mythic',
  scryfallId: 'p1',
  purchasePrice: 0,
  sourceCategory: '',
  sourceFormat: 'manual',
  foil: finish !== 'nonfoil',
  finish,
  oracleId: 'o1',
});

const store = () => useCollectionStore.getState();
const priceOf = (copyId: string) => store().cards.find((c) => c.copyId === copyId)?.purchasePrice;
const requested: string[][] = [];

beforeEach(async () => {
  await clearCollection();
  localStorage.clear();
  _resetForTests();
  requested.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/refresh-prices')) {
        const ids = JSON.parse(String(init?.body)).scryfallIds as string[];
        requested.push(ids);
        const prices = Object.fromEntries(
          ids.map((id) => [id, { usd: 5, eur: 4, pricedAt: Date.now() }])
        );
        return new Response(JSON.stringify({ prices }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    })
  );
  useDecksStore.setState({ decks: [], hydrated: true });
  useCollectionStore.setState({ cards: [], binders: [], lists: [], hydrating: false, error: null });
});

afterEach(async () => {
  await flushSync();
  vi.unstubAllGlobals();
  useCurrencyStore.setState({ currency: 'USD' });
});

describe('a euro viewer sees the price of a printing just added or picked (E1225)', () => {
  beforeEach(() => useCurrencyStore.setState({ currency: 'EUR' }));

  it('keeps the euro figure at add', async () => {
    await store().addCard(printing('p1', { usd: '80', eur: '61' }), 'nonfoil');
    expect(store().cards[0].purchasePrice).toBe(61);
    expect(getPrice('p1')).toMatchObject({ usd: 80, eur: 61 });
    expect(requested).toEqual([]);
  });

  it('keeps the euro figure when an edit picks another printing', async () => {
    useCollectionStore.setState({ cards: [copy('a', 'nonfoil')] });
    const picked = printing('p2', { usd: '10', eur: '7' });
    const next = buildEditedCards(store().cards[0], { card: picked, finish: 'nonfoil' }, [
      ...store().cards,
    ]);
    await store().replaceAllCards(next, { card: picked, finish: 'nonfoil' });
    expect(priceOf('a')).toBe(7);
  });

  it('leaves a stored euro figure and its age alone', async () => {
    setPrices({ p1: { usd: 80, eur: 50, pricedAt: 1000, eurAt: 500 } });
    await store().addCard(printing('p1', { usd: '80', eur: '61' }), 'nonfoil');
    expect(getPrice('p1')).toMatchObject({ eur: 50, eurAt: 500 });
  });

  it('never shows an imported dollar figure as euros, and asks for the euro one', async () => {
    await store().importCards(
      {
        cards: [{ ...copy('a', 'nonfoil'), purchasePrice: 80 }],
        totalRows: 1,
        scryfallHits: 1,
        scryfallMisses: 0,
        unresolvedNames: [],
        fetchErrors: [],
        detectedFormat: 'plain',
        malformedRows: [],
        skippedUnownedRows: 0,
        clampedRows: 0,
      },
      'list.txt',
      'merge'
    );
    expect(priceOf('a')).not.toBe(80);
    await vi.waitFor(() => expect(priceOf('a')).toBe(4));
  });

  it('asks for a printing that arrives with no euro figure', async () => {
    await store().addCard(printing('p1', { usd: '80' }), 'nonfoil');
    await vi.waitFor(() => expect(store().cards[0].purchasePrice).toBe(4));
    expect(requested).toEqual([['p1']]);
  });
});

describe('the price request after an add (E1225)', () => {
  it('leaves a failed save on screen when it fails itself', async () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    let fail = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        String(url).includes('/api/refresh-prices')
          ? new Promise<Response>((resolve) => {
              fail = () => resolve(new Response('{}', { status: 400 }));
            })
          : Promise.resolve(new Response('{}', { status: 200 }))
      )
    );
    await store().addCard(printing('p1', { usd: '80' }), 'nonfoil');
    await vi.waitFor(() => expect(store().isRefreshingPrices).toBe(true));
    store().setError('Change saved in memory only.');
    fail();
    await vi.waitFor(() => expect(store().isRefreshingPrices).toBe(false));
    expect(store().error).toBe('Change saved in memory only.');
  });
});

describe('a finish change with the printings lookup down (E1225)', () => {
  it('does not write the foil price into the non-foil entry', async () => {
    setPrices({
      p1: { usd: 2, pricedAt: Date.now() - 3_600_000 },
      'p1:foil': { usd: 40, pricedAt: Date.now() - 3_600_000 },
    });
    useCollectionStore.setState({
      cards: [
        { ...copy('plain', 'nonfoil'), purchasePrice: 2 },
        { ...copy('shiny', 'foil'), purchasePrice: 40 },
      ],
    });
    const shiny = store().cards[1];
    const stub = printingStubFromEnriched(shiny);
    const next = buildEditedCards(shiny, { card: stub, finish: 'nonfoil' }, store().cards, 'shiny');
    await store().replaceAllCards(next, { card: stub, finish: 'nonfoil' });
    expect(getPrice('p1')?.usd).toBe(2);
    expect(priceOf('plain')).toBe(2);
    expect(priceOf('shiny')).toBe(2);
  });
});
