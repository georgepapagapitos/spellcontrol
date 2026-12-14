import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCardByName: vi.fn(async (name: string) => ({ name })),
  getCardsByNames: vi.fn(async (names: string[]) => new Map(names.map((n) => [n, { name: n }]))),
}));
vi.mock('@/deck-builder/services/edhrec/client', () => {
  const page = (names: string[]) => ({
    cardlists: { allNonLand: names.map((name) => ({ name })), lands: [{ name: 'Command Tower' }] },
  });
  return {
    fetchCommanderData: vi.fn(async () => page(['Sol Ring', 'Goblin Bombardment'])),
    fetchCommanderThemeData: vi.fn(async (_c: string, slug: string) => {
      if (slug === 'missing') throw new Error('404');
      return page(['Goblin Matron']);
    }),
    fetchPartnerCommanderData: vi.fn(async () => page(['Tymna Card'])),
    fetchPartnerThemeData: vi.fn(async () => page(['Pair Theme Card'])),
    fetchCommanderCombos: vi.fn(async () => []),
  };
});
vi.mock('./deckGeneration/themeFidelityData', () => ({ loadThemePages: vi.fn(async () => []) }));

const { warmRow } = await import('./liveGenWarm');
const edhrec = await import('@/deck-builder/services/edhrec/client');
const scryfall = await import('@/deck-builder/services/scryfall/client');

describe('warmRow', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads every budget and bracket variant of the base and theme pages, then their cards', async () => {
    const r = await warmRow({
      commanderName: 'Krenko, Mob Boss',
      themes: [
        { name: 'Goblins', slug: 'goblins' },
        { name: 'Gone', slug: 'missing' },
      ],
      overrides: { targetBracket: 3, deckBudget: 50, mustIncludeCards: ['Lightning Bolt'] },
    });
    // budgets {none, 'budget'} x brackets {none, 3} x (base + two themes)
    expect(r.pages + r.pageFailures).toBe(12);
    expect(r.pageFailures).toBe(4);
    expect(vi.mocked(edhrec.fetchCommanderData)).toHaveBeenCalledWith(
      'Krenko, Mob Boss',
      'budget',
      3
    );
    const names = vi.mocked(scryfall.getCardsByNames).mock.calls[0][0];
    expect(new Set(names)).toEqual(
      new Set([
        'Lightning Bolt',
        'Sol Ring',
        'Goblin Bombardment',
        'Goblin Matron',
        'Command Tower',
      ])
    );
    expect(r.cards).toBe(5);
    expect(r.resolved).toBe(5);
  });

  it('reads the pair pages for a partner row', async () => {
    await warmRow({
      commanderName: 'Thrasios, Triton Hero',
      partnerName: 'Tymna the Weaver',
      themes: [{ name: 'Combo', slug: 'combo' }],
      overrides: {},
    });
    expect(vi.mocked(edhrec.fetchPartnerCommanderData)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edhrec.fetchPartnerThemeData)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edhrec.fetchCommanderData)).not.toHaveBeenCalled();
    expect(vi.mocked(edhrec.fetchCommanderCombos)).toHaveBeenCalledTimes(2);
  });

  it('reads no EDHREC page for PDH, which builds from Scryfall searches', async () => {
    const r = await warmRow({
      commanderName: 'Murmuring Mystic',
      themes: [],
      overrides: { mtgFormat: 'paupercommander', bannedCards: ['Island'] },
    });
    expect(r).toEqual({ pages: 0, pageFailures: 0, cards: 1, resolved: 1 });
    expect(vi.mocked(edhrec.fetchCommanderData)).not.toHaveBeenCalled();
  });
});
