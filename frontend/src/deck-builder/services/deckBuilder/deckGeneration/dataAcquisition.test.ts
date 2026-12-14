import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EDHRECCommanderData, ScryfallCard } from '@/deck-builder/types';

const fetchCommanderCombosRawMock = vi.fn();
const fetchCommanderDataMock = vi.fn();
const fetchCommanderThemeDataMock = vi.fn();
vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderCombosRaw: (...args: unknown[]) => fetchCommanderCombosRawMock(...args),
  fetchCommanderData: (...args: unknown[]) => fetchCommanderDataMock(...args),
  fetchCommanderThemeData: (...args: unknown[]) => fetchCommanderThemeDataMock(...args),
}));

const prefetchBasicLandsMock = vi.fn(async () => undefined);
const getGameChangerNamesMock = vi.fn(async () => new Set<string>());
vi.mock('@/deck-builder/services/scryfall/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/scryfall/client')>()),
  prefetchBasicLands: () => prefetchBasicLandsMock(),
  getGameChangerNames: () => getGameChangerNamesMock(),
}));

const loadTaggerDataMock = vi.fn(async () => ({}));
const hasTaggerDataMock = vi.fn(() => true);
vi.mock('@/deck-builder/services/tagger/client', () => ({
  loadTaggerData: () => loadTaggerDataMock(),
  hasTaggerData: () => hasTaggerDataMock(),
  // No-op defaults so bracketEstimator.ts's wrapped calls (used by the
  // enrichment + estimateBracket integration tests below) don't blow up on
  // an unmocked export — every signal in those tests comes from the explicit
  // combos/gameChangerNames passed in, not from tag data.
  hasTag: () => false,
  getCardRole: () => null,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
}));

const offlineCombosCachedMock = vi.fn();
const offlineGetCombosByIdsMock = vi.fn();
vi.mock('@/lib/offline', () => ({
  offlineCombosCached: () => offlineCombosCachedMock(),
  offlineGetCombosByIds: (...args: unknown[]) => offlineGetCombosByIdsMock(...args),
}));

const loadCardSimilarMock = vi.fn(async () => ({}));
const hasCardSimilarMock = vi.fn(() => true);
vi.mock('../cardSimilar', () => ({
  loadCardSimilar: () => loadCardSimilarMock(),
  hasCardSimilar: () => hasCardSimilarMock(),
}));

const buildAlternatePoolMock = vi.fn();
vi.mock('../phaseAlternatePool', () => ({
  buildAlternatePool: (...args: unknown[]) => buildAlternatePoolMock(...args),
}));

import {
  acquireCommanderDataPhase,
  acquireCardPoolPhase,
  populateGenerationCachePhase,
  clearGenerationCache,
  thinOwnedPoolCount,
} from './dataAcquisition';
import { detectCombosPhase } from './phaseDetectCombos';
import { estimateBracket } from '../bracketEstimator';
import type { GenerationState } from './state';
import type { EDHRECCombo } from '@/deck-builder/types';
import type { OfflineCombo } from '@/lib/offline/types';

function scryfallCard(name: string): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Legendary Creature',
    color_identity: ['U'],
    keywords: [],
    rarity: 'mythic',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  } as ScryfallCard;
}

// EDHREC always returns bracketTag: null (client.ts hard-codes it) — its
// comboId is verbatim the Commander Spellbook variant id, which is what the
// enrichment below looks up.
function edhrecCombo(comboId: string, cardNames: string[]): EDHRECCombo {
  return {
    comboId,
    cards: cardNames.map((name) => ({ name, id: name })),
    results: ['Win the game'],
    deckCount: 500,
    rank: 1,
    bracket: null,
    bracketTag: null,
    prereqCount: 0,
    cardCount: cardNames.length,
    href: null,
  };
}

function offlineComboRow(id: string, bracketTag: string | null, cardCount = 2): OfflineCombo {
  return {
    id,
    identity: 'C',
    produces: ['Win the game'],
    prerequisites: null,
    description: null,
    manaNeeded: null,
    popularity: 500,
    legalities: { commander: 'legal' },
    cardCount,
    bracket: null,
    bracketTag,
    cards: [],
  };
}

