// A lookup cut off by the 12 s budget, or left unanswered, marks the result
// partial so it is never saved as a finished analysis.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pending } from '@/test/pending';
import type { ScryfallCard } from '@/deck-builder/types';

const mode = vi.hoisted(() => ({
  staples: 12,
  /** Names from this index on cost $1, the ones before it $40. */
  cheapFrom: 0,
  lookup: 'quick' as 'quick' | 'slow' | 'unanswered',
  search: 'quick' as 'quick' | 'failing' | 'slow',
}));

const creature = (name: string): ScryfallCard =>
  ({
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    mana_cost: '{1}{W}',
    type_line: 'Creature — Human Soldier',
    oracle_text: 'Whenever you gain life, draw a card.',
    color_identity: ['W'],
    colors: ['W'],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
  }) as ScryfallCard;

vi.mock('@/deck-builder/services/edhrec/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/deck-builder/services/edhrec/client')>();
  const row = (name: string, decks: number) => ({
    name,
    sanitized: name,
    num_decks: decks,
    potential_decks: 100,
    lift: 3,
  });
  return {
    ...real,
    fetchCardLiftPool: vi.fn(async () => []),
    fetchCommanderData: vi.fn(async () => {
      const staples = Array.from({ length: mode.staples }, (_, i) =>
        row(`Staple ${i}`, 90 - i / 10)
      );
      return real.parseEdhrecResponse(
        {
          num_decks_avg: 1000,
          container: { json_dict: { cardlists: [{ tag: 'creatures', cardviews: staples }] } },
        } as never,
        'boss'
      );
    }),
  };
});
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getGameChangerNames: vi.fn(async () => new Set<string>()),
  searchCards: vi.fn(async () => {
    if (mode.search === 'failing') throw new Error('Scryfall is down');
    if (mode.search === 'slow') await pending(null);
    return { data: [] };
  }),
  getCardsByNames: vi.fn(
    async (names: string[], _p: unknown, _s: unknown, opts?: { onUnanswered?: () => void }) => {
      if (mode.lookup === 'slow') await pending(null);
      if (mode.lookup === 'unanswered') {
        opts?.onUnanswered?.();
        return new Map();
      }
      return new Map(
        names.map((n) => [
          n,
          {
            ...creature(n),
            prices: { usd: Number(n.split(' ')[1]) < mode.cheapFrom ? '40.00' : '1.00' },
          },
        ])
      );
    }
  ),
}));
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  loadTaggerData: vi.fn(async () => true),
}));
vi.mock('@/deck-builder/services/cardFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/cardFacts')>()),
  loadCardFacts: vi.fn(async () => true),
}));

import { analyzeCommanderDeck } from './commanderDeckAnalysis';

async function analyze(extra: Partial<Parameters<typeof analyzeCommanderDeck>[0]> = {}) {
  vi.useFakeTimers();
  let result: Awaited<ReturnType<typeof analyzeCommanderDeck>> | undefined;
  const run = analyzeCommanderDeck({
    commander: { ...creature('Boss'), type_line: 'Legendary Creature — Human' },
    cards: Array.from({ length: 40 }, (_, i) => creature(`Body ${i}`)),
    deckSize: 99,
    colorIdentity: ['W'],
    ...extra,
  }).then((r) => (result = r));
  for (let i = 0; i < 40 && !result; i++) await vi.advanceTimersByTimeAsync(1000);
  await run;
  return result!;
}

afterEach(() => {
  vi.useRealTimers();
  mode.lookup = 'quick';
  mode.search = 'quick';
  mode.staples = 12;
  mode.cheapFrom = 0;
});

describe('analyzeCommanderDeck: a result whose lookups did not finish', () => {
  it('is not marked when every lookup answers', async () => {
    expect((await analyze()).partial).toBeUndefined();
  });

  it.each([
    ['the budget cuts a lookup off', 'slow', 'quick'],
    ['a lookup goes unanswered', 'unanswered', 'quick'],
    ['a card search fails', 'quick', 'failing'],
  ] as const)('is marked when %s', async (_label, lookup, search) => {
    mode.lookup = lookup;
    mode.search = search;
    expect((await analyze()).partial).toBe(true);
  });
});

describe('analyzeCommanderDeck: what is asked for first', () => {
  // The oracle searches are one request per engine need. Prices came after
  // them, so on a cold load the budget ran out before a single card had one.
  it('prices the suggested cards even when the card searches run out the budget', async () => {
    mode.search = 'slow';
    const result = await analyze();
    expect(result.partial).toBe(true);
    expect(result.gapAnalysis?.length).toBeGreaterThan(0);
    expect(result.gapAnalysis?.every((g) => g.price === '1.00')).toBe(true);
  });
});

// The 30 "cards to consider" are cut after pricing, so 30 that fit stay 30.
describe('analyzeCommanderDeck under a price cap', () => {
  const fits = (g: { price?: string | null }) => g.price != null && Number(g.price) <= 5;

  it('prices past the first chunk until 30 fit, and counts no forbidden gap', async () => {
    mode.staples = 220;
    mode.cheapFrom = 110;
    const result = await analyze({ gapFit: () => true, pricedGapFit: fits });
    expect(result.gapAnalysis).toHaveLength(30);
    expect(result.gapAnalysis!.every(fits)).toBe(true);
    expect(result.gapAnalysis![0].name).toBe('Staple 110');
    expect(result.partial).toBeUndefined();
    const plain = await analyze({ gapFit: () => true });
    expect(result.planScore?.subscores.cardFit.value).toBe(
      plain.planScore?.subscores.cardFit.value
    );
  });

  it('keeps no more than 30 rows when pricing is cut off', async () => {
    mode.staples = 220;
    mode.lookup = 'slow';
    const result = await analyze({ gapFit: () => true, pricedGapFit: fits });
    expect(result.gapAnalysis).toHaveLength(30);
    expect(result.partial).toBe(true);
  });
});
