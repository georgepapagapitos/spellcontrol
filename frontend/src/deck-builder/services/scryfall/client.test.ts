import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pending } from '@/test/pending';
import type { ScryfallCard } from '@/deck-builder/types';

// Controllable offline gate + offline-lib stubs. `getOwnedPrinting` forks on
// `offlineActive()` and, on the offline/fallback path, resolves by name through
// the offline repository — so both the store gate and `@/lib/offline` are mocked.
const gate = vi.hoisted(() => ({ offline: false }));
const offlineLib = vi.hoisted(() => ({ getCardByName: vi.fn() }));

vi.mock('@/store/offline', () => ({
  useOfflineStore: { getState: () => ({}) },
  offlineDataAvailable: () => gate.offline,
}));

vi.mock('@/lib/offline', () => ({
  offlineGetCardByName: (name: string) => offlineLib.getCardByName(name),
  offlineGetCardsByNames: vi.fn(),
  offlineSearchCards: vi.fn(),
}));

import {
  isPlayableCard,
  getCardById,
  getCardBySetAndNumber,
  getCardsByRefs,
  getCardByName,
  getCardsByNames,
  getCardsByIds,
  getBanList,
  getOwnedPrinting,
  getCardByNameResilient,
  getPrintingResilient,
  searchCards,
  searchCollectibleCards,
  searchTokenArt,
  commanderSearchIdentity,
  upgradeCardPrintings,
  validateScryfallFilter,
  parseSetFromQuery,
  stripRequiredSetTerm,
  getCardPrice,
  searchCommanderFinder,
  searchPdhCommanders,
  getRandomPdhCommander,
} from './client';
import { resetScryfallRateLimit } from '@/lib/cards/scryfall-fetch';

// The Scryfall limiter is a module singleton with a shared cooldown. A test that
// serves `Retry-After: 60` under fake timers would otherwise leave a cooldown
// stamped ~60s into the future and stall whatever runs next.
beforeEach(() => {
  resetScryfallRateLimit();
});

function makeCard(overrides: Partial<ScryfallCard>): ScryfallCard {
  return {
    id: 'x',
    oracle_id: 'x',
    name: 'Arcane Signet',
    cmc: 2,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'cmm',
    set_name: 'Commander Masters',
    prices: {},
    legalities: { commander: 'legal' },
    ...overrides,
  };
}

describe('isPlayableCard', () => {
  it('accepts a normal printing', () => {
    expect(isPlayableCard(makeCard({ layout: 'normal' }))).toBe(true);
  });

  it('accepts a card with no layout field (defensive)', () => {
    expect(isPlayableCard(makeCard({}))).toBe(true);
  });

  it('rejects art_series — the Commander Masters Art Series Arcane Signet case', () => {
    expect(
      isPlayableCard(
        makeCard({
          layout: 'art_series',
          set: 'acmm',
          set_name: 'Commander Masters Art Series',
          legalities: { commander: 'not_legal' },
        })
      )
    ).toBe(false);
  });

  it('rejects tokens, emblems, schemes, planes, and vanguards', () => {
    for (const layout of [
      'token',
      'double_faced_token',
      'emblem',
      'scheme',
      'planar',
      'vanguard',
    ]) {
      expect(isPlayableCard(makeCard({ layout }))).toBe(false);
    }
  });

  it('accepts DFC-ish layouts that ARE real cards', () => {
    for (const layout of ['transform', 'modal_dfc', 'split', 'flip', 'adventure', 'meld']) {
      expect(isPlayableCard(makeCard({ layout }))).toBe(true);
    }
  });
});

describe('searchTokenArt (E139 playtest token art)', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('strips a "N/N [keywords]" suffix and searches t:token by base name', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [makeCard({ layout: 'token' })] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const url = await searchTokenArt('Soldier 1/1');

    expect(url).toBeTruthy();
    const requestedUrl = String(fetchMock.mock.calls[0][0]);
    expect(decodeURIComponent(requestedUrl)).toContain('t:token Soldier');
    expect(decodeURIComponent(requestedUrl)).not.toContain('1/1');
  });

  it('resolves image_uris.normal from the first match', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            makeCard({
              layout: 'token',
              image_uris: { normal: 'https://cards.scryfall.io/normal/treasure.jpg' } as never,
            }),
          ],
        }),
      })
    );

    expect(await searchTokenArt('Treasure')).toBe('https://cards.scryfall.io/grid/treasure.webp');
  });

  it('returns null when the search has no results', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) })
    );
    expect(await searchTokenArt('Some Made Up Token')).toBeNull();
  });

  it('returns null (never throws) on a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Server Error' })
    );
    expect(await searchTokenArt('Clue')).toBeNull();
  });

  it('short-circuits with no network call when the offline bundle is active', async () => {
    gate.offline = true;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await searchTokenArt('Food')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns null for a blank display name', async () => {
    expect(await searchTokenArt('   ')).toBeNull();
  });
});

describe('getCardById', () => {
  beforeEach(() => {
    gate.offline = false;
    offlineLib.getCardByName.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches the exact printing by id and preserves that id', async () => {
    const card = makeCard({
      id: 'foil-print-1',
      name: 'Korvold, Fae-Cursed King',
      layout: 'normal',
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => card });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardById('foil-print-1');

    expect(result.id).toBe('foil-print-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/cards/foil-print-1');
  });

  it('throws when the printing resolves to a non-playable layout', async () => {
    const artCard = makeCard({
      id: 'art-1',
      layout: 'art_series',
      legalities: { commander: 'not_legal' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => artCard }));

    await expect(getCardById('art-1')).rejects.toThrow(/can't be played/);
  });
});

describe('getCardBySetAndNumber', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches /cards/{set}/{number}, encoding the number, and caches by key and id', async () => {
    const card = makeCard({ id: 'star-print', name: 'Karn', set: 'pwar', layout: 'normal' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => card });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardBySetAndNumber('PWAR', '1★');
    expect(result.id).toBe('star-print');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/cards/pwar/1%E2%98%85');

    // Served from the cache on both keys, no second request.
    await getCardBySetAndNumber('pwar', '1★');
    await getCardById('star-print');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when the printing is not playable', async () => {
    const token = makeCard({ id: 'tok-1', name: 'Soldier', layout: 'token' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => token }));
    await expect(getCardBySetAndNumber('tcmm', '5')).rejects.toThrow(/can't be played/);
  });
});

describe('getCardsByRefs', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves one id and one set/number in order', async () => {
    const byId = makeCard({ id: 'ref-id-1', name: 'Sol Ring', layout: 'normal' });
    const bySet = makeCard({ id: 'ref-set-1', name: 'Black Lotus', layout: 'normal' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () => (String(url).includes('/cards/lea/232') ? bySet : byId),
      }))
    );
    const { cards, error } = await getCardsByRefs([
      { id: 'ref-id-1' },
      { set: 'lea', number: '232' },
    ]);
    expect(cards.map((c) => c.id)).toEqual(['ref-id-1', 'ref-set-1']);
    expect(error).toBeNull();
  });

  it('batches several ids and falls back to a single lookup for any the batch missed', async () => {
    const a = makeCard({ id: 'batch-a', name: 'A', layout: 'normal' });
    const b = makeCard({ id: 'batch-b', name: 'B', layout: 'normal' });
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      // Our bulk lookup knows A only; Scryfall's collection batch fails.
      if (u.includes('/api/cards/lookup'))
        return { ok: true, json: async () => ({ byId: { 'batch-a': a } }) };
      if (u.includes('/cards/collection')) return { ok: false, status: 500, statusText: 'x' };
      return { ok: true, json: async () => b };
    });
    vi.stubGlobal('fetch', fetchMock);
    const { cards } = await getCardsByRefs([{ id: 'batch-a' }, { id: 'batch-b' }]);
    expect(cards.map((c) => c.id)).toEqual(['batch-a', 'batch-b']);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/cards/batch-b'))).toBe(true);
  });

  it('skips a ref that fails and returns the first error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' })
    );
    const { cards, error } = await getCardsByRefs([{ set: 'zzz', number: '999' }]);
    expect(cards).toEqual([]);
    expect(error).toBeInstanceOf(Error);
  });
});

