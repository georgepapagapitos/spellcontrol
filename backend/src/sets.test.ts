import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** A new process: fresh module state, same SQLite file. */
async function freshModule() {
  closeCache?.();
  vi.resetModules();
  closeCache = (await import('./scryfall-cache')).closeScryfallCache;
  return import('./sets');
}

let closeCache: (() => void) | undefined;
let dir: string;

beforeEach(() => {
  vi.restoreAllMocks();
  dir = mkdtempSync(path.join(tmpdir(), 'sets-'));
  process.env.DB_PATH = path.join(dir, 'scryfall-cache.db');
});

afterEach(() => {
  vi.useRealTimers();
  closeCache?.();
  delete process.env.DB_PATH;
  rmSync(dir, { recursive: true, force: true });
});

const DAY_MS = 24 * 60 * 60 * 1000;

function setsResponse(...codes: string[]) {
  return new Response(
    JSON.stringify({
      object: 'list',
      data: codes.map((code) => ({ code, name: code, icon_svg_uri: `${code}.svg` })),
    }),
    { status: 200 }
  );
}

function deferred() {
  let resolve!: (v: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('getSetMap', () => {
  it('returns an upper-cased, normalized map keyed by set code', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              code: 'cmr',
              name: 'Commander Legends',
              icon_svg_uri: 'a.svg',
              released_at: '2020-11-20',
              card_count: 361,
            },
            {
              code: 'rna',
              name: 'Ravnica Allegiance',
              icon_svg_uri: 'b.svg',
              released_at: '2019-01-25',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const { getSetMap } = await freshModule();
    const map = await getSetMap();
    expect(map.CMR.name).toBe('Commander Legends');
    expect(map.CMR.iconSvgUri).toBe('a.svg');
    expect(map.CMR.releasedAt).toBe('2020-11-20');
    expect(map.CMR.cardCount).toBe(361);
    expect(map.RNA.code).toBe('RNA');
    expect(map.RNA.cardCount).toBe(0);
  });

  it('caches the response across calls within the TTL', async () => {
    const outside = vi.spyOn(global, 'fetch').mockResolvedValue(setsResponse('cmr'));
    const { getSetMap } = await freshModule();
    await getSetMap();
    await getSetMap();
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it('shares one request between callers, cold and stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = deferred();
    const second = deferred();
    const outside = vi
      .spyOn(global, 'fetch')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { getSetMap } = await freshModule();
    const cold = [getSetMap(), getSetMap()];
    first.resolve(setsResponse('old'));
    await Promise.all(cold);
    expect(outside).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + DAY_MS);
    await getSetMap();
    await getSetMap();
    expect(outside).toHaveBeenCalledTimes(2);
    second.resolve(setsResponse('new'));
    await vi.waitFor(async () => expect(await getSetMap()).toHaveProperty('NEW'));
  });

  it('serves the old list at once while Scryfall is slow', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outside = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(setsResponse('old'))
      .mockReturnValueOnce(new Promise<Response>(() => {}));
    const { getSetMap } = await freshModule();
    await getSetMap();
    vi.setSystemTime(Date.now() + DAY_MS);
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it('keeps the old list through an outage, backs off, then recovers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outside = vi.spyOn(global, 'fetch').mockResolvedValueOnce(setsResponse('old'));
    const { getSetMap } = await freshModule();
    await getSetMap();
    vi.setSystemTime(Date.now() + DAY_MS);

    outside.mockRejectedValue(new TypeError('unreachable'));
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
    await new Promise((r) => setImmediate(r));
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
    expect(outside).toHaveBeenCalledTimes(2);

    outside.mockResolvedValue(setsResponse('new'));
    vi.setSystemTime(Date.now() + 60_000);
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
    await vi.waitFor(async () => expect(await getSetMap()).toHaveProperty('NEW'));
  });

  it('serves the stored list after a restart, however old, during an outage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outside = vi.spyOn(global, 'fetch').mockResolvedValueOnce(setsResponse('old'));
    await (await freshModule()).getSetMap();
    vi.setSystemTime(Date.now() + 30 * DAY_MS);

    outside.mockRejectedValue(new TypeError('unreachable'));
    const { getSetMap } = await freshModule();
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
  });

  it('fails at once inside the retry wait when no list was ever loaded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outside = vi.spyOn(global, 'fetch').mockResolvedValue(new Response('', { status: 500 }));
    const { getSetMap } = await freshModule();
    await expect(getSetMap()).rejects.toThrow(/HTTP 500/);
    await expect(getSetMap()).rejects.toThrow(/unavailable/);
    expect(outside).toHaveBeenCalledTimes(1);

    outside.mockResolvedValue(setsResponse('new'));
    vi.setSystemTime(Date.now() + 60_000);
    await expect(getSetMap()).resolves.toHaveProperty('NEW');
  });

  it('gives up on a cold wait, and keeps the late answer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const slow = deferred();
    const outside = vi.spyOn(global, 'fetch').mockReturnValue(slow.promise);
    const { getSetMap } = await freshModule();
    const waiting = expect(getSetMap()).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(3_000);
    await waiting;

    slow.resolve(setsResponse('late'));
    await vi.advanceTimersByTimeAsync(0);
    await expect(getSetMap()).resolves.toHaveProperty('LATE');
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it('never replaces a good list with an empty one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outside = vi.spyOn(global, 'fetch').mockResolvedValueOnce(setsResponse('old'));
    const { getSetMap } = await freshModule();
    await getSetMap();
    vi.setSystemTime(Date.now() + DAY_MS);
    outside.mockResolvedValue(setsResponse());
    await getSetMap();
    await new Promise((r) => setImmediate(r));
    await expect(getSetMap()).resolves.toHaveProperty('OLD');
  });
});