function edhrecData(): EDHRECCommanderData {
  return {
    themes: [],
    stats: {
      avgPrice: 0,
      numDecks: 100,
      deckSize: 81,
      manaCurve: {},
      typeDistribution: {
        creature: 0,
        instant: 0,
        sorcery: 0,
        artifact: 0,
        enchantment: 0,
        land: 0,
        planeswalker: 0,
        battle: 0,
      },
      landDistribution: { basic: 0, nonbasic: 0, total: 0 },
    },
    cardlists: {
      creatures: [],
      instants: [],
      sorceries: [],
      artifacts: [],
      enchantments: [],
      planeswalkers: [],
      lands: [],
      allNonLand: [],
    },
    similarCommanders: [],
  };
}

const PREFETCH = {
  combos: [],
  gameChangerNames: new Set<string>(),
  combosFetchFailed: false,
};

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Test Commander');
  return {
    context: {
      commander,
      partnerCommander: null,
      colorIdentity: ['U'],
      customization: {
        generationMode: 'edhrec',
        mustIncludeCards: [],
        tempMustIncludeCards: [],
      } as unknown as GenerationState['context']['customization'],
      selectedThemes: [],
    },
    cfg: {
      format: 99,
      mtgFormat: 'commander',
      maxCardPrice: null,
      budgetOption: undefined,
      targetBracket: undefined,
      maxRarity: null,
      maxCmc: null,
      arenaOnly: false,
      scryfallQuery: '',
      preferredSet: undefined,
      maxGameChangers: Infinity,
      deckBudget: null,
      currency: 'USD',
      ignoreOwnedBudget: false,
      ignoreOwnedRarity: false,
      collectionStrategy: 'full',
      collectionOwnedPercent: 75,
      comboCountSetting: 0,
      selectedThemesWithSlugs: [],
      brewLevel: 0.5,
    },
    usedNames: new Set<string>(),
    bannedCards: new Set<string>(),
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [],
      utility: [],
    },
    currentCurveCounts: {},
    currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
    currentSubtypeCounts: {},
    staticComboBoosts: new Map(),
    comboCardNames: new Set(),
    comboCards: new Map(),
    gameChangerCount: { value: 0 },
    mustIncludeNames: [],
    mustIncludeSources: new Map(),
    saltIndex: new Map(),
    liftSeedPools: new Map(),
    liftSeedsTried: new Set(),
    gameChangerNames: new Set<string>(),
    combos: [],
    edhrecData: null,
    dataSource: 'base',
    themeOverlapCounts: new Map(),
    roleTargets: null,
    roleTargetBreakdown: undefined,
    detectedArchetype: undefined,
    resolvedPacing: 'balanced',
    detectedPacing: 'balanced',
    swapCandidates: undefined,
    detectedCombos: undefined,
    gapAnalysis: undefined,
    deckScore: undefined,
    cardInclusionMap: undefined,
    cardRelevancyMap: undefined,
    stats: undefined,
    representativeStats: undefined,
    usedThemes: undefined,
    ...overrides,
  } as GenerationState;
}

