// The whole analysis over a real parsed page: a high-lift card in the deck is
// played (never a cut), and one taken out is suggested back. Grand Arbiter's
// Thalia, in 43% of its decks, was offered as a cut "Played in 0% of decklists".
import { describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';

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
    prices: {},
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
  const filler = Array.from({ length: 12 }, (_, i) => row(`Staple ${i}`, 70 - i));
  return {
    ...real,
    fetchCardLiftPool: vi.fn(async () => []),
    fetchCommanderData: vi.fn(async () =>
      real.parseEdhrecResponse(
        {
          num_decks_avg: 1000,
          container: {
            json_dict: {
              cardlists: [
                {
                  tag: 'highliftcards',
                  cardviews: [row('Held Highlift', 36), row('Removed Highlift', 75)],
                },
                { tag: 'creatures', cardviews: filler },
              ],
            },
          },
        } as never,
        'gaa'
      )
    ),
  };
});
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>();
  return {
    ...real,
    getGameChangerNames: vi.fn(async () => new Set<string>()),
    searchCards: vi.fn(async () => ({ data: [] })),
    getCardsByNames: vi.fn(async (names: string[]) => new Map(names.map((n) => [n, creature(n)]))),
  };
});
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  loadTaggerData: vi.fn(async () => true),
}));
vi.mock('@/deck-builder/services/cardFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/cardFacts')>()),
  loadCardFacts: vi.fn(async () => true),
}));

import { analyzeCommanderDeck } from './commanderDeckAnalysis';

describe('analyzeCommanderDeck over high-lift cards', () => {
  it('rates the one in the deck and suggests the one taken out', async () => {
    const cards = [creature('Held Highlift'), creature('Nobody Plays This')];
    const result = await analyzeCommanderDeck({
      commander: creature('Grand Arbiter Augustin IV', {
        type_line: 'Legendary Creature — Human Advisor',
      }),
      cards,
      deckSize: 99,
      colorIdentity: ['W'],
    });

    expect(result?.cardInclusionMap).toEqual({ 'Held Highlift': 36, 'Nobody Plays This': 0 });
    const flagged = (result?.misfits ?? []).map((m) => m.name);
    const removals = (result?.optimizeSwaps?.removals ?? []).map((r) => r.name);
    expect(flagged).not.toContain('Held Highlift');
    expect(removals).not.toContain('Held Highlift');
    expect(flagged).toContain('Nobody Plays This');
    expect(result?.gapAnalysis?.[0]).toMatchObject({ name: 'Removed Highlift', inclusion: 75 });
    expect(JSON.stringify(result)).not.toContain('Played in 0%');
  });
});
