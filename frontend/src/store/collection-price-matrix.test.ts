// @vitest-environment happy-dom
/**
 * E1225: every combination of figures a printing can carry, added and picked in
 * an edit, for a dollar and a euro viewer. A dollar viewer sees what they saw
 * before euro figures were kept: the finish's own dollar price, else another
 * finish's, never a zero stored as if it were known.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from '@/lib/sync';
import { clearCollection } from '@/lib/sync/local-cards';
import { useCollectionStore } from './collection';
import { useDecksStore } from './decks';
import { _resetForTests, applyPrices, getPrice } from '@/lib/collection/card-prices';
import { useCurrencyStore } from '@/lib/collection/currency';
import { buildEditedCards } from '@/lib/collection/edit-card';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard, Finish } from '@/types/index';

const FIGURES = {
  usd: '1.00',
  usd_foil: '2.00',
  usd_etched: '3.00',
  eur: '4.00',
  eur_foil: '5.00',
} as const;
type Key = keyof typeof FIGURES;
const KEYS = Object.keys(FIGURES) as Key[];
const FINISHES: Finish[] = ['nonfoil', 'foil', 'etched'];

/** Every set of present figures, for every finish. */
const CASES = Array.from({ length: 1 << KEYS.length }, (_, mask) =>
  KEYS.filter((_k, i) => mask & (1 << i))
).flatMap((has, i) => FINISHES.map((finish, j) => ({ id: `p${i}-${j}`, has, finish })));

const printing = (id: string, has: Key[]) =>
  ({
    id,
    oracle_id: 'o1',
    name: 'Swords to Plowshares',
    set: 'm3c',
    set_name: 'Modern Horizons 3 Commander',
    collector_number: '173',
    rarity: 'uncommon',
    finishes: FINISHES,
    prices: Object.fromEntries(KEYS.map((k) => [k, has.includes(k) ? FIGURES[k] : null])),
  }) as unknown as ScryfallCard;

const owned: EnrichedCard = {
  copyId: 'a',
  name: 'Swords to Plowshares',
  setCode: 'OLD',
  setName: 'Old',
  collectorNumber: '1',
  rarity: 'uncommon',
  scryfallId: 'old',
  purchasePrice: 9,
  sourceCategory: '',
  sourceFormat: 'manual',
  foil: false,
  finish: 'nonfoil',
  oracleId: 'o1',
};

const first = (has: Key[], keys: Key[]) => {
  const k = keys.find((x) => has.includes(x));
  return k ? Number(FIGURES[k]) : 0;
};

const OWN: Record<Finish, Key> = { nonfoil: 'usd', foil: 'usd_foil', etched: 'usd_etched' };
/** What main shows a dollar viewer: `resolvePrice` at add, `pickPrice` at edit. */
const dollarAtAdd = (has: Key[], finish: Finish) =>
  first(has, [OWN[finish], 'usd', 'usd_foil', 'usd_etched']);
const dollarAtEdit = (has: Key[], finish: Finish) =>
  first(
    has,
    finish === 'nonfoil' ? ['usd', 'usd_etched', 'usd_foil'] : ['usd_foil', 'usd_etched', 'usd']
  );
/** The server's fallback between finishes (`pickEurForFinish`). */
const euro = (has: Key[], finish: Finish) =>
  first(has, finish === 'nonfoil' ? ['eur', 'eur_foil'] : ['eur_foil', 'eur']);

const store = () => useCollectionStore.getState();
const asked = new Set<string>();

async function add(id: string, has: Key[], finish: Finish) {
  useCollectionStore.setState({ cards: [] });
  await store().addCard(printing(id, has), finish);
  return store().cards[0];
}

async function edit(id: string, has: Key[], finish: Finish) {
  useCollectionStore.setState({ cards: [owned] });
  const selection = { card: printing(id, has), finish };
  await store().replaceAllCards(buildEditedCards(owned, selection, [owned]), selection);
  return store().cards[0];
}

beforeEach(async () => {
  await clearCollection();
  localStorage.clear();
  _resetForTests();
  asked.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/refresh-prices')) {
        for (const id of JSON.parse(String(init?.body)).scryfallIds as string[]) asked.add(id);
        return new Response(JSON.stringify({ prices: {} }), { status: 200 });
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

const PATHS = [
  ['add', add, dollarAtAdd],
  ['edit', edit, dollarAtEdit],
] as const;

describe.each(PATHS)('%s of a printing', (_name, run, dollar) => {
  it('shows a dollar viewer the figure with finish fallback, and stores no zero', async () => {
    const wrong: string[] = [];
    for (const { id, has, finish } of CASES) {
      const card = await run(id, has, finish);
      const want = dollar(has, finish);
      const entry = getPrice(id, finish);
      const reloaded = applyPrices([card])[0];
      const cached = entry && entry.pricedAt !== 0 ? entry.usd : undefined;
      if (card.purchasePrice !== want || reloaded.purchasePrice !== want || cached === 0)
        wrong.push(`${finish} [${has}] shows ${card.purchasePrice}, cache ${cached}, want ${want}`);
      else if (want > 0 && cached !== want) wrong.push(`${finish} [${has}] caches ${cached}`);
    }
    expect(wrong).toEqual([]);
    expect([...asked]).toEqual([]);
  }, 60_000);

  it('shows a euro viewer the euro figure, or asks for one', async () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    const wrong: string[] = [];
    for (const { id, has, finish } of CASES) {
      const card = await run(id, has, finish);
      const want = euro(has, finish);
      if (card.purchasePrice !== want)
        wrong.push(`${finish} [${has}] shows ${card.purchasePrice}, want ${want}`);
      if (want === 0) await vi.waitFor(() => expect(asked.has(id)).toBe(true));
      const entry = getPrice(id, finish);
      // No dollar figure in the lookup, so none is recorded as checked.
      if (dollar(has, finish) === 0 && want > 0 && entry?.pricedAt !== 0)
        wrong.push(`${finish} [${has}] records dollars at ${entry?.pricedAt}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe('a euro figure known where the dollar one is not', () => {
  it('leaves the card unpriced, not $0 and fresh, when the viewer changes to dollars', async () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    const card = await add('only-euro', ['eur'], 'foil');
    expect(card.purchasePrice).toBe(4);
    // The euro figure never became a dollar one, in the cache or on the card.
    expect(getPrice('only-euro', 'foil')).toMatchObject({ usd: 0, pricedAt: 0, eur: 4 });
    useCurrencyStore.setState({ currency: 'USD' });
    expect(applyPrices([card])[0]).toMatchObject({ purchasePrice: 0, pricedAt: undefined });
  });

  it('does not block the dollar figure an import brings later', async () => {
    useCurrencyStore.setState({ currency: 'EUR' });
    await add('later', ['eur'], 'nonfoil');
    useCurrencyStore.setState({ currency: 'USD' });
    await store().importCards(
      {
        cards: [{ ...owned, copyId: 'b', scryfallId: 'later', purchasePrice: 7 }],
        totalRows: 1,
        scryfallHits: 1,
        scryfallMisses: 0,
        unresolvedNames: [],
        fetchErrors: [],
        malformedRows: [],
        skippedUnownedRows: 0,
        clampedRows: 0,
        detectedFormat: 'plain',
      },
      'list.txt',
      'merge'
    );
    expect(getPrice('later')).toMatchObject({ usd: 7, eur: 4 });
    expect(applyPrices(store().cards).find((c) => c.copyId === 'b')?.purchasePrice).toBe(7);
  });
});