describe('acquireCommanderDataPhase', () => {
  beforeEach(() => {
    clearGenerationCache();
    vi.clearAllMocks();
    prefetchBasicLandsMock.mockResolvedValue(undefined);
    getGameChangerNamesMock.mockResolvedValue(new Set(['Sol Ring']));
    fetchCommanderCombosRawMock.mockResolvedValue([]);
    loadTaggerDataMock.mockResolvedValue({});
    hasTaggerDataMock.mockReturnValue(true);
    loadCardSimilarMock.mockResolvedValue({});
    hasCardSimilarMock.mockReturnValue(true);
    offlineCombosCachedMock.mockResolvedValue(false);
    offlineGetCombosByIdsMock.mockResolvedValue(new Map());
  });

  it('fetches fresh data on a cache miss and surfaces no integrity notes when everything succeeds', async () => {
    const state = makeState();
    const result = await acquireCommanderDataPhase(state);
    expect(result.usingCache).toBe(false);
    expect(state.gameChangerNames).toEqual(new Set(['Sol Ring']));
    expect(state.combos).toEqual([]);
    expect(result.integrityNotes).toEqual([]);
    expect(result.prefetch.combosFetchFailed).toBe(false);
  });

  it('surfaces combo/substitute/tagger integrity notes when their fetches fail', async () => {
    fetchCommanderCombosRawMock.mockRejectedValue(new Error('network down'));
    hasCardSimilarMock.mockReturnValue(false);
    hasTaggerDataMock.mockReturnValue(false);
    const state = makeState();
    state.cfg.comboCountSetting = 1;
    state.context.collectionNames = new Set(['Sol Ring']);
    const result = await acquireCommanderDataPhase(state);
    expect(result.prefetch.combosFetchFailed).toBe(true);
    expect(result.integrityNotes).toHaveLength(3); // combo + substitute + tagger
  });

  it('reuses the module-level cache populated by populateGenerationCachePhase on a matching regeneration', async () => {
    const state1 = makeState();
    state1.edhrecData = edhrecData();
    populateGenerationCachePhase(state1, {
      usingCache: false,
      prefetch: { ...PREFETCH, gameChangerNames: new Set(['Sol Ring']) },
      altPool: null,
    });

    const state2 = makeState(); // same commander/context shape → cache key matches
    const result = await acquireCommanderDataPhase(state2);
    expect(result.usingCache).toBe(true);
    // A copy: nothing this build does can reach the cached page.
    expect(state2.edhrecData).toEqual(state1.edhrecData);
    expect(state2.edhrecData).not.toBe(state1.edhrecData);
    expect(state2.gameChangerNames).toEqual(new Set(['Sol Ring']));
    // A hit fetches no combos or Game Changers, but loads the basics for this
    // build's Arena setting and the substitute index, as a cold build does.
    expect(fetchCommanderCombosRawMock).not.toHaveBeenCalled();
    expect(getGameChangerNamesMock).not.toHaveBeenCalled();
    expect(prefetchBasicLandsMock).toHaveBeenCalled();
    expect(loadCardSimilarMock).toHaveBeenCalled();
  });

  it('no build can change what the cache holds', async () => {
    const state1 = makeState();
    state1.edhrecData = edhrecData();
    state1.edhrecData.cardlists.allNonLand.push({
      name: 'Sol Ring',
      sanitized: 'sol-ring',
      primary_type: 'Artifact',
      inclusion: 90,
      num_decks: 90,
    });
    populateGenerationCachePhase(state1, {
      usingCache: false,
      prefetch: { ...PREFETCH, gameChangerNames: new Set(['Sol Ring']) },
      altPool: null,
    });
    state1.edhrecData.cardlists.allNonLand.length = 0;
    const state2 = makeState();
    await acquireCommanderDataPhase(state2);
    state2.edhrecData!.cardlists.allNonLand.length = 0;
    state2.gameChangerNames.clear();
    const state3 = makeState();
    await acquireCommanderDataPhase(state3);
    expect(state3.edhrecData!.cardlists.allNonLand.map((c) => c.name)).toEqual(['Sol Ring']);
    expect(state3.gameChangerNames).toEqual(new Set(['Sol Ring']));
  });

  it("the commander's color identity is part of the key", async () => {
    const state1 = makeState();
    state1.edhrecData = edhrecData();
    populateGenerationCachePhase(state1, { usingCache: false, prefetch: PREFETCH, altPool: null });
    const red = makeState();
    red.context.colorIdentity = ['R'];
    expect((await acquireCommanderDataPhase(red)).usingCache).toBe(false);
  });

  it('never caches a failed combo fetch, so the next build asks again', async () => {
    const state1 = makeState();
    state1.edhrecData = edhrecData();
    populateGenerationCachePhase(state1, {
      usingCache: false,
      prefetch: { ...PREFETCH, combosFetchFailed: true },
      altPool: null,
    });
    expect((await acquireCommanderDataPhase(makeState())).usingCache).toBe(false);
  });
});