// Color-identity filter semantics. Two callers, two meanings for []:
//  - Generic surfaces (collection add, lists, scanner, binder-rule preview)
//    pass [] to mean "unrestricted". An implicit []→id<=c fallback (defect A's
//    first fix) made all of them colorless-only, 404-ing every non-colorless
//    search in prod ("bolas's citadel" from the collection add panel).
//  - Deck generation means "colorless commander" (Kozilek) — that intent is
//    expressed explicitly via commanderSearchIdentity, which keeps the original
//    defect-A fix (Omniscience seated in a colorless deck through the
//    unfiltered gap; scryfallFill has no client-side identity check).
describe('searchCards color-identity query', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies no color filter for an empty colorIdentity (generic search is unrestricted)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ data: [], has_more: false }) });
    vi.stubGlobal('fetch', fetchMock);

    await searchCards('t:enchantment', []);

    const url = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(url).not.toContain('id<=');
  });

  it('filters to colorless via commanderSearchIdentity for a colorless commander', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ data: [], has_more: false }) });
    vi.stubGlobal('fetch', fetchMock);

    await searchCards('t:enchantment', commanderSearchIdentity([]));

    const url = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(url).toContain('id<=C');
  });

  it('passes a colored commander identity through unchanged', () => {
    expect(commanderSearchIdentity(['U', 'B'])).toEqual(['U', 'B']);
  });

  it('still filters normally for a nonempty colorIdentity', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ data: [], has_more: false }) });
    vi.stubGlobal('fetch', fetchMock);

    await searchCards('t:enchantment', ['U', 'B']);

    const url = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(url).toContain('id<=UB');
  });
});

// Collection search used the deck builder's searchCards, whose playable filter
// drops every token: searching "treasure" to add a Treasure token found 17
// cards and no token (T153).
describe('searchCollectibleCards', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks Scryfall for extras and keeps the tokens it returns', async () => {
    const token = makeCard({ id: 't', name: 'Treasure', layout: 'token' });
    const dfcToken = makeCard({
      id: 'd',
      name: 'Dinosaur // Treasure',
      layout: 'double_faced_token',
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [token, dfcToken], has_more: false, total_cards: 2 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchCollectibleCards('treasure');

    const url = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(url).toContain('include_extras=true');
    expect(url).toContain('-layout:art_series');
    expect(url).toContain('-layout:front_card');
    expect(url).not.toContain('f:commander');
    expect(res.data.map((c) => c.id)).toEqual(['t', 'd']);
  });

  // Tokens have no EDHREC rank, so EDHREC order put the Soldier token after
  // every card with "soldier" in its name.
  it('puts a card named exactly what was typed first, then a face of that name', async () => {
    const data = [
      makeCard({ id: 'c1', name: 'Soldier of Fortune' }),
      makeCard({ id: 'c2', name: 'Veteran Soldier' }),
      makeCard({ id: 'f', name: 'Goblin // Soldier', layout: 'double_faced_token' }),
      makeCard({ id: 't', name: 'Soldier', layout: 'token' }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data, has_more: false }) })
    );

    const res = await searchCollectibleCards('Soldier ');

    expect(res.data.map((c) => c.id)).toEqual(['t', 'f', 'c1', 'c2']);
  });
});

// Scryfall answers /cards/search with 404 when the query matched nothing. That
// is an empty result set, not an error — surfacing it as one printed "Scryfall
// API error: 404 Not Found" at the user in every search box.
describe('search 404 = no matches', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves to an empty result set instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' })
    );

    const resp = await searchCards('t:zzzznothingmatchesthis', []);

    expect(resp.data).toEqual([]);
    expect(resp.has_more).toBe(false);
  });

  it('still throws on a real failure (500)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Internal Server Error' })
    );

    await expect(searchCards('t:zzzzserverdown', [])).rejects.toThrow(/temporarily unavailable/);
  });
});

// Three search surfaces render a thrown error's `.message` verbatim, so the
// message IS the UI copy. Raw HTTP/browser strings ("Scryfall API error: 503
// Service Unavailable", "NetworkError when attempting to fetch resource")
// used to reach players directly.
describe('user-facing failure messages', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('turns a rejected fetch into a connection message, not a raw TypeError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('NetworkError when attempting to fetch resource.'))
    );

    await expect(searchCards('t:zzzzoffline', [])).rejects.toThrow(
      /Couldn't reach Scryfall\. Check your connection/
    );
  });

  it('explains an unparseable query instead of printing "400 Bad Request"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 400, statusText: 'Bad Request' })
    );

    await expect(searchCards('t:zzzzbadsyntax', [])).rejects.toThrow(/couldn't read that search/);
  });
});

describe('getOwnedPrinting', () => {
  beforeEach(() => {
    gate.offline = false;
    offlineLib.getCardByName.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('live: returns the owned printing straight from /cards/:id', async () => {
    const card = makeCard({ id: 'owned-print', name: 'Atraxa, Praetors’ Voice', layout: 'normal' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => card }));

    const result = await getOwnedPrinting('owned-print', 'Atraxa, Praetors’ Voice');

    expect(result.id).toBe('owned-print');
  });

  it('falls back to name resolution + id override when the id is unknown to Scryfall', async () => {
    // /cards/:id 404s, then liveGetCardByName succeeds via /cards/named.
    const named = makeCard({
      id: 'cheapest-print',
      name: 'Edgar Markov',
      layout: 'normal',
    });
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        call += 1;
        if (call === 1) return { ok: false, status: 404, statusText: 'Not Found' };
        return { ok: true, json: async () => named };
      })
    );

    const result = await getOwnedPrinting('owned-but-stale', 'Edgar Markov');

    // Full card data from the name lookup, but the id is the owned printing so
    // the allocator binds the physical copy.
    expect(result.name).toBe('Edgar Markov');
    expect(result.id).toBe('owned-but-stale');
  });

  it('with offline card data downloaded but the device online, still returns the exact printing', async () => {
    // 2026-11-13: gating on "offline data downloaded" gave every such player the
    // default printing's art for a commander they own.
    gate.offline = true;
    const card = makeCard({ id: 'my-sld-marchesa', name: 'Queen Marchesa', layout: 'normal' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => card }));

    const result = await getOwnedPrinting('my-sld-marchesa', 'Queen Marchesa');

    expect(result).toEqual(card);
    expect(offlineLib.getCardByName).not.toHaveBeenCalled();
  });

  it('device offline: resolves by name, keeps the owned id, and shows the owned art', async () => {
    gate.offline = true;
    vi.stubGlobal('navigator', { onLine: false });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    offlineLib.getCardByName.mockResolvedValue(
      makeCard({ id: 'oracle-representative', name: 'Muldrotha, the Gravetide', layout: 'normal' })
    );

    const result = await getOwnedPrinting(
      'my-foil-muldrotha',
      'Muldrotha, the Gravetide',
      'https://cards.example/my-muldrotha.jpg'
    );

    expect(result.name).toBe('Muldrotha, the Gravetide');
    expect(result.id).toBe('my-foil-muldrotha');
    expect(result.image_uris?.normal).toBe('https://cards.example/my-muldrotha.jpg');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(offlineLib.getCardByName).toHaveBeenCalledWith('Muldrotha, the Gravetide');
  });
});