function searchPage(cards: unknown[], nextPage?: string) {
  return new Response(
    JSON.stringify({ data: cards, has_more: Boolean(nextPage), next_page: nextPage }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

const RAW_CARD = {
  id: 'abc',
  oracle_id: 'o-abc',
  name: 'Lightning Bolt',
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
  rarity: 'common',
  cmc: 1,
  type_line: 'Instant',
  mana_cost: '{R}',
  finishes: ['nonfoil'],
  prices: { usd: '100.00', usd_foil: null, usd_etched: null, eur: '90.00' },
  image_uris: { small: 's.jpg', normal: 'n.jpg', large: 'l.jpg', png: 'p.png' },
  object: 'card',
  booster: true,
  games: ['paper'],
};

describe('getSetCards', () => {
  it('follows next_page and trims cards to the projected fields', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(searchPage([RAW_CARD], 'https://api.scryfall.com/page2'))
      .mockResolvedValueOnce(
        searchPage([{ ...RAW_CARD, id: 'def', collector_number: '162', name: 'Other' }])
      );
    const { getSetCards } = await freshModule();
    const cards = await getSetCards('LEA');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][0]).toBe('https://api.scryfall.com/page2');
    expect(cards).toHaveLength(2);
    expect(cards[0].name).toBe('Lightning Bolt');
    expect(cards[0].collector_number).toBe('161');
    // Trimmed: passthrough Scryfall noise fields are dropped.
    expect(cards[0]).not.toHaveProperty('object');
    expect(cards[0]).not.toHaveProperty('booster');
    expect(cards[0].image_uris).toEqual({ small: 's.jpg', normal: 'n.jpg', large: 'l.jpg' });
    expect(cards[0].prices).toEqual({ usd: '100.00', usd_foil: null, usd_etched: null });
  });

  it('requests every printing and variation of the set', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(searchPage([RAW_CARD]));
    const { getSetCards } = await freshModule();
    await getSetCards('lea');
    const url = String(fetchSpy.mock.calls[0][0]);
    expect(url).toContain('q=e%3Alea');
    expect(url).toContain('unique=prints');
    expect(url).toContain('include_extras=true');
    expect(url).toContain('include_variations=true');
  });

  it('caches per set code within the TTL', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(searchPage([RAW_CARD]));
    const { getSetCards } = await freshModule();
    await getSetCards('lea');
    await getSetCards('LEA');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('throws SetNotFoundError on a 404 (unknown set)', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('not found', { status: 404 }));
    const { getSetCards, SetNotFoundError } = await freshModule();
    await expect(getSetCards('zzz')).rejects.toBeInstanceOf(SetNotFoundError);
  });

  it('throws and clears in-flight on a non-OK response', async () => {
    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('nope', { status: 500 }))
      .mockResolvedValueOnce(searchPage([RAW_CARD]));
    const { getSetCards } = await freshModule();
    await expect(getSetCards('lea')).rejects.toThrow(/HTTP 500/);
    // The failed attempt must not poison the cache — a retry refetches.
    const cards = await getSetCards('lea');
    expect(cards).toHaveLength(1);
  });
});

describe('getSetCards image keys', () => {
  it('keeps the WebP keys and fills the legacy ones when only the WebP keys arrive', async () => {
    const webp = (seg: string) => `https://cards.scryfall.io/${seg}/front/a/b/abc.webp?1`;
    vi.spyOn(global, 'fetch').mockResolvedValue(
      searchPage([
        {
          ...RAW_CARD,
          image_uris: { thumb: webp('thumb'), grid: webp('grid'), display: webp('display') },
        },
      ])
    );
    const { getSetCards } = await freshModule();
    const [card] = await getSetCards('lea');
    expect(card.image_uris).toEqual({
      small: webp('thumb'),
      normal: webp('grid'),
      large: webp('display'),
      thumb: webp('thumb'),
      grid: webp('grid'),
      display: webp('display'),
    });
  });
});