// Regression coverage for the generation/deck-page bracket disagreement:
// EDHREC's own combo feed hard-codes bracketTag: null (client.ts), so before
// this enrichment every combo generation saw was untagged — an Exhibition/Core
// loop wrongly floored the deck, and a Ruthless two-card combo read as a slow
// Bracket 3 line instead of the automatic Bracket 4 its tag means. Verified
// live 2026-09-24 that EDHREC's comboId IS the Commander Spellbook variant id
// verbatim (e.g. "1529-1887" for both), which is what makes this id lookup
// against the local Spellbook dataset (lib/offline) possible.
describe('acquireCommanderDataPhase — combo bracketTag enrichment', () => {
  beforeEach(() => {
    clearGenerationCache();
    vi.clearAllMocks();
    prefetchBasicLandsMock.mockResolvedValue(undefined);
    getGameChangerNamesMock.mockResolvedValue(new Set());
    loadTaggerDataMock.mockResolvedValue({});
    hasTaggerDataMock.mockReturnValue(true);
    loadCardSimilarMock.mockResolvedValue({});
    hasCardSimilarMock.mockReturnValue(true);
  });

  it('tags an EDHREC combo with the real Spellbook bracketTag looked up by id', async () => {
    fetchCommanderCombosRawMock.mockResolvedValue([edhrecCombo('1-2', ['Card A', 'Card B'])]);
    offlineCombosCachedMock.mockResolvedValue(true);
    offlineGetCombosByIdsMock.mockResolvedValue(new Map([['1-2', offlineComboRow('1-2', 'E')]]));

    const state = makeState();
    await acquireCommanderDataPhase(state);

    expect(offlineGetCombosByIdsMock).toHaveBeenCalledWith(['1-2']);
    expect(state.combos).toHaveLength(1);
    expect(state.combos[0].bracketTag).toBe('E');
  });

  it('leaves bracketTag null and never fails generation when the local dataset is not cached', async () => {
    fetchCommanderCombosRawMock.mockResolvedValue([edhrecCombo('1-2', ['Card A', 'Card B'])]);
    offlineCombosCachedMock.mockResolvedValue(false);

    const state = makeState();
    const result = await acquireCommanderDataPhase(state);

    expect(offlineGetCombosByIdsMock).not.toHaveBeenCalled();
    expect(state.combos[0].bracketTag).toBeNull();
    expect(result.prefetch.combosFetchFailed).toBe(false); // still a success, not a fetch failure
  });

  it('leaves bracketTag null and never fails generation when the id lookup throws', async () => {
    fetchCommanderCombosRawMock.mockResolvedValue([edhrecCombo('1-2', ['Card A', 'Card B'])]);
    offlineCombosCachedMock.mockResolvedValue(true);
    offlineGetCombosByIdsMock.mockRejectedValue(new Error('IDB wedged'));

    const state = makeState();
    const result = await acquireCommanderDataPhase(state);

    expect(state.combos[0].bracketTag).toBeNull();
    expect(result.usingCache).toBe(false);
  });

  it('an EDHREC combo enriched with the E (Exhibition) tag sets no combo floor once detected', async () => {
    fetchCommanderCombosRawMock.mockResolvedValue([
      edhrecCombo('1-2', ['Hullbreaker Horror', 'Sol Ring']),
    ]);
    offlineCombosCachedMock.mockResolvedValue(true);
    offlineGetCombosByIdsMock.mockResolvedValue(new Map([['1-2', offlineComboRow('1-2', 'E')]]));

    const state = makeState({
      categories: {
        lands: [],
        ramp: [],
        cardDraw: [],
        singleRemoval: [],
        boardWipes: [],
        creatures: [],
        synergy: [scryfallCard('Hullbreaker Horror'), scryfallCard('Sol Ring')],
        utility: [],
      },
    });
    await acquireCommanderDataPhase(state);
    const detected = detectCombosPhase(state);
    expect(detected?.[0].bracketTag).toBe('E');
    expect(detected?.[0].isComplete).toBe(true);

    const est = estimateBracket(
      ['Hullbreaker Horror', 'Sol Ring'],
      detected,
      2,
      undefined,
      { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
      new Set(),
      []
    );
    expect(est.hardFloors).toEqual([]);
    expect(est.bracket).toBe(2); // Core baseline — no floor fired
  });

  it('an EDHREC two-card combo enriched with the R (Ruthless) tag floors the estimate at Bracket 4', async () => {
    fetchCommanderCombosRawMock.mockResolvedValue([
      edhrecCombo('3-4', ['Combo Piece A', 'Combo Piece B']),
    ]);
    offlineCombosCachedMock.mockResolvedValue(true);
    offlineGetCombosByIdsMock.mockResolvedValue(new Map([['3-4', offlineComboRow('3-4', 'R')]]));

    const state = makeState({
      categories: {
        lands: [],
        ramp: [],
        cardDraw: [],
        singleRemoval: [],
        boardWipes: [],
        creatures: [],
        synergy: [scryfallCard('Combo Piece A'), scryfallCard('Combo Piece B')],
        utility: [],
      },
    });
    await acquireCommanderDataPhase(state);
    const detected = detectCombosPhase(state);
    expect(detected?.[0].bracketTag).toBe('R');

    const est = estimateBracket(
      ['Combo Piece A', 'Combo Piece B'],
      detected,
      2,
      undefined,
      { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
      new Set(),
      []
    );
    expect(est.bracket).toBe(4);
  });
});

describe('acquireCardPoolPhase', () => {
  beforeEach(() => {
    clearGenerationCache();
    vi.clearAllMocks();
  });

  it('is a no-op on a cache hit — no fetches, scryfallQuery/altPool unchanged', async () => {
    const state = makeState();
    const result = await acquireCardPoolPhase(state, {
      usingCache: true,
      scryfallQuery: 'f:commander',
    });
    expect(result).toEqual({
      altPool: null,
      scryfallQuery: 'f:commander',
      landScryfallQuery: '',
    });
    expect(fetchCommanderDataMock).not.toHaveBeenCalled();
    expect(buildAlternatePoolMock).not.toHaveBeenCalled();
  });

  // E1142: a hit used to drop the alternative pool, so the fills lost its
  // constraint and the deck its mode descriptor and relaxed note.
  it('restores a cached alternative pool on a hit and applies its constraint again', async () => {
    const state = makeState();
    state.edhrecData = edhrecData();
    const altPool = {
      dataSource: 'base' as const,
      poolSize: 10,
      effectiveConstraint: 'year<=2010',
      detail: 'year<=2010',
      relaxedNote: 'No cards that old in your colors.',
    };
    const result = await acquireCardPoolPhase(state, {
      usingCache: true,
      scryfallQuery: 'r:common',
      cachedPool: {
        edhrecData: edhrecData(),
        themeOverlapCounts: new Map(),
        dataSource: 'base',
        bracketPoolFallbackNote: undefined,
        altPool,
      },
    });
    expect(buildAlternatePoolMock).not.toHaveBeenCalled();
    expect(result.scryfallQuery).toBe('r:common year<=2010');
    expect(result.landScryfallQuery).toBe('year<=2010');
    expect(result.altPool).toEqual({ ...altPool, data: state.edhrecData });
  });

  it('routes to buildAlternatePool for a non-edhrec generation mode and appends its effective constraint', async () => {
    buildAlternatePoolMock.mockResolvedValue({
      data: edhrecData(),
      dataSource: 'base',
      poolSize: 10,
      effectiveConstraint: 'year<=2010',
    });
    const state = makeState();
    (state.context.customization as unknown as { generationMode: string }).generationMode =
      'historical';
    const result = await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(buildAlternatePoolMock).toHaveBeenCalledTimes(1);
    expect(state.edhrecData).not.toBeNull();
    expect(result.scryfallQuery).toBe('year<=2010');
    // An era constraint is promised on every card ("cards printed through ..."), lands included.
    expect(result.landScryfallQuery).toBe('year<=2010');
  });

  // E1004: permanentsOnly's 'is:permanent -t:land' rode into the land fallback
  // and matched zero lands, so oracle-role + permanentsOnly built with no nonbasics.
  it('keeps the nonland-only permanents constraint out of the land query', async () => {
    buildAlternatePoolMock.mockResolvedValue({
      data: edhrecData(),
      dataSource: 'oracle-role',
      poolSize: 10,
      effectiveConstraint: 'is:permanent -t:land f:paupercommander',
      landConstraint: 'f:paupercommander',
    });
    const state = makeState();
    (state.context.customization as unknown as { generationMode: string }).generationMode =
      'oracle-role';
    const result = await acquireCardPoolPhase(state, {
      usingCache: false,
      scryfallQuery: 'r:common',
    });
    expect(result.scryfallQuery).toBe('r:common is:permanent -t:land f:paupercommander');
    expect(result.landScryfallQuery).toBe('f:paupercommander');
    expect(result.landScryfallQuery).not.toContain('-t:land');
  });

  // The player's filter is for spells: `t:creature` on the land fallback
  // matched no land, so every nonbasic slot went to a basic.
  it("keeps the player's own Scryfall filter out of the land query", async () => {
    fetchCommanderDataMock.mockResolvedValue(edhrecData());
    const result = await acquireCardPoolPhase(makeState(), {
      usingCache: false,
      scryfallQuery: 't:creature',
    });
    expect(result.scryfallQuery).toBe('t:creature');
    expect(result.landScryfallQuery).toBe('');
  });

  // LIVE (stress sweep 2026-09-24): a motif no card matched said "Built by
  // function instead" but shipped 97 lands and 2 spells, because the dead
  // art: constraint rode along on every later fill.
  it('rebuilds an empty art pool by function and drops the dead motif constraint', async () => {
    buildAlternatePoolMock
      .mockResolvedValueOnce({
        data: edhrecData(),
        dataSource: 'art-theme',
        poolSize: 0,
        effectiveConstraint: 'art:zzzz-not-a-tag',
      })
      .mockResolvedValueOnce({
        data: edhrecData(),
        dataSource: 'oracle-role',
        poolSize: 180,
        effectiveConstraint: '',
      });
    const state = makeState();
    (state.context.customization as unknown as { generationMode: string }).generationMode =
      'art-theme';
    const result = await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });

    expect(buildAlternatePoolMock).toHaveBeenCalledTimes(2);
    expect(buildAlternatePoolMock.mock.calls[1][0]).toBe('oracle-role');
    expect(result.scryfallQuery).not.toContain('art:');
    expect(state.dataSource).toBe('oracle-role');
    expect(result.altPool?.relaxedNote).toMatch(/Built by function instead/);
  });
});

