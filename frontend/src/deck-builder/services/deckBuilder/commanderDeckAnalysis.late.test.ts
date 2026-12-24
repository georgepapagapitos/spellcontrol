// A card lookup that outran the analysis' 12 s budget kept running, and later
// wrote prices into (and spliced rows out of) the result already saved on the
// deck: a throw on frozen rows, and a silent change to a stored deck otherwise.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';

/** Releases every held card lookup. */
const late = vi.hoisted(() => ({ release: [] as Array<() => void> }));

const creature = (name: string, over: Partial<ScryfallCard> = {}): ScryfallCard =>
  ({
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    mana_cost: '{1}{W}',
    type_line: 'Creature — Human Soldier',
    oracle_text: '',
    color_identity: ['W'],
    colors: ['W'],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
    ...over,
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
          container: {
            json_dict: {
              cardlists: [{ tag: 'creatures', cardviews: [row('Sweeper', 90), ...staples] }],
            },
          },
        } as never,
        'boss'
      )
    ),
  };
});
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getGameChangerNames: vi.fn(async () => new Set<string>()),
  searchCards: vi.fn(async () => ({ data: [] })),
  // Slow: answers only when the test says so. "Staple 0" turns out banned.
  getCardsByNames: vi.fn(
    (names: string[]) =>
      new Promise((resolve) => {
        late.release.push(() =>
          resolve(
            new Map(
              names.map((n) => [
                n,
                creature(n, n === 'Staple 0' ? { legalities: { commander: 'banned' } } : {}),
              ])
            )
          )
        );
      })
  ),
}));
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  loadTaggerData: vi.fn(async () => true),
  getCardRole: (name: string) => (name === 'Sweeper' ? 'boardwipe' : null),
  isOneSidedWipe: () => false,
}));
vi.mock('@/deck-builder/services/cardFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/cardFacts')>()),
  loadCardFacts: vi.fn(async () => true),
}));

import { analyzeCommanderDeck } from './commanderDeckAnalysis';

const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
};

afterEach(() => vi.useRealTimers());

describe('analyzeCommanderDeck with a card lookup slower than its budget', () => {
  it('never touches the result it has already returned', async () => {
    vi.useFakeTimers();
    let result: Awaited<ReturnType<typeof analyzeCommanderDeck>> | undefined;
    const run = analyzeCommanderDeck({
      commander: creature('Boss', { type_line: 'Legendary Creature — Human' }),
      cards: Array.from({ length: 40 }, (_, i) => creature(`Body ${i}`)),
      deckSize: 99,
      colorIdentity: ['W'],
    }).then((r) => (result = r));
    for (let i = 0; i < 40 && !result; i++) await vi.advanceTimersByTimeAsync(1000);
    await run;

    expect(result?.gapAnalysis?.length).toBeGreaterThan(0);
    // The deck store freezes what it holds.
    const published = frozen(result!);
    const before = JSON.stringify(published);
    expect(late.release.length).toBeGreaterThan(0);
    late.release.forEach((release) => release());
    await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.stringify(published)).toBe(before);
  });

  it('leaves an unfrozen result as it was too', async () => {
    vi.useFakeTimers();
    late.release.length = 0;
    let result: Awaited<ReturnType<typeof analyzeCommanderDeck>> | undefined;
    const run = analyzeCommanderDeck({
      commander: creature('Boss', { type_line: 'Legendary Creature — Human' }),
      cards: Array.from({ length: 40 }, (_, i) => creature(`Body ${i}`)),
      deckSize: 99,
      colorIdentity: ['W'],
    }).then((r) => (result = r));
    for (let i = 0; i < 40 && !result; i++) await vi.advanceTimersByTimeAsync(1000);
    await run;

    const before = JSON.stringify(result);
    late.release.forEach((release) => release());
    await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.stringify(result)).toBe(before);
  });
});
