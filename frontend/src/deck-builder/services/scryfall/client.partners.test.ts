// The partner picker offers what searchValidPartners returns. Scryfall's
// keyword:partner also matches every "Partner—<variant>" card, so a bare
// Partner commander was offered Kratos and Joel, and a Survivors commander was
// searched as bare Partner. The search now keeps only pairs the partner rules
// allow, from real Scryfall rows.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import partnerPairs from '@/lib/deck/__fixtures__/partner-pairs.json';

vi.mock('@/store/offline', () => ({
  useOfflineStore: { getState: () => ({}) },
  offlineDataAvailable: () => false,
}));

import { searchValidPartners } from './client';
import { resetScryfallRateLimit } from '@/lib/cards/scryfall-fetch';

const real = (name: string): ScryfallCard => {
  const found = (partnerPairs as Partial<ScryfallCard>[]).find((c) => c.name === name);
  if (!found) throw new Error(`${name} is missing from partner-pairs.json`);
  return { id: `sf-${name}`, ...found } as ScryfallCard;
};

/** Serves `results` for any search and records the query. */
function serve(results: ScryfallCard[]) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: results, has_more: false }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => decodeURIComponent(String(fetchMock.mock.calls[0][0]));
}

const everyPartner = [
  'Thrasios, Triton Hero',
  'Tymna the Weaver',
  'Kratos, Stoic Father',
  'Joel, Resolute Survivor',
  'Ellie, Vengeful Hunter',
  'Leonardo, the Balance',
  'Ich-Tekik, Salvage Splicer',
].map(real);

beforeEach(() => resetScryfallRateLimit());
afterEach(() => vi.unstubAllGlobals());

describe('searchValidPartners', () => {
  it('offers a bare Partner commander only bare Partner cards', async () => {
    serve(everyPartner);
    const names = (await searchValidPartners(real('Thrasios, Triton Hero'))).map((c) => c.name);
    expect(names).toEqual(['Tymna the Weaver', 'Ich-Tekik, Salvage Splicer']);
  });

  it('searches a variant commander by its variant and offers only that variant', async () => {
    const query = serve(everyPartner);
    const names = (await searchValidPartners(real('Joel, Resolute Survivor'))).map((c) => c.name);
    expect(query()).toContain('o:"Survivors"');
    expect(names).toEqual(['Ellie, Vengeful Hunter']);
  });
});