// The card detail pane's resolver. Flavor text differs per printing, so the
// owned printing's own row must win over the name's representative printing.
describe('getPrintingResilient', () => {
  beforeEach(() => {
    gate.offline = false;
    offlineLib.getCardByName.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The shape prod served for Academy Manufactor on 2026-09-27: by name the dump
  // picks MH2 #469, which prints no flavor; by id it returns BLC #264's line.
  function stubLookup(byId: Record<string, ScryfallCard>, byName: Record<string, ScryfallCard>) {
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const named = /\/api\/cards\/named\?exact=([^&]+)/.exec(String(url));
      if (named) {
        return { ok: true, json: async () => ({ card: byName[decodeURIComponent(named[1])] }) };
      }
      if (!String(url).includes('/api/cards/lookup')) {
        return { ok: false, status: 404, statusText: 'Not Found' };
      }
      const body = JSON.parse(String(init?.body)) as { ids?: string[]; names?: string[] };
      const pick = (keys: string[] | undefined, from: Record<string, ScryfallCard>) =>
        Object.fromEntries((keys ?? []).filter((k) => from[k]).map((k) => [k, from[k]]));
      return {
        ok: true,
        json: async () => ({ byId: pick(body.ids, byId), byName: pick(body.names, byName) }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('returns the owned printing, not the flavorless representative one', async () => {
    const blc = makeCard({
      id: 'flavor-blc-264',
      name: 'Flavor Academy Manufactor',
      set: 'blc',
      flavor_text: 'Automated systems at the Tolarian Academy',
      layout: 'normal',
    });
    const mh2 = makeCard({ id: 'flavor-mh2-469', name: blc.name, set: 'mh2', layout: 'normal' });
    stubLookup({ [blc.id]: blc }, { [blc.name]: mh2 });

    const result = await getPrintingResilient(blc.id, blc.name);

    expect(result?.set).toBe('blc');
    expect(result?.flavor_text).toBe('Automated systems at the Tolarian Academy');
  });

  it('an id nobody knows falls back to the name', async () => {
    const named = makeCard({ id: 'representative', name: 'Flavor Unknown Id', layout: 'normal' });
    stubLookup({}, { [named.name]: named });

    const result = await getPrintingResilient('flavor-stale-id', named.name);

    expect(result?.id).toBe('representative');
  });

  it('offline: resolves by name with no network call', async () => {
    gate.offline = true;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    offlineLib.getCardByName.mockResolvedValue(
      makeCard({ name: 'Flavor Offline', layout: 'normal' })
    );

    const result = await getPrintingResilient('flavor-offline-id', 'Flavor Offline');

    expect(result?.name).toBe('Flavor Offline');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getCardByNameResilient', () => {
  beforeEach(() => {
    gate.offline = false;
    offlineLib.getCardByName.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offline hit: returns the offline card with no network call', async () => {
    gate.offline = true;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    offlineLib.getCardByName.mockResolvedValue(
      makeCard({ name: 'Resilient Offline Hit', layout: 'normal' })
    );

    const result = await getCardByNameResilient('Resilient Offline Hit');

    expect(result?.name).toBe('Resilient Offline Hit');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offline miss → falls back to a live fetch when online', async () => {
    gate.offline = true;
    offlineLib.getCardByName.mockResolvedValue(undefined); // name not in the offline store
    const live = makeCard({ name: 'Resilient Live Fallback', layout: 'normal' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => live }));

    const result = await getCardByNameResilient('Resilient Live Fallback');

    expect(result?.name).toBe('Resilient Live Fallback');
  });

  it('offline stall → times out and falls back to live (no infinite hang)', async () => {
    gate.offline = true;
    // Offline read never settles — simulates the IDB write-lock stall while the
    // bulk cache ingests. Must NOT hang; the cap should kick it to live.
    offlineLib.getCardByName.mockReturnValue(pending(undefined));
    const live = makeCard({ name: 'Resilient Stall Fallback', layout: 'normal' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => live }));

    // Tiny timeout so the test is fast.
    const result = await getCardByNameResilient('Resilient Stall Fallback', 20);

    expect(result?.name).toBe('Resilient Stall Fallback');
  });

  it('returns null (never throws) when both offline and live miss', async () => {
    gate.offline = true;
    offlineLib.getCardByName.mockResolvedValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' })
    );

    await expect(getCardByNameResilient('Resilient Total Miss')).resolves.toBeNull();
  });

  it('live-primary (offline inactive): a miss is terminal — no pointless second attempt', async () => {
    gate.offline = false;
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardByNameResilient('Resilient Live Miss');

    expect(result).toBeNull();
    // Two calls: the bulk probe at our own backend, then exactly ONE live
    // Scryfall attempt. The point of the test is the latter — a live miss is
    // terminal, with no pointless retry against the same endpoint.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => u.startsWith('/api/cards/named'))).toHaveLength(1);
    expect(urls.filter((u) => !u.startsWith('/api/'))).toHaveLength(1);
  });
});

describe('getCardByName foil-only-default fallback', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('re-resolves to the cheapest nonfoil printing when /cards/named is foil-only', async () => {
    // Unique name to dodge the module-level cardCache leaking across tests.
    const name = 'Foilonly Test Elf';
    // Default printing (e.g. a Secret Lair): no nonfoil USD, only a $89 foil.
    const foilDefault = makeCard({
      id: 'sld-foil',
      name,
      layout: 'normal',
      prices: { usd: null, usd_foil: '89.28' },
    });
    // Cheapest nonfoil printing returned by the price-ordered prints search.
    const cheapest = makeCard({
      id: 'cheap-nonfoil',
      name,
      layout: 'normal',
      prices: { usd: '1.28' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('/cards/named')) return { ok: true, json: async () => foilDefault };
        if (url.includes('/cards/search'))
          return { ok: true, json: async () => ({ data: [cheapest], has_more: false }) };
        return { ok: false, status: 404, statusText: 'Not Found' };
      })
    );

    const result = await getCardByName(name);

    expect(result.id).toBe('cheap-nonfoil');
    expect(result.prices.usd).toBe('1.28');
  });

  // LIVE (2026-09-24): `!"Brainstorm"` also matches Harmonized Trio //
  // Brainstorm, whose second face shares the name. Its printing was the
  // cheapest, so decks shipped it in place of Brainstorm.
  it('never trades a card for a different card whose second face shares its name', async () => {
    const name = 'Brainstorm Faceclash';
    const foilDefault = makeCard({
      id: 'foil',
      name,
      layout: 'normal',
      prices: { usd: null, usd_foil: '9.00' },
    });
    const impostor = makeCard({
      id: 'impostor',
      name: `Harmonized Trio // ${name}`,
      layout: 'prepare',
      prices: { usd: '0.10' },
    });
    const real = makeCard({ id: 'real', name, layout: 'normal', prices: { usd: '0.50' } });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('/cards/named')) return { ok: true, json: async () => foilDefault };
        if (url.includes('/cards/search'))
          return { ok: true, json: async () => ({ data: [impostor, real], has_more: false }) };
        return { ok: false, status: 404, statusText: 'Not Found' };
      })
    );

    const result = await getCardByName(name);

    expect(result.id).toBe('real');
  });

  it('keeps the default printing when no nonfoil printing exists anywhere', async () => {
    const name = 'Truly Foil Exclusive';
    const foilOnly = makeCard({
      id: 'foil-exclusive',
      name,
      layout: 'normal',
      prices: { usd: null, usd_foil: '12.00' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('/cards/named')) return { ok: true, json: async () => foilOnly };
        // Prints search finds no nonfoil-priced printing.
        if (url.includes('/cards/search'))
          return { ok: true, json: async () => ({ data: [foilOnly], has_more: false }) };
        return { ok: false, status: 404, statusText: 'Not Found' };
      })
    );

    const result = await getCardByName(name);

    expect(result.id).toBe('foil-exclusive');
  });
});