// E575: a selected theme whose EDHREC page cannot be fetched changes the pool
// (the deck loses its theme) and used to say so nowhere but the dataSource tag.
// Live (2026-10-07): Obeka + a theme with no page built from the base page with
// an empty build report. Real commander and theme names; the 403 is what EDHREC
// answers for a commander/theme pair that has no page.
describe('acquireCardPoolPhase: a theme page that cannot be fetched', () => {
  const gisa = scryfallCard('Gisa, Glorious Resurrector');
  const zombies = { name: 'Zombies', slug: 'zombies', source: 'edhrec' as const, isSelected: true };
  const aristocrats = {
    name: 'Aristocrats',
    slug: 'aristocrats',
    source: 'edhrec' as const,
    isSelected: true,
  };
  const healthy = (): EDHRECCommanderData => {
    const d = edhrecData();
    d.cardlists.allNonLand = Array.from({ length: 40 }, (_, i) => ({
      name: `Card ${i}`,
      sanitized: `card-${i}`,
      primary_type: 'Creature',
      inclusion: 30,
      num_decks: 30,
    }));
    return d;
  };
  const themedState = (themes: (typeof zombies)[], targetBracket?: 2) => {
    const state = makeState();
    state.context.commander = gisa;
    state.cfg.selectedThemesWithSlugs = themes;
    state.cfg.targetBracket = targetBracket;
    return state;
  };

  beforeEach(() => {
    clearGenerationCache();
    vi.clearAllMocks();
  });

  it('says the theme is gone when every selected theme fails and the base page is used', async () => {
    fetchCommanderThemeDataMock.mockRejectedValue(new Error('EDHREC API error: 403'));
    fetchCommanderDataMock.mockResolvedValue(healthy());
    const state = themedState([zombies]);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.dataSource).toBe('base');
    expect(state.bracketPoolFallbackNote).toBe(
      'EDHREC has no Zombies page for Gisa, Glorious Resurrector, so no theme shaped the pool. Built from the main commander page instead.'
    );
  });

  it('names the bracket page when the bracket-narrowed base page supplied the pool', async () => {
    fetchCommanderThemeDataMock.mockRejectedValue(new Error('EDHREC API error: 403'));
    fetchCommanderDataMock.mockResolvedValue(healthy());
    const state = themedState([zombies], 2);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.dataSource).toBe('base+bracket');
    expect(state.bracketPoolFallbackNote).toContain('no theme shaped the pool');
    expect(state.bracketPoolFallbackNote).toContain('the main bracket-2');
  });

  it('names the lost theme when only some of the selected themes fail', async () => {
    fetchCommanderThemeDataMock.mockImplementation(async (_c: string, slug: string) => {
      if (slug === 'zombies') throw new Error('EDHREC API error: 403');
      return healthy();
    });
    const state = themedState([zombies, aristocrats]);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.dataSource).toBe('theme');
    expect(state.bracketPoolFallbackNote).toBe(
      'EDHREC has no Zombies page for Gisa, Glorious Resurrector, so the deck was built from the Aristocrats page alone.'
    );
  });

  // Live 2026-10-07: Gisa + Zombies is 24 decks and Gisa + Aristocrats 129. The
  // thin page seated 12 of the base page's 40%-inclusion staples fewer.
  const withDecks = (numDecks: number) => {
    const d = healthy();
    d.stats.numDecks = numDecks;
    return d;
  };

  it('says so when a selected theme page rests on a small sample of decks', async () => {
    fetchCommanderThemeDataMock.mockImplementation(async (_c: string, slug: string) =>
      withDecks(slug === 'zombies' ? 24 : 129)
    );
    const state = themedState([zombies, aristocrats]);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.dataSource).toBe('theme');
    expect(state.bracketPoolFallbackNote).toBe(
      "EDHREC has few decks for Gisa, Glorious Resurrector with Zombies (24 decks), so the pool rests on a small sample and may skip this commander's usual staples."
    );
  });

  it('adds no thin note when the theme page has plenty of decks', async () => {
    fetchCommanderThemeDataMock.mockResolvedValue(withDecks(129));
    const state = themedState([aristocrats]);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.bracketPoolFallbackNote).toBeUndefined();
  });

  it('adds no note when every theme page loads', async () => {
    fetchCommanderThemeDataMock.mockResolvedValue(healthy());
    const state = themedState([zombies, aristocrats]);
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.bracketPoolFallbackNote).toBeUndefined();
  });

  // E1142: a page that failed to load is not cached, so a regenerate asks EDHREC again.
  it.each([
    ['every page loads', () => fetchCommanderThemeDataMock.mockResolvedValue(healthy()), true],
    [
      'a theme page fails',
      () =>
        fetchCommanderThemeDataMock.mockImplementation(async (_c: string, slug: string) => {
          if (slug === 'zombies') throw new Error('EDHREC API error: 503');
          return healthy();
        }),
      false,
    ],
    [
      'every theme page fails and the base page stands in',
      () => {
        fetchCommanderThemeDataMock.mockRejectedValue(new Error('EDHREC API error: 503'));
        fetchCommanderDataMock.mockResolvedValue(healthy());
      },
      false,
    ],
  ])('caches the pool only when nothing failed: %s', async (_name, arrange, cached) => {
    arrange();
    fetchCommanderCombosRawMock.mockResolvedValue([]);
    offlineCombosCachedMock.mockResolvedValue(false);
    await acquireCardPoolPhase(themedState([zombies, aristocrats]), {
      usingCache: false,
      scryfallQuery: '',
      prefetch: PREFETCH,
    });
    expect((await acquireCommanderDataPhase(themedState([zombies, aristocrats]))).usingCache).toBe(
      cached
    );
  });
});

