// A lookup cut off by the 12 s budget, or left unanswered, marks the result
// partial so it is never saved as a finished analysis.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pending } from '@/test/pending';
import type { ScryfallCard } from '@/deck-builder/types';

const mode = vi.hoisted(() => ({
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
  const staples = Array.from({ length: 12 }, (_, i) => row(`Staple ${i}`, 70 - i));
  return {
    ...real,
    fetchCardLiftPool: vi.fn(async () => []),
    fetchCommanderData: vi.fn(async () =>
      real.parseEdhrecResponse(
        {
          num_decks_avg: 1000,
          container: { json_dict: { cardlists: [{ tag: 'creatures', cardviews: staples }] } },
        } as never,
        'boss'
      )
    ),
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
      return new Map(names.map((n) => [n, creature(n)]));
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

async function analyze() {
  vi.useFakeTimers();
  let result: Awaited<ReturnType<typeof analyzeCommanderDeck>> | undefined;
  const run = analyzeCommanderDeck({
    commander: { ...creature('Boss'), type_line: 'Legendary Creature — Human' },
    cards: Array.from({ length: 40 }, (_, i) => creature(`Body ${i}`)),
    deckSize: 99,
    colorIdentity: ['W'],
  }).then((r) => (result = r));
  for (let i = 0; i < 40 && !result; i++) await vi.advanceTimersByTimeAsync(1000);
  await run;
  return result!;
}

afterEach(() => {
  vi.useRealTimers();
  mode.lookup = 'quick';
  mode.search = 'quick';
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