// `/cards/named` was the last high-frequency Scryfall call the browser made on
// every card add, and a client 429 is invisible to us (Scryfall omits CORS
// headers on 429s). Our backend already holds every printing from the nightly
// bulk dump, so a hit means the browser never touches Scryfall at all.
describe('getCardByName bulk-first resolve', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('serves an exact name from our backend without touching Scryfall', async () => {
    const name = 'Bulkfirst Test Rector';
    const bulk = makeCard({ id: 'bulk-hit', name, layout: 'normal', prices: { usd: '18.99' } });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: bulk }) };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardByName(name);

    expect(result.id).toBe('bulk-hit');
    // The backend already resolved the cheapest nonfoil, so the foil-only
    // follow-up search must not fire either.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.startsWith('/api/'))).toBe(true);
  });

  it('falls through to the live path when the bulk dump has no such card', async () => {
    const name = 'Bulkfirst Brandnew Spoiler';
    const live = makeCard({ id: 'live-hit', name, layout: 'normal', prices: { usd: '3.00' } });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      // A miss is `{ card: null }`, NOT an error — the backend never goes live.
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: null }) };
      if (url.includes('/cards/named')) return { ok: true, json: async () => live };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    expect((await getCardByName(name)).id).toBe('live-hit');

    // Never `?fuzzy=`. Scryfall's fuzzy matcher fails OPEN, not closed — it
    // answers `sol rng` with Oathsworn Giant rather than an error — and every
    // caller here feeds an already-canonical name, so a silent wrong card is
    // strictly worse than a miss.
    const liveUrl = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .find((u) => !u.startsWith('/api/'));
    expect(liveUrl).toContain('exact=');
    expect(liveUrl).not.toContain('fuzzy');
  });

  it('falls through to the live path when our backend is unreachable', async () => {
    const name = 'Bulkfirst Backend Down';
    const live = makeCard({ id: 'live-hit-2', name, layout: 'normal', prices: { usd: '3.00' } });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith('/api/cards/named')) throw new TypeError('Failed to fetch');
      if (url.includes('/cards/named')) return { ok: true, json: async () => live };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    expect((await getCardByName(name)).id).toBe('live-hit-2');
  });
});

describe('scryfallFetch 429 handling (F26)', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up after a capped number of retries on a sustained 429 instead of recursing forever', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('rate limited', { status: 429 }));

    // Unique id so a prior test's cache can't short-circuit the network call.
    const pending = getCardById('f26-sustained-429');
    const assertion = expect(pending).rejects.toThrow(/429/);
    await vi.runAllTimersAsync();
    await assertion;

    // 1 initial attempt + MAX_RETRIES (4) retries = 5 calls, then it stops.
    expect(fetchSpy.mock.calls.length).toBe(5);
  });

  // Observed in the wild: a well-formed search 503'd once and the raw status
  // hit the user, while the identical query succeeded on replay.
  it('retries a transient 503 and succeeds', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify(makeCard({ id: 'recovered-503', layout: 'normal' })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const pending = getCardById('transient-503');
    await vi.runAllTimersAsync();
    expect((await pending).id).toBe('recovered-503');
    expect(calls).toBe(2);
  });

  // The batched /cards/collection loops used to hand-roll their own 429 branch
  // (sleep 1500ms, retry the SAME batch, no cap, Retry-After ignored). Against
  // Scryfall's 60s throttle that fired ~40 more requests per cooldown and never
  // terminated — cube generation, which enriches a whole collection, hung.
  it('caps retries on a sustained 429 batch instead of retrying it forever', async () => {
    vi.useFakeTimers();
    let collectionCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes('/cards/collection')) collectionCalls += 1;
      return new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '60' },
      });
    });

    const pending = getCardsByNames(['Sustained Throttle Card']);
    await vi.runAllTimersAsync();
    expect((await pending).size).toBe(0);

    // 1 attempt + MAX_RETRIES (4), then it gives up on the batch.
    expect(collectionCalls).toBe(5);
  });

  // The per-card follow-up passes (price sharpening + not-found rescue) cost one
  // request each. On a collection-sized resolve that tail is what got us 429'd.
  it('bounds the per-card follow-up pass on a collection-sized resolve', async () => {
    vi.useFakeTimers();
    const names = Array.from({ length: 250 }, (_, i) => `Followup Budget Card ${i}`);
    let searchCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/cards/collection')) {
          const body = JSON.parse(String(init?.body)) as { identifiers: Array<{ name: string }> };
          // Everything resolves, but with no usd price — so every single card is
          // a candidate for the price re-fetch pass.
          return new Response(
            JSON.stringify({
              data: body.identifiers.map(({ name }) =>
                makeCard({ id: name, name, layout: 'normal' })
              ),
              not_found: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/cards/search')) searchCalls += 1;
        return new Response('not found', { status: 404 });
      }
    );

    const pending = getCardsByNames(names);
    await vi.runAllTimersAsync();
    expect((await pending).size).toBe(250);

    // Bounded — unbounded, this was one request per unpriced name (250 here,
    // thousands for a real collection).
    expect(searchCalls).toBe(100);
  });

  // Deck analysis resolves ~100 EDHREC recommendations for prices it can live
  // without sharpening; the tail alone (100 searches at 10/s) earned the 429
  // that stalled the whole analysis. Opting out must fire ZERO searches.
  it('skips the price-sharpening tail when priceTail is false', async () => {
    vi.useFakeTimers();
    const names = Array.from({ length: 120 }, (_, i) => `No Tail Card ${i}`);
    let searchCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/cards/collection')) {
          const body = JSON.parse(String(init?.body)) as { identifiers: Array<{ name: string }> };
          return new Response(
            JSON.stringify({
              data: body.identifiers.map(({ name }) =>
                makeCard({ id: name, name, layout: 'normal' })
              ),
              not_found: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/cards/search')) searchCalls += 1;
        return new Response('not found', { status: 404 });
      }
    );

    const pending = getCardsByNames(names, undefined, undefined, { priceTail: false });
    await vi.runAllTimersAsync();
    expect((await pending).size).toBe(120);
    expect(searchCalls).toBe(0);
  });

  it('retries a transient 429 and succeeds', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return new Response('rate limited', { status: 429 });
      return new Response(JSON.stringify(makeCard({ id: 'f26-recovered', layout: 'normal' })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const pending = getCardById('f26-transient-429');
    await vi.runAllTimersAsync();
    const card = await pending;
    expect(card.id).toBe('f26-recovered');
    expect(calls).toBe(2);
  });
});

describe('429 storm amplification', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // A throttled batch is "no answer", not "these names don't exist". Retrying
  // its names one by one turned one blocked batch of 75 into 75 single-card
  // `unique=prints` searches fired into the active cooldown.
  it('does not retry the names of a throttled batch one by one', async () => {
    vi.useFakeTimers();
    let searchCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes('/cards/search')) searchCalls += 1;
      return new Response('rate limited', { status: 429, headers: { 'Retry-After': '60' } });
    });

    const pending = getCardsByNames(['Storm Batch A', 'Storm Batch B', 'Storm Batch C']);
    await vi.runAllTimersAsync();
    expect((await pending).size).toBe(0);
    expect(searchCalls).toBe(0);
  });

  it('shares one request between concurrent lookups of the same name', async () => {
    const name = 'Storm Dedupe Forest';
    const live = makeCard({ id: 'dedupe-hit', name, layout: 'normal', prices: { usd: '0.10' } });
    let namedCalls = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: null }) };
      if (url.includes('/cards/named')) {
        namedCalls += 1;
        return { ok: true, json: async () => live };
      }
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const [a, b, c] = await Promise.all([
      getCardByName(name),
      getCardByName(name),
      getCardByName(name),
    ]);

    expect(namedCalls).toBe(1);
    expect([a.id, b.id, c.id]).toEqual(['dedupe-hit', 'dedupe-hit', 'dedupe-hit']);
    // Each caller still gets its own copy — deck-generation flags must not leak
    // between two callers that happened to share the request.
    expect(a).not.toBe(b);
  });
});