describe('populateGenerationCachePhase', () => {
  beforeEach(() => clearGenerationCache());

  it('does not populate the cache on a cache hit (usingCache=true)', async () => {
    const state = makeState();
    state.edhrecData = edhrecData();
    populateGenerationCachePhase(state, { usingCache: true, prefetch: PREFETCH, altPool: null });
    // A subsequent acquire on a fresh state should still miss (nothing cached).
    const result = await acquireCommanderDataPhase(makeState());
    expect(result.usingCache).toBe(false);
  });

  it('does not populate the cache when there is no EDHREC data', async () => {
    const state = makeState();
    state.edhrecData = null;
    populateGenerationCachePhase(state, { usingCache: false, prefetch: PREFETCH, altPool: null });
    const result = await acquireCommanderDataPhase(makeState());
    expect(result.usingCache).toBe(false);
  });
});

describe('acquireCardPoolPhase with no EDHREC data (E1057)', () => {
  const standIn = (): EDHRECCommanderData => ({
    ...edhrecData(),
    stats: { ...edhrecData().stats, numDecks: 0 },
  });

  beforeEach(() => {
    clearGenerationCache();
    buildAlternatePoolMock.mockReset();
    fetchCommanderDataMock.mockReset();
  });

  it('builds the pool from Scryfall function tags when every EDHREC fetch fails', async () => {
    fetchCommanderDataMock.mockRejectedValue(new Error('EDHREC API error: 503'));
    buildAlternatePoolMock.mockResolvedValue({
      data: standIn(),
      dataSource: 'oracle-role',
      poolSize: 120,
      effectiveConstraint: '',
    });
    const state = makeState();
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(buildAlternatePoolMock).toHaveBeenCalledWith(
      'oracle-role',
      expect.objectContaining({ permanentsOnly: false }),
      ['U'],
      undefined
    );
    expect(state.edhrecData).not.toBeNull();
    expect(state.dataSource).toBe('scryfall');
    expect(state.noEdhrecReason).toBe('unreachable');
  });

  it('does the same for a page that loaded with no decks and no cards', async () => {
    fetchCommanderDataMock.mockResolvedValue({
      ...edhrecData(),
      stats: { ...edhrecData().stats, numDecks: 0 },
      cardlists: { ...edhrecData().cardlists, allNonLand: [] },
    });
    buildAlternatePoolMock.mockResolvedValue({
      data: standIn(),
      dataSource: 'oracle-role',
      poolSize: 120,
      effectiveConstraint: '',
    });
    const state = makeState();
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.noEdhrecReason).toBe('no-decks');
  });

  it('leaves a real EDHREC page alone and never asks Scryfall for a stand-in', async () => {
    fetchCommanderDataMock.mockResolvedValue(edhrecData());
    const state = makeState();
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(buildAlternatePoolMock).not.toHaveBeenCalled();
    expect(state.noEdhrecReason).toBeUndefined();
    expect(state.dataSource).toBe('base');
  });

  it('keeps the old Scryfall-fill path when the stand-in search comes back empty', async () => {
    fetchCommanderDataMock.mockRejectedValue(new Error('down'));
    buildAlternatePoolMock.mockResolvedValue({
      data: standIn(),
      dataSource: 'oracle-role',
      poolSize: 0,
      effectiveConstraint: '',
    });
    const state = makeState();
    await acquireCardPoolPhase(state, { usingCache: false, scryfallQuery: '' });
    expect(state.edhrecData).toBeNull();
    expect(state.noEdhrecReason).toBeUndefined();
  });

  it('never caches the stand-in pool, so a retry asks EDHREC again', async () => {
    const state = makeState();
    state.edhrecData = standIn();
    state.noEdhrecReason = 'unreachable';
    populateGenerationCachePhase(state, { usingCache: false, prefetch: PREFETCH, altPool: null });
    expect((await acquireCommanderDataPhase(makeState())).usingCache).toBe(false);
  });
});

// E1142: the thin-pool test sizes the spell slots by the lands the build will
// plan, not a stored count outside the format's range. A 60-card deck with a
// stored 37 plans 27 lands, so 32 spell slots: 30 owned on-page cards is thin.
describe('thinOwnedPoolCount reads the planned land count', () => {
  const state = (deckFormat: number, landCount: number) => {
    const names = Array.from({ length: 30 }, (_, i) => `Owned ${i}`);
    return {
      context: {
        collectionNames: new Set(names),
        colorIdentity: ['G'],
        collectionPool: [],
        customization: { deckFormat, landCount },
      },
      edhrecData: { cardlists: { allNonLand: names.map((name) => ({ name })) } },
    } as unknown as GenerationState;
  };

  it('counts a Brawl deck with a stored 37 lands as 27 lands planned', () => {
    // 59 - 37 = 22 spell slots read 30 owned as plenty; 59 - 27 = 32 do not.
    expect(thinOwnedPoolCount(state(60, 37))).toBe(30);
  });
});