// An invalid scryfallQuery (bad search syntax) must fail generation loudly,
// not get silently treated like "no matching printings" — that used to strip
// every card from the map in strict mode and ship a nearly-all-basic-lands
// deck with no explanation (LIVE-CONFIRMED).
describe('upgradeCardPrintings', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws with Scryfall's own message on a 400 (invalid search syntax)", async () => {
    const cards = new Map([['Sol Ring', makeCard({ name: 'Sol Ring' })]]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        json: async () => ({
          object: 'error',
          status: 400,
          details: "Invalid syntax near 'garbage(('.",
        }),
      })
    );

    await expect(upgradeCardPrintings(cards, 'garbage((', true)).rejects.toThrow(
      /Your Scryfall filter isn't valid: Invalid syntax near/
    );
  });

  it('still treats a 404 as "no matching printings" (strict mode drops the card, no throw)', async () => {
    const cards = new Map([['Sol Ring', makeCard({ name: 'Sol Ring' })]]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' })
    );

    await expect(upgradeCardPrintings(cards, 'is:full-art', true)).resolves.toBeUndefined();
    expect(cards.has('Sol Ring')).toBe(false);
  });

  // E527, LIVE (stress panel, krenko art-theme-goblin): the `art:goblin`
  // upgrade answered with the real Secret Lair reversible printing, and the
  // deck seated "Krark's Thumb // Krark's Thumb" with no mana value.
  it('seats a reversible printing as the card it prints', async () => {
    const sld = (
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '../deckBuilder/__fixtures__/commander-cards.fixture.json'
          ),
          'utf8'
        )
      ) as { cards: ScryfallCard[] }
    ).cards.find((c) => c.name === "Krark's Thumb // Krark's Thumb")!;
    const cards = new Map([["Krark's Thumb", makeCard({ name: "Krark's Thumb", set: 'unh' })]]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', has_more: false, data: [sld] }),
      })
    );

    await upgradeCardPrintings(cards, 'art:goblin', true);
    expect(cards.get("Krark's Thumb")).toMatchObject({
      name: "Krark's Thumb",
      set: 'sld',
      cmc: 2,
      type_line: 'Legendary Artifact',
    });
    expect(cards.get("Krark's Thumb")?.card_faces).toBeUndefined();
  });

  // E1004: a wide filter matches every printing of every name, so one page can
  // end before the batch's later cards; strict mode then dropped them.
  it('reads on to the next page when a name has not matched yet, and sends a negated set as written', async () => {
    const cards = new Map([
      ['Sol Ring', makeCard({ name: 'Sol Ring', set: 'cmm' })],
      ['Arcane Signet', makeCard({ name: 'Arcane Signet', set: 'cmm' })],
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          object: 'list',
          has_more: true,
          data: [makeCard({ name: 'Sol Ring', set: 'c21' })],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          object: 'list',
          has_more: false,
          data: [makeCard({ name: 'Arcane Signet', set: 'eld' })],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await upgradeCardPrintings(cards, '-set:cmm', true);

    expect(cards.get('Sol Ring')?.set).toBe('c21');
    expect(cards.get('Arcane Signet')?.set).toBe('eld');
    const urls = fetchMock.mock.calls.map((c) => decodeURIComponent(String(c[0])));
    expect(urls[0]).toContain(' -set:cmm');
    expect(urls[1]).toContain('page=2');
  });

  // E1004: the newest printings a wide filter reaches are promo and Secret Lair
  // ones with no USD price. Real Scryfall printings, newest first.
  it('seats the newest priced printing over a newer one with no USD price', async () => {
    const printings = (
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '../deckBuilder/__fixtures__/unpriced-printings.fixture.json'
          ),
          'utf8'
        )
      ) as { cards: ScryfallCard[] }
    ).cards;
    const bolts = printings.filter((c) => c.name === 'Lightning Bolt');
    expect(bolts[0].prices.usd).toBeNull(); // the newest printing is unpriced
    const cards = new Map([
      ['Lightning Bolt', makeCard({ name: 'Lightning Bolt', set: 'cmm' })],
      ['Cultivate', makeCard({ name: 'Cultivate', set: 'cmm' })],
      ['Skirk Prospector', makeCard({ name: 'Skirk Prospector', set: 'cmm' })],
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', has_more: false, data: printings }),
      })
    );

    await upgradeCardPrintings(cards, '-set:cmm', true);

    expect(cards.get('Lightning Bolt')?.set).toBe('fdc');
    expect(cards.get('Lightning Bolt')?.prices.usd).toBe('0.81');
    // Three newer Secret Lair Drop printings are unpriced; the foil-priced one is seated.
    expect(cards.get('Cultivate')?.set).toBe('sld');
    // The newest Skirk Prospector is a Secret Lair with only a $16.87 foil price: the
    // $0.35 Double Masters 2022 printing keeps it under a $2 cap.
    expect(cards.get('Skirk Prospector')?.set).toBe('dmr');
  });

  // E1011: a filter whose every matching printing is unpriced seats the card unpriced, which
  // the budget read as free. Real printings: Lightning Bolt's plst and slz have no price,
  // its fdc printing is $0.81; Command Tower's only priced printing is frc.
  it('prices a card whose matching printings are all unpriced from its cheapest priced printing', async () => {
    const all = (
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '../deckBuilder/__fixtures__/unpriced-printings.fixture.json'
          ),
          'utf8'
        )
      ) as { cards: ScryfallCard[] }
    ).cards;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const q = decodeURIComponent(String(url));
      const priced = q.includes('usd>0');
      const data = all.filter(
        (c) =>
          q.includes(`!"${c.name}"`) &&
          (priced ? !!c.prices.usd : c.set === 'plst' || c.set === 'slz')
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', has_more: false, data }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const cards = new Map([
      ['Lightning Bolt', makeCard({ name: 'Lightning Bolt', set: 'cmm' })],
      ['Command Tower', makeCard({ name: 'Command Tower', set: 'cmm' })],
    ]);

    await upgradeCardPrintings(cards, 'set:plst or set:slz', true);

    const bolt = cards.get('Lightning Bolt')!;
    expect(['plst', 'slz']).toContain(bolt.set); // the printing the filter chose stays seated
    expect(getCardPrice(bolt)).toBe('0.81'); // priced at the fdc printing
    expect(bolt.pricedFromSet).toBe('fdc');
    const tower = cards.get('Command Tower')!;
    expect(tower.set).toBe('slz');
    expect(getCardPrice(tower)).toBe('0.24');
    expect(tower.pricedFromSet).toBe('frc');
  });

  it('leaves a card unpriced when no printing of the name has a price', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const priced = decodeURIComponent(String(url)).includes('usd>0');
      const data = priced ? [] : [makeCard({ name: 'Unreleased Thing', set: 'slz' })];
      return {
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', has_more: false, data }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const cards = new Map([
      ['Unreleased Thing', makeCard({ name: 'Unreleased Thing', set: 'cmm' })],
    ]);

    await upgradeCardPrintings(cards, 'set:slz or set:plst', true);

    expect(getCardPrice(cards.get('Unreleased Thing')!)).toBeNull();
    expect(cards.get('Unreleased Thing')?.pricedFromSet).toBeUndefined();
  });

  it('sends an OR of sets to Scryfall instead of dropping it', async () => {
    const cards = new Map([['Skullclamp', makeCard({ name: 'Skullclamp', set: 'slz' })]]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        object: 'list',
        has_more: false,
        data: [makeCard({ name: 'Skullclamp', set: 'clb' })],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await upgradeCardPrintings(cards, 'set:cmm or set:clb', true);

    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toContain('set:cmm or set:clb');
    expect(cards.get('Skullclamp')?.set).toBe('clb');
  });
});

// Primary, unbatched check — meant to run at the very start of generation
// before any pool work. LIVE-CONFIRMED the batched upgradeCardPrintings check
// above didn't reliably surface a 400 in a live rerun (queued behind a 429
// retry), so this runs independent of any card names or batching.
describe('validateScryfallFilter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws with Scryfall's own message on a 400 (invalid search syntax)", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        json: async () => ({ object: 'error', status: 400, details: "Invalid syntax near '(('." }),
      })
    );

    await expect(validateScryfallFilter('garbage((')).rejects.toThrow(
      /Your Scryfall filter isn't valid: Invalid syntax near/
    );
  });

  it('throws an actionable error on a 404 (the filter matches nothing this deck can use)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' })
    );

    await expect(validateScryfallFilter('t:nonexistenttype', ['R'])).rejects.toThrow(
      /matches no cards this deck can use/
    );
  });

  it('throws when the identity-scoped pool is too small to build from (a VALID but over-narrow query)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ object: 'list', total_cards: 7, has_more: false, data: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    // `garbage((` is a legitimate Scryfall name search (LIVE: 7 cards), not a
    // syntax error, so only the pool-size ceiling can catch it.
    await expect(validateScryfallFilter('garbage((', ['R'])).rejects.toThrow(
      /matches only 7 cards this deck can use/
    );
    const url = String(fetchMock.mock.calls[0][0]);
    expect(decodeURIComponent(url)).toContain('garbage(( f:commander id<=R');
  });

  it('resolves when the scoped pool is large enough', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', total_cards: 512, has_more: true, data: [] }),
      })
    );

    await expect(
      validateScryfallFilter('year<=2012', ['W', 'U', 'B', 'G'])
    ).resolves.toBeUndefined();
  });

  it('does not throw on a network failure — a validation-only request never blocks generation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('NetworkError')));

    await expect(validateScryfallFilter('t:creature')).resolves.toBeUndefined();
  });

  it('is a no-op for an empty query (never calls fetch)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await validateScryfallFilter('   ');

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// E271: `notOnArena` used to reject Command Tower, basics, Impact Tremors,
// etc. under arenaOnly because resolution always picked the CHEAPEST paper
// printing, and that printing often isn't the one on Arena. arenaOnly now
// prefers an Arena-legal printing without disturbing the plain (cheapest
// paper) cache entry for the same name.
describe('getCardByName arenaOnly (E271)', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('re-resolves to an Arena printing when the cheapest paper printing is not on Arena', async () => {
    const name = 'Arena Leak Test Tower';
    const paperCheapest = makeCard({
      id: 'paper-cheapest',
      name,
      layout: 'normal',
      games: ['paper'],
      prices: { usd: '0.25' },
    });
    const arenaPrint = makeCard({
      id: 'arena-print',
      name,
      layout: 'normal',
      games: ['paper', 'arena'],
      prices: { usd: '2.00' },
    });
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: null }) };
      if (url.includes('/cards/search')) {
        if (url.includes('game%3Aarena')) {
          return { ok: true, json: async () => ({ data: [arenaPrint], has_more: false }) };
        }
        return { ok: false, status: 404, statusText: 'Not Found' };
      }
      if (url.includes('/cards/named')) return { ok: true, json: async () => paperCheapest };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardByName(name, true);

    expect(result.id).toBe('arena-print');
    expect(result.games).toContain('arena');
    const searchUrl = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .find((u) => u.includes('/cards/search'));
    expect(searchUrl).toContain('game%3Aarena');
  });

  it('falls back to the plain cheapest-printing query when no Arena printing exists', async () => {
    const name = 'Arena Leak Test Paperonly';
    const paperCheapest = makeCard({
      id: 'paper-cheapest-2',
      name,
      layout: 'normal',
      games: ['paper'],
      prices: { usd: '0.25' },
    });
    const fallbackCheapest = makeCard({
      id: 'fallback-cheapest',
      name,
      layout: 'normal',
      games: ['paper', 'mtgo'],
      prices: { usd: '0.10' },
    });
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: null }) };
      if (url.includes('/cards/search')) {
        // The arena-scoped query 404s (no Arena printing exists at all) —
        // must fall back to the plain query rather than giving up.
        if (url.includes('game%3Aarena')) {
          return { ok: false, status: 404, statusText: 'Not Found' };
        }
        return { ok: true, json: async () => ({ data: [fallbackCheapest], has_more: false }) };
      }
      if (url.includes('/cards/named')) return { ok: true, json: async () => paperCheapest };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardByName(name, true);

    expect(result.id).toBe('fallback-cheapest');
  });

  it('never overwrites the plain (non-arena) cache entry with the Arena-preferred printing', async () => {
    const name = 'Arena Leak Test Cache Isolation';
    const paperCheapest = makeCard({
      id: 'paper-cheapest-3',
      name,
      layout: 'normal',
      games: ['paper'],
      prices: { usd: '0.25' },
    });
    const arenaPrint = makeCard({
      id: 'arena-print-3',
      name,
      layout: 'normal',
      games: ['paper', 'arena'],
      prices: { usd: '2.00' },
    });
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/cards/named'))
        return { ok: true, json: async () => ({ card: null }) };
      if (url.includes('/cards/search')) {
        return { ok: true, json: async () => ({ data: [arenaPrint], has_more: false }) };
      }
      if (url.includes('/cards/named')) return { ok: true, json: async () => paperCheapest };
      return { ok: false, status: 404, statusText: 'Not Found' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const arenaResult = await getCardByName(name, true);
    expect(arenaResult.id).toBe('arena-print-3');

    const callsAfterFirst = fetchMock.mock.calls.length;

    // A plain (non-arena) lookup for the SAME name must still return the
    // cheapest paper printing from cache — not the Arena-preferred one — and
    // must not need another network round-trip (the plain resolve was cached
    // during the first call above).
    const plainResult = await getCardByName(name, false);
    expect(plainResult.id).toBe('paper-cheapest-3');
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);

    // And a second Arena-preferred lookup must be served from the `|arena`
    // cache entry rather than re-issuing the search.
    const arenaResultAgain = await getCardByName(name, true);
    expect(arenaResultAgain.id).toBe('arena-print-3');
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });
});

// The batched resolves ask our own bulk-backed `/api/cards/lookup` before
// Scryfall. A hit there is the card's cheapest paper printing already, so it
// must also stay out of the per-name price-sharpening tail — that tail is the
// per-name `/cards/search` E333 counted 23 of, all 429s, after one cube build.
describe('getCardsByNames / getCardsByIds bulk-first resolve', () => {
  const resolved = makeCard({
    id: 'bulk-batch-hit',
    name: 'Bulk Batch Hit',
    layout: 'normal',
    prices: { usd: null },
  });

  function stubFetch(
    lookup: (body: { names?: string[]; ids?: string[]; currency?: string }) => unknown
  ) {
    const seen = { lookups: 0, collections: 0, searches: 0 };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cards/lookup')) {
          seen.lookups += 1;
          const answer = lookup(JSON.parse(String(init?.body)));
          if (answer instanceof Error) throw answer;
          if (answer instanceof Promise) return answer;
          if (typeof answer === 'function') return { ok: true, json: answer };
          return { ok: true, json: async () => answer };
        }
        if (url.includes('/cards/collection')) {
          seen.collections += 1;
          const body = JSON.parse(String(init?.body)) as {
            identifiers: Array<{ name?: string; id?: string }>;
          };
          return {
            ok: true,
            json: async () => ({
              data: body.identifiers.map(({ name, id }) =>
                makeCard({
                  id: id ?? `live-${name}`,
                  name: name ?? 'Live By Id',
                  layout: 'normal',
                  prices: { usd: '1.00' },
                })
              ),
              not_found: [],
            }),
          };
        }
        if (url.includes('/cards/search')) seen.searches += 1;
        return { ok: false, status: 404, statusText: 'Not Found' };
      })
    );
    return seen;
  }

  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('answers from the bulk lookup, keyed as requested, with no Scryfall traffic at all', async () => {
    const seen = stubFetch(({ names }) => ({ byName: { [names![0]]: resolved }, byId: {} }));

    const progress: Array<[number, number]> = [];
    const result = await getCardsByNames(['bulk batch hit'], (n, total) =>
      progress.push([n, total])
    );

    expect(result.get('bulk batch hit')?.id).toBe('bulk-batch-hit');
    expect(result.get('Bulk Batch Hit')?.id).toBe('bulk-batch-hit');
    expect(seen).toEqual({ lookups: 1, collections: 0, searches: 0 });
    // The caller's progress bar still reaches its total with Scryfall never asked.
    expect(progress.at(-1)).toEqual([1, 1]);
  });

  // E522: the dump picks each name's cheapest printing IN the requested
  // currency, so the request must carry it and the cache must keep USD and EUR
  // answers for one name apart.
  it('sends the currency and caches USD and EUR answers under different keys', async () => {
    const usdCard = makeCard({
      id: 'cur-usd',
      name: 'Currency Probe',
      layout: 'normal',
      prices: { usd: '1.00' },
    });
    const eurCard = makeCard({
      id: 'cur-eur',
      name: 'Currency Probe',
      layout: 'normal',
      prices: { usd: '3.00' },
    });
    const sent: Array<string | undefined> = [];
    const seen = stubFetch((body) => {
      const currency = (body as { currency?: string }).currency;
      sent.push(currency);
      return { byName: { 'Currency Probe': currency === 'eur' ? eurCard : usdCard }, byId: {} };
    });

    const eur = await getCardsByNames(['Currency Probe'], undefined, undefined, {
      currency: 'eur',
    });
    const usd = await getCardsByNames(['Currency Probe'], undefined, undefined, {
      currency: 'usd',
    });
    expect(sent).toEqual(['eur', 'usd']);
    expect(eur.get('Currency Probe')?.id).toBe('cur-eur');
    expect(usd.get('Currency Probe')?.id).toBe('cur-usd');

    // Both are now cached: asking again reaches neither the dump nor Scryfall.
    const eurAgain = await getCardsByNames(['Currency Probe'], undefined, undefined, {
      currency: 'eur',
    });
    const usdAgain = await getCardsByNames(['Currency Probe'], undefined, undefined, {
      currency: 'usd',
    });
    expect(eurAgain.get('Currency Probe')?.id).toBe('cur-eur');
    expect(usdAgain.get('Currency Probe')?.id).toBe('cur-usd');
    expect(seen.lookups).toBe(2);
  });

  it('sends only the names the bulk lookup lacked to Scryfall', async () => {
    const seen = stubFetch(() => ({ byName: { 'Bulk Batch Hit': resolved }, byId: {} }));

    const result = await getCardsByNames(['Bulk Batch Hit', 'Bulk Batch Miss']);

    expect(result.get('Bulk Batch Hit')?.id).toBe('bulk-batch-hit');
    expect(result.get('Bulk Batch Miss')?.id).toBe('live-Bulk Batch Miss');
    expect(seen.collections).toBe(1);
    expect(seen.searches).toBe(0);
  });

  it('falls through to the live batch when the lookup fails', async () => {
    const seen = stubFetch(() => new Error('backend down'));

    const result = await getCardsByNames(['Bulk Batch Fallthrough']);

    expect(result.get('Bulk Batch Fallthrough')?.id).toBe('live-Bulk Batch Fallthrough');
    expect(seen.collections).toBe(1);
  });

  // E1122: the lookup had no timeout, and then one that stopped at the
  // headers, so a stall left every getCardsByNames caller hanging.
  it.each([
    ['its headers never arrive', 'Stalled Headers Card', () => pending({ ok: false })],
    ['its body never arrives', 'Stalled Body Card', () => () => pending({})],
  ])('falls through to Scryfall after 30 s when the lookup stalls: %s', async (_, name, stall) => {
    vi.useFakeTimers();
    try {
      const seen = stubFetch(stall);
      let result: Map<string, ScryfallCard> | undefined;
      void getCardsByNames([name]).then((r) => (result = r));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(seen.collections).toBe(0);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(seen.collections).toBe(1);
      expect(result?.get(name)?.id).toBe(`live-${name}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves ids from the bulk lookup before the collection endpoint', async () => {
    const byIdCard = makeCard({ id: 'bulk-id-hit', name: 'Bulk Id Hit', layout: 'normal' });
    const seen = stubFetch(({ ids }) =>
      ids?.includes('bulk-id-hit') ? { byName: {}, byId: { 'bulk-id-hit': byIdCard } } : {}
    );

    const result = await getCardsByIds(['bulk-id-hit', 'live-id-miss']);

    expect(result.get('bulk-id-hit')?.name).toBe('Bulk Id Hit');
    expect(result.get('live-id-miss')?.name).toBe('Live By Id');
    expect(seen).toEqual({ lookups: 1, collections: 1, searches: 0 });
  });
});

describe('getCardsByNames arenaOnly batch post-process (E271)', () => {
  beforeEach(() => {
    gate.offline = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('re-resolves a batch-returned non-Arena printing through the Arena-preferred search', async () => {
    const name = 'Arena Leak Test Batch Card';
    const batchPrinting = makeCard({
      id: 'batch-non-arena',
      name,
      layout: 'normal',
      games: ['paper'],
      prices: { usd: '0.25' },
    });
    const arenaPrint = makeCard({
      id: 'batch-arena-print',
      name,
      layout: 'normal',
      games: ['paper', 'arena'],
      prices: { usd: '2.00' },
    });
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/cards/collection')) {
          const body = JSON.parse(String(init?.body)) as { identifiers: Array<{ name: string }> };
          return {
            ok: true,
            json: async () => ({
              data: body.identifiers.map(() => batchPrinting),
              not_found: [],
            }),
          };
        }
        if (url.includes('/cards/search') && url.includes('game%3Aarena')) {
          return { ok: true, json: async () => ({ data: [arenaPrint], has_more: false }) };
        }
        return { ok: false, status: 404, statusText: 'Not Found' };
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardsByNames([name], undefined, undefined, { arenaOnly: true });

    expect(result.get(name)?.id).toBe('batch-arena-print');
    expect(result.get(name)?.games).toContain('arena');
  });

  it('re-resolves many non-Arena names in ONE chunked search and keeps the batch printing for a card with no Arena printing', async () => {
    const onArena = 'Chunk Arena Card';
    const paperOnly = 'Chunk Paper Only Card';
    const batchPrinting = (name: string) =>
      makeCard({
        id: `batch-${name}`,
        name,
        layout: 'normal',
        games: ['paper'],
        prices: { usd: '0.25' },
      });
    const arenaPrint = makeCard({
      id: 'chunk-arena-print',
      name: onArena,
      layout: 'normal',
      games: ['paper', 'arena'],
      prices: { usd: '1.00' },
    });
    const searches: string[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/cards/collection')) {
          const body = JSON.parse(String(init?.body)) as { identifiers: Array<{ name: string }> };
          return {
            ok: true,
            json: async () => ({
              data: body.identifiers.map((id) => batchPrinting(id.name)),
              not_found: [],
            }),
          };
        }
        if (url.includes('/cards/search') && url.includes('game%3Aarena')) {
          searches.push(decodeURIComponent(url));
          return { ok: true, json: async () => ({ data: [arenaPrint], has_more: false }) };
        }
        return { ok: false, status: 404, statusText: 'Not Found' };
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getCardsByNames([onArena, paperOnly], undefined, undefined, {
      arenaOnly: true,
    });

    expect(searches).toHaveLength(1);
    expect(searches[0]).toContain(`!"${onArena}" or !"${paperOnly}"`);
    expect(result.get(onArena)?.id).toBe('chunk-arena-print');
    expect(result.get(paperOnly)?.id).toBe(`batch-${paperOnly}`);

    // Both answers are remembered: a second arenaOnly ask is a pure cache hit.
    const again = await getCardsByNames([onArena, paperOnly], undefined, undefined, {
      arenaOnly: true,
    });
    expect(searches).toHaveLength(1);
    expect(again.get(onArena)?.id).toBe('chunk-arena-print');
    expect(again.get(paperOnly)?.id).toBe(`batch-${paperOnly}`);
  });
});

// The strict printing upgrade strips only the set getCardsByNames already
// handled; a negated or OR'd set term must reach Scryfall as written.
describe('stripRequiredSetTerm', () => {
  it.each([
    ['set:cmm', ''],
    ['t:creature set:CLB', 't:creature'],
    ['-set:cmm set:clb is:full-art', '-set:cmm  is:full-art'],
    ['-set:cmm', '-set:cmm'],
    ['f:commander -e:clb', 'f:commander -e:clb'],
    ['set:cmm or set:clb', 'set:cmm or set:clb'],
    ['(set:cmm OR set:clb) t:creature', '(set:cmm OR set:clb) t:creature'],
  ])('%s -> %s', (q, expected) => {
    expect(stripRequiredSetTerm(q)).toBe(expected);
  });
});

// E1004: '-set:cmm' used to read as "restrict to cmm", pinning lands and pools
// to the very set the user excluded; an OR took only its first set.
describe('parseSetFromQuery', () => {
  it.each([
    ['set:cmm', 'cmm'],
    ['t:creature s:CLB', 'clb'],
    ['e:"mh2" r:rare', 'mh2'],
    ['edition:ltr c:g', 'ltr'],
    ['(set:cmm) t:creature', 'cmm'],
    ['-set:cmm set:clb', 'clb'],
    ['set:cmm set:cmm', 'cmm'],
    ['set:cmm (t:creature or t:artifact)', 'cmm'],
  ])('%s restricts to one set: %s', (q, expected) => {
    expect(parseSetFromQuery(q)).toBe(expected);
  });

  it.each([
    '',
    't:creature r:rare',
    '-set:cmm',
    'f:commander -set:cmm -e:clb',
    'not set:cmm',
    '-(set:cmm or set:clb)',
    'set:cmm or set:clb',
    '(set:cmm OR set:clb) t:creature',
    'set:cmm set:clb',
    't:creature or set:cmm',
  ])('%s names no single required set', (q) => {
    expect(parseSetFromQuery(q)).toBeUndefined();
  });
});

// E1150: PDH rarity counts paper and MTGO printings, Arena excluded, and any
// printing counts, not just the one a card search happens to return. The
// offline finder is covered over a real catalog in commanderFinder.offline.test.ts.
describe('Pauper Commander commander search', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const { cards: fixture } = JSON.parse(
    readFileSync(resolve(here, '../../../lib/deck/__fixtures__/pdh-rarity.fixture.json'), 'utf8')
  ) as { cards: ScryfallCard[] };
  const at = (name: string, set: string) =>
    fixture.find((c) => c.name === name && c.set === set) as ScryfallCard;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks Scryfall for an uncommon printing in paper or on MTGO, on every live path', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ...at('Fynn, the Fangbearer', 'fdn'), data: [], has_more: false }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await searchCommanderFinder('', { pdh: true });
    await searchPdhCommanders('fynn');
    await getRandomPdhCommander(['G']);

    const urls = fetchMock.mock.calls.map((c) => decodeURIComponent(String(c[0])));
    expect(urls).toHaveLength(3);
    for (const url of urls) expect(url).toContain('r:uncommon (game:paper or game:mtgo)');
  });
});

describe('getCardsByNames asked in another casing', () => {
  afterEach(() => vi.unstubAllGlobals());

  // The lift pools hand over lowercase names. Scryfall answers in its own
  // casing, so each one read as not found and was searched for on its own.
  it('resolves them from the batch, with no search per name', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/api/cards/lookup')) return new Response('{"byName":{},"byId":{}}');
        return new Response(
          JSON.stringify({
            data: [makeCard({ id: 'bs', name: 'Barbed Servitor', prices: { usd: '1' } })],
            not_found: [],
          })
        );
      })
    );
    const found = await getCardsByNames(['barbed servitor'], undefined, undefined, {
      priceTail: false,
    });
    expect(found.get('barbed servitor')?.name).toBe('Barbed Servitor');
    expect(urls.filter((u) => u.includes('/cards/search'))).toEqual([]);
  });
});

describe('getBanList asked by several hooks at once', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A deck page asked five times before the first answer: five searches, each
  // holding a 500 ms slot ahead of the deck analysis.
  it('sends one search', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [{ name: 'Channel' }], has_more: false }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const lists = await Promise.all([1, 2, 3, 4, 5].map(() => getBanList('standard')));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lists[4]).toEqual(['Channel']);
  });
});

describe('getBanList when the search fails', () => {
  afterEach(() => vi.unstubAllGlobals());

  // The empty list was kept for an hour, so every caller saw no bans.
  it('does not keep the failure as the answer', async () => {
    let down = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        down
          ? new Response('{}', { status: 500 })
          : new Response(JSON.stringify({ data: [{ name: 'Channel' }], has_more: false }))
      )
    );
    expect(await getBanList('legacy')).toEqual([]);
    down = false;
    expect(await getBanList('legacy')).toEqual(['Channel']);
  });
});
