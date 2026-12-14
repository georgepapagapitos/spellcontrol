import { describe, it, expect, vi } from 'vitest';
import type { ScryfallCard, EDHRECCard, DetectedCombo, EDHRECCombo } from '@/deck-builder/types';

// Deterministic role/tag signals — real tagger data isn't needed for these
// pure-logic tests; individual tests override getCardRole per-case.
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/deck-builder/services/tagger/client')>();
  const getCardRole = vi.fn((_name: string): string | null => null);
  return {
    // Oracle-text predicates (who a wipe hits, what it destroys) are the real ones.
    isOneSidedWipe: real.isOneSidedWipe,
    getWipeScope: real.getWipeScope,
    getCardDrawSubtype: () => null,
    getCardRole,
    isUtilityLand: vi.fn(() => false),
    // The report's role (countedRoleOf) follows whatever a test says a card's role is.
    validateCardRole: vi.fn((c: { name: string }) => getCardRole(c.name)),
    // E87-new Slice A: softProtectionLabel also checks readsAsProtection —
    // default false, overridden per-test where protection behavior is under test.
    readsAsProtection: vi.fn(() => false),
    // iter-10 Slice A: softProtectionLabel also checks isFreeInteraction — same
    // default-false, per-test override shape.
    isFreeInteraction: vi.fn(() => false),
  };
});

vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return {
    ...actual,
    stampRoleSubtypes: vi.fn(),
  };
});

// Deck synergy / win-condition / lift protections are exercised via their own
// pure functions elsewhere — stub them here so this file only tests
// phaseBudgetConverge's own swap/protection/budget logic.
vi.mock('@/deck-builder/services/synergy/deckSynergy', () => ({
  analyzeDeckSynergy: vi.fn(() => ({ invested: [], axes: [] })),
  isLoadBearing: vi.fn(() => false),
}));
vi.mock('@/deck-builder/services/winConditions/detect', () => ({
  isAltWinCard: vi.fn(() => false),
}));

// The whole-deck search, as the budget step hands it its input (E1116 round 8).
const searchInputs = vi.hoisted(() => [] as Array<{ keepStaples?: boolean }>);
vi.mock('./phaseWholeDeckSearch', () => ({
  wholeDeckSearchPhase: vi.fn(async (_state: unknown, input: { keepStaples?: boolean }) => {
    searchInputs.push(input);
    return { swaps: [] };
  }),
}));

import { applyBudgetConvergence, MAX_BUDGET_SWAPS } from './phaseBudgetConverge';
import * as wholeDeckSearch from './wholeDeckSearchStep';
import * as takeProtect from './takeProtect';
import { routeCardByType, stampRoleSubtypes } from '../categorize';
import type { BracketGuard } from '../bracketGuard';
import { convergeBudget, runBudgetLastResort } from './budgetLastResort';
import {
  getCardRole,
  readsAsProtection,
  isFreeInteraction,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import { isLoadBearing } from '@/deck-builder/services/synergy/deckSynergy';
import { isAltWinCard } from '@/deck-builder/services/winConditions/detect';
import { BudgetTracker, EXHAUSTED_CAP } from '../budgetTracker';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import type { GenerationState } from './state';
import {
  KRENKO_100_TAKE2,
  KRENKO_100_TAKE3,
  MEREN_100_TAKE1,
  type LiveRow,
  type LiveShape,
} from '../__fixtures__/takeBudgetLive.fixtures';

// ── helpers ──────────────────────────────────────────────────────────────────

function scryfallCard(
  name: string,
  price: string | null,
  overrides: Partial<ScryfallCard> = {}
): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 3,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: price != null ? { usd: price } : {},
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

function edhrecCard(name: string, inclusion: number): EDHRECCard {
  return { name, sanitized: name, primary_type: 'Artifact', inclusion, num_decks: 100 };
}

const POOL: EDHRECCard[] = [
  edhrecCard('Cheap Alt A', 80),
  edhrecCard('Cheap Alt B', 70),
  edhrecCard('Cheap Alt C', 60),
];

function poolScryfallMap(): Map<string, ScryfallCard> {
  const m = new Map<string, ScryfallCard>();
  m.set('Cheap Alt A', scryfallCard('Cheap Alt A', '2'));
  m.set('Cheap Alt B', scryfallCard('Cheap Alt B', '3'));
  m.set('Cheap Alt C', scryfallCard('Cheap Alt C', '4'));
  return m;
}

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Test Commander', null);
  const synergy = [
    scryfallCard('Pricey Card', '30'),
    scryfallCard('Mid Card', '15'),
    scryfallCard('Cheap Card', '2'),
  ];
  return {
    context: {
      commander,
      partnerCommander: null,
      colorIdentity: [],
      customization: {} as GenerationState['context']['customization'],
    },
    cfg: {
      format: 99,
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
    },
    usedNames: new Set<string>(['Pricey Card', 'Mid Card', 'Cheap Card']),
    bannedCards: new Set<string>(),
    categories: {
      lands: [scryfallCard('Island', null, { type_line: 'Basic Land — Island', cmc: 0 })],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy,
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
    edhrecData: {
      cardlists: { allNonLand: POOL },
    } as unknown as GenerationState['edhrecData'],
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

function baseCtx(overrides: Partial<Parameters<typeof applyBudgetConvergence>[1]> = {}) {
  return {
    scryfallCardMap: poolScryfallMap(),
    detectedCombos: undefined as DetectedCombo[] | undefined,
    mustIncludeNames: new Set<string>(),
    liftedByOf: () => undefined,
    gameChangerCount: { value: 0 },
    maxGameChangers: Infinity,
    budgetTracker: null,
    maxRarity: null,
    maxCmc: null,
    arenaOnly: false,
    currency: 'USD' as const,
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    roleTargets: null,
    deckBudget: 40,
    ...overrides,
  };
}

function totalOf(state: GenerationState): number {
  // Same math as deckGenerator.ts:~4062-4066's finalTotal recompute (sum
  // getCardPrice over nonlands + lands, commander excluded since it never
  // lives in `categories`) — using the real getCardPrice, not a hand-rolled
  // `.prices.usd` read, so this is a genuine parity check, not a tautology.
  let sum = 0;
  for (const card of Object.values(state.categories).flat()) {
    const p = getCardPrice(card, 'USD');
    if (p) sum += parseFloat(p) || 0;
  }
  return sum;
}

describe('applyBudgetConvergence', () => {
  it('no-ops when the deck is already at or under budget', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 1000 }));
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBeUndefined();
    expect(state.usedNames.has('Pricey Card')).toBe(true);
  });

  it('converges an over-budget deck by swapping the priciest card for a cheaper alternative', async () => {
    // deck total = 30 + 15 + 2 = 47, budget 40
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));

    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(result.residualReason).toBeUndefined();
    // The priciest card (Pricey Card, $30) was the one cut first.
    expect(state.usedNames.has('Pricey Card')).toBe(false);
    expect(totalOf(state)).toBeCloseTo(result.finalTotal, 1);
  });

  it('never swaps a spell for a cheaper land (E485)', async () => {
    const state = makeState();
    // No same-type (Artifact) alternative, so the choice falls to the any-type
    // tier, where the two highest-priority candidates are lands.
    const map = poolScryfallMap();
    map.set('Cheap Alt A', scryfallCard('Cheap Alt A', '2', { type_line: 'Land' }));
    map.set('Cheap Alt B', scryfallCard('Cheap Alt B', '3', { type_line: 'Land' }));
    map.set('Cheap Alt C', scryfallCard('Cheap Alt C', '4', { type_line: 'Creature — Elf' }));
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );

    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(state.usedNames.has('Cheap Alt A')).toBe(false);
    expect(state.usedNames.has('Cheap Alt B')).toBe(false);
    expect(state.usedNames.has('Cheap Alt C')).toBe(true);
  });

  it('never cuts a must-include card', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, mustIncludeNames: new Set(['pricey card']) })
    );
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    // Cheaper cards may still be swapped to reach budget, but Pricey Card survives.
    expect(result.finalTotal).toBeGreaterThan(0);
  });

  it('never cuts a staple rock to fit the budget (E561: Meren budget100 swapped Sol Ring for a Talisman)', async () => {
    // Sol Ring is the priciest card here, so price alone would cut it first.
    const state = makeState();
    state.categories.ramp.push(scryfallCard('Sol Ring', '35'));
    state.usedNames.add('Sol Ring');
    await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(state.usedNames.has('Sol Ring')).toBe(true);
    expect(state.usedNames.has('Pricey Card')).toBe(false);
  });

  it('cuts a soft-protected card the deck plays less before a kept 40%+ staple (E561: Flux Channeler)', async () => {
    // Pricey Card is the priciest and Mid Card the next; both read as combo
    // flavored (soft). Pricey Card is in 60% of decks, so the keeper holds it.
    const state = makeState();
    state.comboCardNames = new Set(['Pricey Card', 'Mid Card']);
    state.edhrecData = {
      cardlists: {
        allNonLand: [...POOL, edhrecCard('Pricey Card', 60), edhrecCard('Mid Card', 10)],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(state.usedNames.has('Mid Card')).toBe(false);
  });

  it('never trades a one-sided board wipe for a symmetric one to save a dollar (E561: Vandalblast -> Chain Reaction)', async () => {
    const wipe = (name: string, price: string, oracle_text: string) =>
      scryfallCard(name, price, { type_line: 'Sorcery', oracle_text });
    const state = makeState();
    state.categories.boardWipes.push(
      wipe(
        'Vandalblast',
        '1.56',
        `Destroy target artifact you don't control.
Overload {4}{R} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")`
      )
    );
    state.usedNames.add('Vandalblast');
    const chainReaction = wipe(
      'Chain Reaction',
      '0.28',
      'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.'
    );
    const roles: Record<string, 'boardwipe'> = {
      Vandalblast: 'boardwipe',
      'Chain Reaction': 'boardwipe',
    };
    vi.mocked(getCardRole).mockImplementation((n: string) => roles[n] ?? null);
    const scryfallCardMap = poolScryfallMap();
    scryfallCardMap.set('Chain Reaction', chainReaction);
    state.edhrecData = {
      cardlists: { allNonLand: [...POOL, edhrecCard('Chain Reaction', 5)] },
    } as unknown as GenerationState['edhrecData'];
    // Only the wipe is cuttable: everything else is cheaper than any saving.
    state.categories.synergy = [];
    await applyBudgetConvergence(state, baseCtx({ scryfallCardMap, deckBudget: 1.0 }));
    vi.mocked(getCardRole).mockImplementation(() => null);
    expect(state.usedNames.has('Vandalblast')).toBe(true);
    expect(state.usedNames.has('Chain Reaction')).toBe(false);
  });

  it('still trades a one-sided wipe for a symmetric one when it saves real money (E561: Cyclonic Rift $26)', async () => {
    const wipe = (name: string, price: string, oracle_text: string) =>
      scryfallCard(name, price, { type_line: 'Sorcery', oracle_text });
    const state = makeState();
    state.categories.boardWipes.push(
      wipe(
        'Cyclonic Rift',
        '26.00',
        `Return target nonland permanent you don't control to its owner's hand.
Overload {6}{U}`
      )
    );
    state.usedNames.add('Cyclonic Rift');
    const roles: Record<string, 'boardwipe'> = {
      'Cyclonic Rift': 'boardwipe',
      'Chain Reaction': 'boardwipe',
    };
    vi.mocked(getCardRole).mockImplementation((n: string) => roles[n] ?? null);
    const scryfallCardMap = poolScryfallMap();
    scryfallCardMap.set(
      'Chain Reaction',
      wipe(
        'Chain Reaction',
        '0.28',
        'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.'
      )
    );
    state.edhrecData = {
      cardlists: { allNonLand: [...POOL, edhrecCard('Chain Reaction', 5)] },
    } as unknown as GenerationState['edhrecData'];
    state.categories.synergy = [];
    await applyBudgetConvergence(state, baseCtx({ scryfallCardMap, deckBudget: 1.0 }));
    vi.mocked(getCardRole).mockImplementation(() => null);
    expect(state.usedNames.has('Cyclonic Rift')).toBe(false);
  });

  it('never cuts the commander, even if a same-named card somehow sits in categories', async () => {
    // Not how generation normally shapes the deck (the commander lives outside
    // `categories`), but isProtected() checks commanderNames by name alone
    // regardless of where the card sits — verify that guard directly.
    const state = makeState();
    state.categories.synergy = [
      scryfallCard('Test Commander', '30'),
      scryfallCard('Cheap Card', '2'),
    ];
    state.usedNames = new Set(['Test Commander', 'Cheap Card']);
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 5 }));
    expect(state.usedNames.has('Test Commander')).toBe(true);
    expect(result.residualReason).toBeDefined();
  });

  // state.comboCardNames (round 4: a SOFT protection — a weaker "combo-
  // flavored candidate" signal than an actually-complete combo, see
  // completeComboNames) isn't touched here because stage 1 alone already
  // converges via Mid Card; softness only shows up once stage 1 can't reach
  // budget without it (see the round-4 tests below).
  it('never cuts a tracked combo piece when unprotected candidates suffice', async () => {
    const state = makeState();
    state.comboCardNames = new Set(['Pricey Card']);
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.finalTotal).toBeGreaterThan(0);
  });

  // Round 4: lift-protection is now SOFT (yields in stage 2 if needed) — this
  // fixture's stage 1 alone converges via Mid Card, so Pricey Card is never
  // even offered up. See the round-4 "soft protections yield" test below for
  // the case where they must.
  it('never cuts a lift-protected card (>=2 seeds) when unprotected candidates suffice', async () => {
    const state = makeState();
    await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 40,
        liftedByOf: (n) => (n === 'pricey card' ? ['Seed A', 'Seed B'] : undefined),
      })
    );
    expect(state.usedNames.has('Pricey Card')).toBe(true);
  });

  it('never cuts a game changer when unprotected candidates suffice (soft — no explicit targetBracket)', async () => {
    // A GC-protected Pricey Card still lets the pass converge via Mid Card
    // (30 protected + 15 - 13 savings + 2 = 34 <= 40) — the point is Pricey
    // Card itself is never touched, not that the deck gets stuck.
    const state = makeState();
    state.gameChangerNames = new Set(['Pricey Card']);
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.finalTotal).toBeLessThanOrEqual(40);
  });

  // E87-new Slice A: readsAsProtection is a soft protection, same tier as
  // load-bearing/lift/game-changer — yields in stage 2, never touched while
  // unprotected candidates suffice.
  it('never cuts a protection-class card when unprotected candidates suffice (soft)', async () => {
    vi.mocked(readsAsProtection).mockImplementation((c) => c.name === 'Pricey Card');
    try {
      const state = makeState();
      const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
      expect(state.usedNames.has('Pricey Card')).toBe(true);
      expect(result.finalTotal).toBeLessThanOrEqual(40);
    } finally {
      vi.mocked(readsAsProtection).mockReturnValue(false);
    }
  });

  it('discloses a protection-class card in the swap reason once stage 2 must cut it', async () => {
    vi.mocked(readsAsProtection).mockImplementation((c) => c.name === 'Pricey Card');
    try {
      const state = makeState();
      // Tight enough that Mid + Cheap alone can't reach it, forcing stage 2
      // to cut the (soft) protection-class Pricey Card too.
      const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 20 }));
      const pricey = result.repairs.find((r) => r.cut === 'Pricey Card');
      expect(pricey?.reason).toBe(
        'Saves $27.00: similar card type. Cut a protection/free-interaction piece to fit your budget.'
      );
    } finally {
      vi.mocked(readsAsProtection).mockReturnValue(false);
    }
  });

  // iter-10 Slice A: isFreeInteraction is the same soft-protection tier as
  // readsAsProtection, but its own branch/label — Commandeer-class cards the
  // protection classifier's regex misses.
  it('never cuts a free-interaction-class card when unprotected candidates suffice (soft)', async () => {
    vi.mocked(isFreeInteraction).mockImplementation((c) => c.name === 'Pricey Card');
    try {
      const state = makeState();
      const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
      expect(state.usedNames.has('Pricey Card')).toBe(true);
      expect(result.finalTotal).toBeLessThanOrEqual(40);
    } finally {
      vi.mocked(isFreeInteraction).mockReturnValue(false);
    }
  });

  it('discloses a free-interaction-class card in the swap reason once stage 2 must cut it', async () => {
    vi.mocked(isFreeInteraction).mockImplementation((c) => c.name === 'Pricey Card');
    try {
      const state = makeState();
      // Tight enough that Mid + Cheap alone can't reach it, forcing stage 2
      // to cut the (soft) free-interaction-class Pricey Card too.
      const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 20 }));
      const pricey = result.repairs.find((r) => r.cut === 'Pricey Card');
      expect(pricey?.reason).toBe(
        'Saves $27.00: similar card type. Cut a free-interaction piece to fit your budget.'
      );
    } finally {
      vi.mocked(isFreeInteraction).mockReturnValue(false);
    }
  });

  // Round 4: the alt-win FLOOR is hard — with exactly one alt-win card in the
  // deck, it's the last remaining win condition and can never be cut, no
  // matter how far over budget (unlike load-bearing/lift/GC, which yield).
  it('never cuts the last remaining alt-win-condition card (hard floor)', async () => {
    vi.mocked(isAltWinCard).mockImplementation((c) => (c as ScryfallCard).name === 'Pricey Card');
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    vi.mocked(isAltWinCard).mockReturnValue(false);
  });

  it('never cuts a load-bearing engine card when unprotected candidates suffice', async () => {
    vi.mocked(isLoadBearing).mockImplementation((c) => (c as ScryfallCard).name === 'Pricey Card');
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    vi.mocked(isLoadBearing).mockReturnValue(false);
  });

  it('only swaps in a strictly cheaper replacement (never a lateral or pricier one)', async () => {
    const state = makeState();
    const map = poolScryfallMap();
    map.set('Cheap Alt A', scryfallCard('Cheap Alt A', '35')); // pricier than Pricey Card's $30
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );
    expect(state.usedNames.has('Cheap Alt A')).toBe(false);
    // Still converges via a cheaper pool candidate.
    expect(result.finalTotal).toBeLessThanOrEqual(40);
  });

  it('respects the role cap: a role-null replacement never pushes a role over its cap', async () => {
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      name === 'Cheap Alt A' ? 'ramp' : null
    );
    const state = makeState();
    state.currentRoleCounts = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, roleTargets: { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 } })
    );
    // Cheap Alt A is role-capped out (ramp already 5, target 2) — a different
    // cheap alternative (or none) must be used instead.
    expect(state.usedNames.has('Cheap Alt A')).toBe(false);
    expect(result).toBeDefined();
    vi.mocked(getCardRole).mockReturnValue(null);
  });

  // ── Round 3 fixes (E79) ──────────────────────────────────────────────────

  // Root-cause repro for the live-eval bug (atraxa-budget75: 0 swaps even
  // though 22 of the deck's 30 priciest cards were entirely unprotected).
  // Atraxa's ramp/removal roles were both already over their cap-with-
  // tolerance (a generator-allowed escape-hatch overshoot) — the role-cap
  // gate was wrongly applied to same-role candidates too, blocking every
  // same-role swap for those roles.
  it('exempts a same-role swap from the role-cap gate even when that role is already over cap', async () => {
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      name === 'Pricey Card' || name === 'Cheap Alt A' ? 'removal' : null
    );
    const state = makeState();
    // Removal already over cap (10 >= 7+tolerance(2)=9) BEFORE any cut —
    // mirrors Atraxa's live roleCounts.removal=10 vs roleTargets.removal=7.
    state.currentRoleCounts = { ramp: 0, removal: 10, boardwipe: 0, cardDraw: 0 };
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, roleTargets: { ramp: 0, removal: 7, boardwipe: 0, cardDraw: 0 } })
    );
    // Pricey Card (removal, $30) → Cheap Alt A (removal, $2): same role, so
    // it must NOT be blocked just because removal is already over cap.
    expect(state.usedNames.has('Pricey Card')).toBe(false);
    expect(state.usedNames.has('Cheap Alt A')).toBe(true);
    expect(result.applied).toBeGreaterThanOrEqual(1);
    vi.mocked(getCardRole).mockReturnValue(null);
  });

  it('shortlists candidates within the priority band, then picks the cheapest of that shortlist', async () => {
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      ['Pricey Card', 'High Prio', 'Mid Prio', 'Low Prio'].includes(name) ? 'removal' : null
    );
    const state = makeState();
    const map = new Map<string, ScryfallCard>();
    map.set('High Prio', scryfallCard('High Prio', '25')); // priority 90, saves only $5
    map.set('Mid Prio', scryfallCard('Mid Prio', '5')); // priority 75 (>= 90*0.8=72, in band), saves $25
    map.set('Low Prio', scryfallCard('Low Prio', '1')); // priority 50 (< 72, out of band), saves $29
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('High Prio', 90),
          edhrecCard('Mid Prio', 75),
          edhrecCard('Low Prio', 50),
        ],
      },
    } as unknown as GenerationState['edhrecData'];

    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );

    // Not the highest-priority (barely cheaper) and not the outright
    // cheapest (too far outside the quality band) — the cheapest WITHIN the
    // priority band of the best candidate.
    expect(state.usedNames.has('Mid Prio')).toBe(true);
    expect(state.usedNames.has('High Prio')).toBe(false);
    expect(state.usedNames.has('Low Prio')).toBe(false);
    expect(result.applied).toBeGreaterThanOrEqual(1);
    vi.mocked(getCardRole).mockReturnValue(null);
  });

  it('declines a swap when the best candidate does not clear the minimum-savings threshold', async () => {
    const state = makeState();
    const map = new Map<string, ScryfallCard>();
    // Saves $0.05 on a $30 cut: below MIN_SAVINGS (max($0.50, 1% of $40) = $0.50)
    // and below the value cut's fifth of it ($0.10, E1044).
    map.set('Barely Cheaper', scryfallCard('Barely Cheaper', '29.95'));
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Barely Cheaper', 80)] },
    } as unknown as GenerationState['edhrecData'];

    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );

    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(state.usedNames.has('Barely Cheaper')).toBe(false);
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBeDefined();
  });

  // Explicit E79 round-3 ask: a role-bearing card must never be replaced by a
  // different-role/null-role candidate while ANY same-role gate-passing
  // cheaper candidate exists — even one with much bigger raw savings/priority
  // (the coordinator's Fyndhorn Elves→Reclamation Sage / Chain Reaction→
  // Goblin War Party role-degrading trades were exactly this crossing).
  it('never replaces a role-bearing card with a different-role candidate when a same-role cheaper candidate exists', async () => {
    vi.mocked(getCardRole).mockImplementation((name: string) => {
      if (name === 'Pricey Card') return 'ramp';
      if (name === 'Same Role Cheap') return 'ramp';
      if (name === 'Cross Role Cheaper') return 'removal';
      return null;
    });
    const state = makeState();
    const map = new Map<string, ScryfallCard>();
    map.set('Same Role Cheap', scryfallCard('Same Role Cheap', '10')); // ramp, saves $20
    // Deliberately a "better" pick by raw priority AND price — must still lose to the same-role option.
    map.set('Cross Role Cheaper', scryfallCard('Cross Role Cheaper', '1')); // removal, saves $29
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard('Same Role Cheap', 50), edhrecCard('Cross Role Cheaper', 99)],
      },
    } as unknown as GenerationState['edhrecData'];

    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );

    expect(state.usedNames.has('Same Role Cheap')).toBe(true);
    expect(state.usedNames.has('Cross Role Cheaper')).toBe(false);
    expect(result.applied).toBeGreaterThanOrEqual(1);
    vi.mocked(getCardRole).mockReturnValue(null);
  });

  // Root-cause repro for the live-eval bug (krenko-budget50: 0 swaps on a $71
  // mono-red deck with a $50 budget, next to a false "no cheaper alternatives"
  // note). Once a deck is over budget, BudgetTracker.remainingBudget is
  // negative — getEffectiveCap USED TO floor its dynamic cap at
  // Math.max(0, ...), i.e. exactly $0, so gating on it flunked every
  // candidate unconditionally. budgetTracker.ts now falls back to the static
  // cap (or uncapped) once the dynamic cap goes non-positive — see its own
  // test file — but this phase must ALSO never read the tracker for gating,
  // as defense in depth: an exhausted tracker (however it's exhausted) must
  // never stop convergence from swapping cards.
  it('converges even when the BudgetTracker is exhausted/negative (krenko-shaped repro)', async () => {
    const state = makeState();
    const tracker = new BudgetTracker(-50, 5, 'USD'); // already deep in the red
    expect(tracker.getEffectiveCap(null)).toBe(EXHAUSTED_CAP); // floor tier: not $0, not uncapped

    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, budgetTracker: tracker })
    );

    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(state.usedNames.has('Pricey Card')).toBe(false);
  });

  it('does not gate a replacement on the static maxCardPrice either — only strictly-cheaper matters', async () => {
    // maxCardPrice is no longer part of BudgetConvergeContext at all (the
    // whole per-card cap concept is out of scope for a convergence swap —
    // see the phase's header comment); this just pins that a pricier-than-cap
    // but still cheaper-than-cut candidate is not rejected on some other path.
    const state = makeState();
    const map = poolScryfallMap();
    map.set('Cheap Alt A', scryfallCard('Cheap Alt A', '25')); // still < $30 cut price
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );
    expect(result.applied).toBeGreaterThanOrEqual(1);
  });

  it('credits the tracker back for the cut card, not just deducting the replacement', async () => {
    const state = makeState();
    const tracker = new BudgetTracker(1000, 5, 'USD');
    const cardsBefore = tracker.cardsRemaining;

    await applyBudgetConvergence(state, baseCtx({ deckBudget: 40, budgetTracker: tracker }));

    // Pricey Card ($30) cut, Cheap Alt A ($2) added: -2 (deduct on add) + 30
    // (credit on cut) = net +28 — the tracker must not just drift ever-more
    // negative across swaps.
    expect(tracker.remainingBudget).toBeCloseTo(1028, 2);
    // A swap is a lateral 1-for-1 — cardsRemaining nets to zero change.
    expect(tracker.cardsRemaining).toBe(cardsBefore);
  });

  it('reports a finalTotal matching an independent recomputation over the final deck (parity with deckGenerator.ts)', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(result.finalTotal).toBe(totalOf(state));
  });

  it('gates candidates on color identity', async () => {
    const state = makeState();
    const map = poolScryfallMap();
    for (const [name, card] of map) map.set(name, { ...card, color_identity: ['B'] });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, scryfallCardMap: map })
    );
    // colorIdentity is [] (colorless commander) — no off-color candidate can be added.
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBeDefined();
  });

  it('gates candidates via the synergy-dependency guard (cardAllowed)', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, cardAllowed: () => false })
    );
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBeDefined();
  });

  it('gates candidates via salt-blocked names', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, isSaltBlocked: () => true })
    );
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBeDefined();
  });

  it('protects every card in a complete combo passed via detectedCombos (not just state.comboCardNames)', async () => {
    const state = makeState();
    const combo: DetectedCombo = {
      comboId: 'k',
      cards: ['Pricey Card', 'Mid Card'],
      results: ['Win the game'],
      isComplete: true,
      missingCards: [],
      deckCount: 200,
      bracket: 3,
      bracketTag: null,
      cardCount: 2,
    };
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, detectedCombos: [combo] })
    );
    // Both combo pieces survive — only Cheap Card ($2, already at the pool's
    // floor price) is left unprotected, and it has no strictly cheaper
    // alternative, so the deck can't converge.
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(state.usedNames.has('Mid Card')).toBe(true);
    expect(result.residualReason).toBeDefined();
  });

  it("gives way to the budget on a combo a take keeps: a take's cards are never hard (E1116)", async () => {
    // The same whole combo as above, held only by a take: the budget wins, and
    // the deck converges by trading the priciest piece.
    const state = makeState();
    state.takeProtected = new Map([
      ['Pricey Card', 'combo'],
      ['Mid Card', 'combo'],
    ]);
    const combo: DetectedCombo = {
      comboId: 'k',
      cards: ['Pricey Card', 'Mid Card'],
      results: ['Win the game'],
      isComplete: true,
      missingCards: [],
      deckCount: 200,
      bracket: 3,
      bracketTag: null,
      cardCount: 2,
    };
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, detectedCombos: [combo] })
    );
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(result.residualReason).toBeUndefined();
    expect(state.usedNames.has('Pricey Card')).toBe(false);
  });

  it('stops after a bounded number of swaps / rounds rather than looping forever', async () => {
    // Build a deck of many distinct priced cards with no cheaper alternative
    // available anywhere (pool is empty) — convergence must give up cleanly.
    const state = makeState();
    state.edhrecData = {
      cardlists: { allNonLand: [] },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 1 }));
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBe('no cheaper alternatives could be sourced offline');
  });

  it('names must-includes/combo pieces as the residual reason when everything left is protected', async () => {
    const state = makeState();
    state.mustIncludeNames = ['Pricey Card', 'Mid Card', 'Cheap Card'];
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 1,
        mustIncludeNames: new Set(['pricey card', 'mid card', 'cheap card']),
      })
    );
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBe(
      'every remaining card is protected or has no cheaper equivalent'
    );
  });

  it('names a generic reason when unprotected cards remain but no legal alternative exists', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 1, cardAllowed: () => false })
    );
    expect(result.applied).toBe(0);
    // E1147: "no cheaper alternative" was false whenever a cheaper card failed a
    // rule or a floor; the note says what stopped the swaps.
    expect(result.residualReason).toBe(
      "every cheaper card left saves under $0.50 or breaks one of the deck's build rules"
    );
  });

  it('says no cheaper card was found when the page has none cheaper than any card left (E1147)', async () => {
    const state = makeState({
      edhrecData: {
        cardlists: { allNonLand: [edhrecCard('Big Alt', 80)] },
      } as unknown as GenerationState['edhrecData'],
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 1,
        scryfallCardMap: new Map([['Big Alt', scryfallCard('Big Alt', '50')]]),
      })
    );
    expect(result.applied).toBe(0);
    expect(result.residualReason).toBe('no cheaper card was found for the cards left');
  });

  it('names only the swap limit this call reached (E1147)', async () => {
    // 30 creatures at $2, each with a $1 alternative, against $30: the first call
    // stops at the same-role limit and makes no value cut.
    const deck = Array.from({ length: 30 }, (_, i) =>
      scryfallCard(`Pick ${i}`, '2', { type_line: 'Creature' })
    );
    const page = Array.from({ length: 30 }, (_, i) => ({
      ...edhrecCard(`Alt ${i}`, 10),
      primary_type: 'Creature',
    }));
    const state = makeState({
      usedNames: new Set(deck.map((c) => c.name)),
      categories: { ...makeState().categories, synergy: deck },
      edhrecData: { cardlists: { allNonLand: page } } as unknown as GenerationState['edhrecData'],
    });
    const map = new Map(
      page.map((c) => [c.name, scryfallCard(c.name, '1', { type_line: 'Creature' })])
    );
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 30, scryfallCardMap: map })
    );
    expect(result.applied).toBe(MAX_BUDGET_SWAPS);
    expect(result.residualReason).toBe('the swaps stopped at the limit of 20 same-role swaps');
  });

  it('does not word the residual reason as if partial progress happened, even at 0 swaps', async () => {
    // The exact bug from the live eval: "the rest is..." implies something
    // already converged. With 0 swaps the wording must not say "the rest".
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 1, cardAllowed: () => false })
    );
    expect(result.applied).toBe(0);
    expect(result.residualReason).not.toMatch(/\bthe rest\b/i);
  });

  // ── Round 4 fixes (E79) ──────────────────────────────────────────────────
  // A live eval on Atraxa (dense superfriends/counters synergy) still hit 0
  // swaps after round 3 — the flat isProtected union effectively protected
  // the whole deck. These tests pin the tiered hard/soft split and the
  // budget-pool candidate-source merge that fixed it.

  it('converges even when every nonland card is load-bearing (soft protections yield in stage 2)', async () => {
    vi.mocked(isLoadBearing).mockReturnValue(true);
    const state = makeState();
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 40 }));
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(result.residualReason).toBeUndefined();
    vi.mocked(isLoadBearing).mockReturnValue(false);
  });

  it('hard protections survive even while stage 2 cuts a soft-protected card right next to them', async () => {
    vi.mocked(isAltWinCard).mockImplementation((c) => (c as ScryfallCard).name === 'Pricey Card');
    vi.mocked(isLoadBearing).mockImplementation((c) => (c as ScryfallCard).name === 'Mid Card');
    const state = makeState();
    // Pricey Card ($30): the ONLY alt-win card → hard (last-wincon floor).
    // Mid Card ($15): load-bearing → soft, yields once needed.
    // Cheap Card ($2): unprotected throughout.
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 20 }));
    expect(state.usedNames.has('Pricey Card')).toBe(true); // hard floor: never touched
    expect(state.usedNames.has('Mid Card')).toBe(false); // soft: yielded once stage 1 wasn't enough
    expect(result.applied).toBeGreaterThanOrEqual(1);
    vi.mocked(isAltWinCard).mockReturnValue(false);
    vi.mocked(isLoadBearing).mockReturnValue(false);
  });

  it('discloses which soft protection yielded in the swap reason string', async () => {
    vi.mocked(isLoadBearing).mockImplementation((c) => (c as ScryfallCard).name === 'Pricey Card');
    const state = makeState();
    // Tight enough that Mid + Cheap alone can't reach it, forcing stage 2 to
    // cut the (soft) load-bearing Pricey Card too.
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 20 }));
    const pricey = result.repairs.find((r) => r.cut === 'Pricey Card');
    expect(pricey?.reason).toBe(
      'Saves $27.00: similar card type. Cut a synergy engine piece to fit your budget.'
    );
    vi.mocked(isLoadBearing).mockReturnValue(false);
  });

  it('never falls back to same-type/any for a role-bearing cut card when the same-role tier is empty', async () => {
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      name === 'Pricey Card' ? 'ramp' : null
    );
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 40,
        // Force Pricey Card to be the only cuttable candidate.
        mustIncludeNames: new Set(['mid card', 'cheap card']),
      })
    );
    // Pricey Card is ramp-tagged, but the pool has zero ramp candidates
    // (Cheap Alt A/B/C are role-null) — must decline outright, never cross
    // into the same-type ('Artifact') fallback.
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.applied).toBe(0);
    vi.mocked(getCardRole).mockReturnValue(null);
  });

  it('merges ctx.fetchBudgetPool candidates into the replacement pool', async () => {
    const state = makeState();
    const budgetCard = scryfallCard('Budget Alt', '1'); // cheaper than anything in the standard pool
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 40,
        fetchBudgetPool: async () => ({
          pool: [edhrecCard('Budget Alt', 95)], // highest priority — wins the shortlist
          scryfallMap: new Map([['Budget Alt', budgetCard]]),
        }),
      })
    );
    expect(state.usedNames.has('Budget Alt')).toBe(true);
    expect(result.applied).toBeGreaterThanOrEqual(1);
  });

  // E1046: stage 3 cut the priciest kept card first. A better-played
  // replacement saved a few cents less, the stage made one more cut, and it
  // took a staple (Hobgoblin Bandit Lord in Krenko $50).
  it('cuts the kept card whose trade gives up the least play, not the priciest', async () => {
    const state = makeState();
    state.categories.synergy = [scryfallCard('Staple A', '4'), scryfallCard('Staple B', '3')];
    state.usedNames = new Set(['Staple A', 'Staple B']);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Staple A', 70),
          edhrecCard('Staple B', 45),
          edhrecCard('Played Alt', 40),
          edhrecCard('Unplayed Alt', 20),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 6.5, // $7 deck: one trade closes it
        scryfallCardMap: new Map([
          ['Played Alt', scryfallCard('Played Alt', '1')],
          ['Unplayed Alt', scryfallCard('Unplayed Alt', '0.10')],
        ]),
      })
    );
    // Staple B -> Played Alt gives up 5 points for $2; any trade of Staple A, 30+ for $3.
    expect(result.repairs).toEqual([
      expect.objectContaining({ cut: 'Staple B', added: 'Played Alt' }),
    ]);
  });

  // E1046 (user ruling 2026-10-28): Sythis $25 gave up six 47-76% enchantresses
  // in stage 3 and still ended $3.95 over budget. A deck its trades can't bring
  // under budget keeps its staples while it stays within 25% over.
  const unreachable = (deckBudget: number) => {
    const state = makeState();
    state.categories.synergy = [scryfallCard('Staple A', '4')];
    state.usedNames = new Set(['Staple A']);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Staple A', 70), edhrecCard('Played Alt', 40)] },
    } as unknown as GenerationState['edhrecData'];
    const ctx = baseCtx({
      deckBudget,
      scryfallCardMap: new Map([['Played Alt', scryfallCard('Played Alt', '3.40')]]),
    });
    return { state, run: () => applyBudgetConvergence(state, ctx) };
  };

  it('keeps a staple when its trade cannot reach the budget and the deck is within 25% over', async () => {
    const { state, run } = unreachable(3.3); // $4 deck, the one trade saves $0.60
    expect((await run()).repairs).toEqual([]);
    expect(state.usedNames.has('Staple A')).toBe(true);
    // The whole-deck search reads this and keeps it too.
    expect(state.budgetKeepsStaples).toBe(true);
  });

  it('trades a staple down to 25% over when the deck is further over than that', async () => {
    const { run } = unreachable(3); // $4 is a third over; $3.40 is within $3.75
    expect((await run()).repairs).toEqual([
      expect.objectContaining({ cut: 'Staple A', added: 'Played Alt' }),
    ]);
  });

  // E1046: stage 3 leaves a budget step of headroom for later passes, but only
  // for free; the margin cost Talrand $25 Archmage Emeritus (57%).
  it('takes the headroom under budget only with trades that lose no play', async () => {
    const state = makeState();
    state.categories.synergy = [scryfallCard('Staple A', '4'), scryfallCard('Staple B', '3')];
    state.usedNames = new Set(['Staple A', 'Staple B']);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Staple A', 70),
          edhrecCard('Staple B', 45),
          edhrecCard('Played Alt', 40),
          edhrecCard('Equal Alt', 45),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 6.7, // $7 deck; B -> Equal Alt ($6.40) fits, A -> Played Alt would add margin
        scryfallCardMap: new Map([
          ['Played Alt', scryfallCard('Played Alt', '3.40')],
          ['Equal Alt', scryfallCard('Equal Alt', '2.40')],
        ]),
      })
    );
    expect(result.repairs).toEqual([
      expect.objectContaining({ cut: 'Staple B', added: 'Equal Alt' }),
    ]);
    expect(state.usedNames.has('Staple A')).toBe(true);
  });

  // E1046: stage 3 took the cheapest card in the priority band: Mistblade
  // Shinobi (62% of Yuriko budget decks) left for Theorix Charm (1.5%).
  it('replaces a kept card with the candidate that loses the least play per dollar', async () => {
    const state = makeState();
    state.categories.synergy = [
      scryfallCard("Enchantress's Presence", '3'),
      scryfallCard('Mid Card', '0.20'),
    ];
    state.usedNames = new Set(["Enchantress's Presence", 'Mid Card']);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard("Enchantress's Presence", 87)] },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 2.5, // $3.20 deck, $0.70 over: nothing undercuts Mid Card
        scryfallCardMap: new Map(),
        fetchBudgetPool: async () => ({
          pool: [
            edhrecCard("Enchantress's Presence", 76),
            // Priority 75 against Played Swap's 60: inside the band, and cheapest.
            { ...edhrecCard('Angelic Gift', 15), synergy: 0.6 },
            edhrecCard('Played Swap', 60),
          ],
          scryfallMap: new Map([
            ['Angelic Gift', scryfallCard('Angelic Gift', '0.30')],
            ['Played Swap', scryfallCard('Played Swap', '1.00')],
          ]),
        }),
      })
    );
    // Angelic Gift gives up 61 points for $2.70 (22.6 a dollar), Played Swap 16 for $2 (8).
    expect(result.repairs).toEqual([
      expect.objectContaining({ cut: "Enchantress's Presence", added: 'Played Swap' }),
    ]);
  });

  // E1046: Krenko $100 cut Conspicuous Snoop, brought it back for Skullclamp,
  // then cut it again: two swaps spent and the same staple lost twice.
  it('never brings back a card it cut earlier in the same call', async () => {
    const state = makeState();
    state.categories.synergy = [scryfallCard('Cut First', '4'), scryfallCard('Soft Pick', '10')];
    state.usedNames = new Set(['Cut First', 'Soft Pick']);
    state.comboCardNames = new Set(['Soft Pick']); // soft: goes only in stage 2
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Cut First', 30), // in Soft Pick's band (28+)
          edhrecCard('Soft Pick', 10),
          edhrecCard('Other Alt', 35),
          edhrecCard('Cheap Alt', 50),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 5,
        scryfallCardMap: new Map([
          ['Cut First', scryfallCard('Cut First', '4')],
          ['Other Alt', scryfallCard('Other Alt', '6')],
          ['Cheap Alt', scryfallCard('Cheap Alt', '0.50')],
        ]),
      })
    );
    // Without the rule, Soft Pick's cheapest in-band candidate is Cut First ($4).
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Cut First', 'Cheap Alt'],
      ['Soft Pick', 'Other Alt'],
    ]);
  });

  it('soft-fails to the standard pool when ctx.fetchBudgetPool throws', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 40,
        fetchBudgetPool: async () => {
          throw new Error('network down');
        },
      })
    );
    // The fetch failure never breaks generation — still converges via the
    // standard pool.
    expect(result.finalTotal).toBeLessThanOrEqual(40);
    expect(state.usedNames.has('Cheap Alt A')).toBe(true);
  });

  it('soft-fails to the standard pool when ctx.fetchBudgetPool resolves null', async () => {
    const state = makeState();
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 40, fetchBudgetPool: async () => null })
    );
    expect(result.finalTotal).toBeLessThanOrEqual(40);
  });

  it('never calls fetchBudgetPool when the deck is already under budget (no wasted network call)', async () => {
    const state = makeState();
    const spy = vi.fn(async () => null);
    await applyBudgetConvergence(state, baseCtx({ deckBudget: 1000, fetchBudgetPool: spy }));
    expect(spy).not.toHaveBeenCalled();
  });

  // E128: ignoreOwnedBudget must make an owned card genuinely invisible to
  // budget convergence — neither counted toward the total nor evicted.
  describe('ignoreOwnedBudget ownership awareness (E128)', () => {
    // collectionStrategy is 'partial' (not 'full'/'available') so ownedOnly
    // stays false and findReplacement's candidate pool isn't ALSO restricted
    // to owned-only — these tests isolate ignoreOwnedBudget's own effect.
    function stateWithOwnedPricey(collectionNames: Set<string>): GenerationState {
      const state = makeState();
      state.context = { ...state.context, collectionNames };
      state.cfg = { ...state.cfg, collectionStrategy: 'partial' };
      return state;
    }

    it('excludes an ignore-owned-budget card from the deck total', async () => {
      // Pricey Card ($30) is owned + ignored — total should be 15 + 2 = 17
      // (plus the fixture's nominal $0.05 basic land), under the $20 budget
      // with zero swaps needed.
      const state = stateWithOwnedPricey(new Set(['Pricey Card']));
      const result = await applyBudgetConvergence(
        state,
        baseCtx({ deckBudget: 20, ignoreOwnedBudget: true })
      );
      expect(result.applied).toBe(0);
      expect(result.finalTotal).toBeCloseTo(17.05);
      expect(state.usedNames.has('Pricey Card')).toBe(true);
    });

    it('never evicts an ignore-owned-budget card to make room, even when it would otherwise be the obvious cut', async () => {
      // Without the fix Pricey Card ($30, highest price) would be the
      // priciest-first eviction target; with ignoreOwnedBudget it's hard
      // protected and Mid Card is cut instead to reach budget.
      const state = stateWithOwnedPricey(new Set(['Pricey Card']));
      const result = await applyBudgetConvergence(
        state,
        baseCtx({ deckBudget: 10, ignoreOwnedBudget: true })
      );
      expect(state.usedNames.has('Pricey Card')).toBe(true);
      expect(result.finalTotal).toBeLessThanOrEqual(10);
    });

    it('still counts an owned card toward the total when ignoreOwnedBudget is off', async () => {
      const state = stateWithOwnedPricey(new Set(['Pricey Card']));
      const result = await applyBudgetConvergence(
        state,
        baseCtx({ deckBudget: 20, ignoreOwnedBudget: false })
      );
      expect(result.applied).toBeGreaterThanOrEqual(1);
      expect(state.usedNames.has('Pricey Card')).toBe(false);
    });
  });

  // A must-include with no resolvable price is the one way a non-exempt
  // unpriced card reaches this pass (every other picker gates on price) —
  // totalNow() has no real number for it and has to sum it as $0, so the
  // residual note must say so rather than implying an exhaustive total.
  it('flags an unpriced non-exempt card in the residual reason instead of silently summing it as $0', async () => {
    const state = makeState();
    state.categories.synergy.push(scryfallCard('Mystery Card', null));
    state.usedNames.add('Mystery Card');
    // No cheaper alternative exists under $2 (POOL's cheapest is Cheap Alt A
    // at $2, not strictly cheaper than Cheap Card's $2) — forces a residual.
    const result = await applyBudgetConvergence(state, baseCtx({ deckBudget: 1 }));
    expect(result.residualReason).toBeDefined();
    expect(result.residualReason).toContain('Mystery Card');
    expect(result.residualReason).toContain('no price data and');
  });
});

// E1044: when no cheaper same-role card is left, the value cut trades the card
// with the least play per dollar for a cheaper one played at least as often.
describe('applyBudgetConvergence value cut (E1044)', () => {
  const roles: Record<string, 'ramp' | 'removal'> = {
    'Pricey Card': 'ramp',
    'Cheap Removal': 'removal',
  };
  const withRemoval = (inclusion: number, alts: boolean) => {
    const map = poolScryfallMap();
    map.set('Cheap Removal', scryfallCard('Cheap Removal', '1'));
    return {
      pool: [...(alts ? POOL : []), edhrecCard('Cheap Removal', inclusion)],
      map,
    };
  };
  // Pricey Card is the deck's one ramp card, and roles are counted from the
  // deck: a ramp target of 0 leaves it spare, a target of 1 does not.
  const run = async (opts: {
    rampTarget: number;
    removalInclusion: number;
    pricyInclusion?: number;
  }) => {
    vi.mocked(getCardRole).mockImplementation((name: string) => roles[name] ?? null);
    // With a play rate on the cut card, the role-free alternatives (60-80%) leave
    // the pool so the only candidate is the removal spell.
    const { pool, map } = withRemoval(opts.removalInclusion, opts.pricyInclusion === undefined);
    if (opts.pricyInclusion !== undefined)
      pool.push(edhrecCard('Pricey Card', opts.pricyInclusion));
    const state = makeState({
      edhrecData: { cardlists: { allNonLand: pool } } as unknown as GenerationState['edhrecData'],
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget: 40,
        scryfallCardMap: map,
        // Only Pricey Card can leave, and the pool holds no cheaper ramp card.
        mustIncludeNames: new Set(['mid card', 'cheap card']),
        roleTargets: { ramp: opts.rampTarget, removal: 2, boardwipe: 1, cardDraw: 3 },
      })
    );
    vi.mocked(getCardRole).mockReturnValue(null);
    return { state, result };
  };

  it('cuts a card from a role over its target for a cheaper card in a role the deck is short of', async () => {
    const { state, result } = await run({ rampTarget: 0, removalInclusion: 50 });
    expect(state.usedNames.has('Pricey Card')).toBe(false);
    expect(state.usedNames.has('Cheap Removal')).toBe(true);
    expect(result.repairs).toEqual([
      { cut: 'Pricey Card', added: 'Cheap Removal', reason: 'Saves $29.00: similar card type' },
    ]);
    expect(result.residualReason).toBeUndefined();
  });

  it('leaves a role card in place when its role is not over target', async () => {
    const { state, result } = await run({ rampTarget: 1, removalInclusion: 50 });
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.applied).toBe(0);
  });

  it('never trades for a card played less often', async () => {
    const { state, result } = await run({
      rampTarget: 0,
      removalInclusion: 10,
      pricyInclusion: 30,
    });
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.applied).toBe(0);
  });

  it('cuts the least play per dollar first, not the priciest card', async () => {
    // Played Card ($20, 30%) and Unplayed Card ($10, 0%): the $10 card goes
    // first. The pool holds no ramp card, so no same-role swap exists and
    // only the value cut runs.
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      name === 'Cheap Removal' ? 'removal' : name.endsWith('Played Card') ? 'ramp' : null
    );
    const map = new Map<string, ScryfallCard>([
      ['Cheap Removal', scryfallCard('Cheap Removal', '1')],
    ]);
    const state = makeState({
      usedNames: new Set(['Played Card', 'Unplayed Card']),
      categories: {
        ...makeState().categories,
        synergy: [scryfallCard('Played Card', '20'), scryfallCard('Unplayed Card', '10')],
      },
      edhrecData: {
        cardlists: {
          allNonLand: [edhrecCard('Played Card', 30), edhrecCard('Cheap Removal', 35)],
        },
      } as unknown as GenerationState['edhrecData'],
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget: 25,
        scryfallCardMap: map,
        roleTargets: { ramp: 0, removal: 2, boardwipe: 1, cardDraw: 3 },
      })
    );
    vi.mocked(getCardRole).mockReturnValue(null);
    expect(result.repairs.map((r) => r.cut)).toEqual(['Unplayed Card']);
    expect(state.usedNames.has('Played Card')).toBe(true);
  });

  it('takes a saving under the same-role floor only as a value cut', async () => {
    // A $0.70 0%-play card for a $0.45 card: saves $0.25, under the $0.50
    // MIN_SAVINGS stages 1-3 hold, over the value cut's $0.10.
    const state = makeState({
      categories: {
        ...makeState().categories,
        synergy: [
          scryfallCard('Pricey Card', '0.70'),
          scryfallCard('Mid Card', '15'),
          scryfallCard('Cheap Card', '2'),
        ],
      },
      edhrecData: {
        cardlists: { allNonLand: [edhrecCard('Budget Pick', 5)] },
      } as unknown as GenerationState['edhrecData'],
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget: 17.6,
        scryfallCardMap: new Map([['Budget Pick', scryfallCard('Budget Pick', '0.45')]]),
        mustIncludeNames: new Set(['mid card', 'cheap card']),
        roleTargets: { ramp: 3, removal: 2, boardwipe: 1, cardDraw: 3 },
      })
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Pricey Card', 'Budget Pick']]);
    expect(result.residualReason).toBeUndefined();
  });

  it('stops cutting a role once it reaches its target, within one round', async () => {
    // Two ramp cards against a target of 1: one may leave, not both.
    vi.mocked(getCardRole).mockImplementation((name: string) =>
      name.startsWith('Rock') ? 'ramp' : null
    );
    const state = makeState({
      usedNames: new Set(['Rock A', 'Rock B']),
      categories: {
        ...makeState().categories,
        synergy: [scryfallCard('Rock A', '10'), scryfallCard('Rock B', '9')],
      },
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget: 5,
        roleTargets: { ramp: 1, removal: 2, boardwipe: 1, cardDraw: 3 },
      })
    );
    vi.mocked(getCardRole).mockReturnValue(null);
    expect(result.repairs.map((r) => r.cut)).toHaveLength(1);
    expect(state.categories.synergy.filter((c) => c.name.startsWith('Rock'))).toHaveLength(1);
  });

  it('never seats a second copy of a card usedNames lost track of', async () => {
    // After the whole-deck search usedNames can miss a seated card; the deck
    // is the truth (Tatyova pdh seated a second Studious First-Year).
    const state = makeState({
      usedNames: new Set(['Pricey Card']),
      categories: {
        ...makeState().categories,
        synergy: [
          scryfallCard('Pricey Card', '30'),
          scryfallCard('Mid Card', '15'),
          scryfallCard('Cheap Alt A', '2'),
        ],
      },
    });
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget: 40,
        mustIncludeNames: new Set(['mid card']),
        roleTargets: { ramp: 3, removal: 2, boardwipe: 1, cardDraw: 3 },
      })
    );
    const names = Object.values(state.categories)
      .flat()
      .map((c) => c.name);
    expect(names.filter((n) => n === 'Cheap Alt A')).toHaveLength(1);
    expect(result.repairs.map((r) => r.added)).not.toContain('Cheap Alt A');
  });

  it('never value-cuts a protection piece', async () => {
    vi.mocked(readsAsProtection).mockImplementation(
      (c) => (c as ScryfallCard).name === 'Pricey Card'
    );
    const { state, result } = await run({ rampTarget: 0, removalInclusion: 50 });
    vi.mocked(readsAsProtection).mockReturnValue(false);
    expect(state.usedNames.has('Pricey Card')).toBe(true);
    expect(result.applied).toBe(0);
  });
});

// E1044 stage 5: still over once every spell swap is spent, a land that only
// fixes mana leaves for a basic, priciest first.
describe('applyBudgetConvergence land stage (E1044)', () => {
  const land = (name: string, price: string, produced: string[], oracle: string) =>
    scryfallCard(name, price, {
      type_line: 'Land',
      cmc: 0,
      produced_mana: produced,
      oracle_text: oracle,
      color_identity: produced,
    });
  const basic = (name: string, color: string) =>
    scryfallCard(name, '0.05', {
      type_line: `Basic Land — ${name}`,
      cmc: 0,
      produced_mana: [color],
      oracle_text: `({T}: Add {${color}}.)`,
    });
  const run = async (
    lands: ScryfallCard[],
    deckBudget: number,
    {
      withBasics = true,
      spellText = '',
      colors = ['B', 'G'],
      landInclusion,
      spares,
      pinned = [],
      banned = [],
      synergy = {},
    }: {
      withBasics?: boolean;
      spellText?: string;
      colors?: string[];
      landInclusion?: number;
      spares?: ScryfallCard[];
      pinned?: string[];
      banned?: string[];
      /** EDHREC synergy of a land on the commander's page, by name. */
      synergy?: Record<string, number>;
    } = {}
  ) => {
    const state = makeState({
      context: {
        ...makeState().context,
        colorIdentity: colors,
      },
      categories: {
        ...makeState().categories,
        lands,
        // Every spell is pinned, so no spell swap can help.
        synergy: [
          scryfallCard('Pricey Card', '30', { mana_cost: '{G}{G}{B}', oracle_text: spellText }),
          scryfallCard('Mid Card', '15', { mana_cost: '{G}', oracle_text: spellText }),
          scryfallCard('Cheap Card', '2', { mana_cost: '{G}', oracle_text: spellText }),
          scryfallCard('Free Card', '0', { mana_cost: '{B}', oracle_text: spellText }),
        ],
      },
      edhrecData: {
        cardlists: {
          allNonLand: POOL,
          lands: lands.map((l) => ({
            ...edhrecCard(l.name, landInclusion ?? 10),
            synergy: synergy[l.name],
          })),
        },
      } as unknown as GenerationState['edhrecData'],
    });
    for (const name of banned) state.bannedCards.add(name);
    const basics = new Map([
      ['Forest', basic('Forest', 'G')],
      ['Swamp', basic('Swamp', 'B')],
    ]);
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        lastResort: true,
        deckBudget,
        mustIncludeNames: new Set([
          'pricey card',
          'mid card',
          'cheap card',
          'free card',
          ...pinned,
        ]),
        getBasicLand: withBasics ? async (n: string) => basics.get(n) ?? null : undefined,
        landSpares: spares,
      })
    );
    return { state, result };
  };
  const dual = (name: string, price: string) =>
    land(name, price, ['B', 'G'], 'This land enters tapped.\n{T}: Add {B} or {G}.');

  it('swaps the priciest fixing land for the basic the spells need most, and stops once under', async () => {
    const lands = [dual('Woodland Cemetery', '0.61'), dual('Twilight Mire', '0.40')];
    // Spells $47 + lands $1.01 = $48.01; $47.50 needs one land swap.
    const { state, result } = await run(lands, 47.5);
    expect(result.repairs).toEqual([
      {
        cut: 'Woodland Cemetery',
        added: 'Forest',
        reason: 'Saves $0.56: a basic for a land that only fixes mana, to fit your budget.',
      },
    ]);
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Forest', 'Twilight Mire']);
    expect(result.residualReason).toBeUndefined();
  });

  // E1147: they go only for the same-role stages' full saving ($0.50 here), never
  // for the value cut's pennies.
  it('keeps a utility land and a land doing the deck plan for a saving under the step', async () => {
    const lands = [
      land('Reliquary Tower', '0.50', ['C'], 'You have no maximum hand size.\n{T}: Add {C}.'),
      land(
        'Strip Mine',
        '0.54',
        ['C'],
        '{T}: Add {C}.\n{T}, Sacrifice this land: Destroy target land.'
      ),
    ];
    // Four spells that destroy lands make land removal the deck's plan.
    const { state, result } = await run(lands, 47.5, { spellText: 'Destroy target land.' });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Reliquary Tower', 'Strip Mine']);
    expect(result.repairs).toEqual([]);
    expect(result.residualReason).toBeDefined();
  });

  it('keeps the lands that reach three colors in a three-color deck for a saving under the step', async () => {
    const lands = [
      land(
        'Command Tower',
        '0.54',
        ['B', 'G', 'U'],
        "{T}: Add one mana of any color in your commander's color identity."
      ),
      land(
        'Evolving Wilds',
        '0.50',
        [],
        '{T}, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'
      ),
      dual('Twilight Mire', '0.40'),
    ];
    const { state, result } = await run(lands, 47.5, { colors: ['B', 'G', 'U'] });
    expect(result.repairs.map((r) => r.cut)).toEqual(['Twilight Mire']);
    expect(state.categories.lands.map((l) => l.name)).toContain('Command Tower');
    expect(state.categories.lands.map((l) => l.name)).toContain('Evolving Wilds');
  });

  it('never takes a cycling land, a staple land, or a nonbasic in a one-color deck for a saving under the step', async () => {
    const cycler = land(
      'Forgotten Grove',
      '0.54',
      ['B', 'G'],
      '{T}: Add {B} or {G}.\nCycling {G} ({G}, Discard this card: Draw a card.)'
    );
    const staple = dual('Woodland Cemetery', '0.54');
    const lands = [cycler, staple, dual('Twilight Mire', '0.40')];
    const { state } = await run(lands, 47.5);
    // The staple's inclusion comes from the commander's EDHREC land list.
    expect(state.categories.lands.map((l) => l.name)).toContain('Forgotten Grove');
    const withStaple = await run([staple], 47.5, { landInclusion: 54 });
    expect(withStaple.state.categories.lands.map((l) => l.name)).toEqual(['Woodland Cemetery']);
    const mono = await run([land('Castle Embereth', '0.54', ['G'], '{T}: Add {G}.')], 47.5, {
      colors: ['G'],
    });
    expect(mono.result.repairs).toEqual([]);
  });

  // E1147: Atraxa $100 stayed over budget with a $51.93 Urborg and a $43 Nykthos
  // seated, and the note said no cheaper alternative was left.
  const urborg = () =>
    land(
      'Urborg, Tomb of Yawgmoth',
      '51.93',
      ['B'],
      'Each land is a Swamp in addition to its other land types.'
    );
  const nykthos = () =>
    land(
      'Nykthos, Shrine to Nyx',
      '43.00',
      ['C'],
      '{T}: Add {C}.\n{2}, {T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.'
    );

  it('swaps a pricey land the deck plays for more than its colors for a cheaper fixing land left out', async () => {
    const { state, result } = await run([urborg()], 60, {
      spares: [dual('Woodland Cemetery', '0.61')],
    });
    expect(result.repairs).toEqual([
      {
        cut: 'Urborg, Tomb of Yawgmoth',
        added: 'Woodland Cemetery',
        reason: 'Saves $51.32: a cheaper fixing land, to fit your budget.',
      },
    ]);
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Woodland Cemetery']);
    expect(result.finalTotal).toBeLessThanOrEqual(60);
    expect(result.residualReason).toBeUndefined();
  });

  it('takes a basic of its color when no fitting land left out is cheaper', async () => {
    const { state, result } = await run([urborg()], 60);
    expect(result.repairs).toEqual([
      {
        cut: 'Urborg, Tomb of Yawgmoth',
        added: 'Swamp',
        reason: 'Saves $51.88: a basic in place of a pricier land, to fit your budget.',
      },
    ]);
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Swamp']);
  });

  it('cuts the least play per dollar first and stops once under', async () => {
    // $141.93 against $100: either land alone brings it under; Urborg has the
    // least play per dollar of the two.
    const { state, result } = await run([nykthos(), urborg()], 100);
    expect(result.repairs.map((r) => r.cut)).toEqual(['Urborg, Tomb of Yawgmoth']);
    expect(state.categories.lands.map((l) => l.name)).toContain('Nykthos, Shrine to Nyx');
  });

  it('never cuts a must-include land, and then says every card left is protected', async () => {
    const { state, result } = await run([urborg()], 60, { pinned: ['urborg, tomb of yawgmoth'] });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Urborg, Tomb of Yawgmoth']);
    expect(result.residualReason).toBe(
      'every remaining card is protected or has no cheaper equivalent'
    );
  });

  it('names a land a cheaper one could still replace past the land swap limit', async () => {
    const lands = Array.from({ length: 10 }, (_, i) => dual(`Dual ${i + 1}`, '5.00'));
    // $97 against $48: every land swap saves $4.95, the eight allowed leave it over.
    const { state, result } = await run(lands, 48);
    expect(result.repairs).toHaveLength(8);
    expect(result.residualReason).toBe(
      'Dual 9 ($5.00) and 1 more land could still go for a cheaper land, past the limit of 8 land swaps'
    );
    expect(state.categories.lands.map((l) => l.name)).toContain('Dual 9');
  });

  // E1147, the generator's two budget calls on a plain Atraxa $100 build: the
  // same-role stages, then the last resort after the search. Two spells with no
  // cheaper card on the page, a $51.93 Urborg and a $43 Nykthos seated, seven
  // fitting duals at $0.26-0.61 left out. On main the deck stayed over budget
  // and the note said no cheaper alternative was left for the remaining cards.
  it('Atraxa $100: a pricey land goes for a cheaper dual and the build comes in under budget', async () => {
    const colors = ['W', 'U', 'B', 'G'];
    const twoColor = (name: string, price: string, pair: string[]) =>
      land(name, price, pair, `{T}: Add {${pair[0]}} or {${pair[1]}}.`);
    const spares = [
      twoColor('Morphic Pool', '0.61', ['U', 'B']),
      twoColor('Sunken Hollow', '0.45', ['U', 'B']),
      twoColor('Choked Estuary', '0.40', ['U', 'B']),
      twoColor('Llanowar Wastes', '0.33', ['B', 'G']),
      twoColor('Caves of Koilos', '0.30', ['W', 'B']),
      twoColor('Yavimaya Coast', '0.28', ['G', 'U']),
      twoColor('Adarkar Wastes', '0.26', ['W', 'U']),
    ];
    const lands = [
      urborg(),
      nykthos(),
      ...['Swamp', 'Forest', 'Island', 'Plains'].map((n, i) => basic(n, ['B', 'G', 'U', 'W'][i])),
    ];
    const state = makeState({
      context: { ...makeState().context, colorIdentity: colors },
      usedNames: new Set(['Spell A', 'Spell B', ...lands.map((l) => l.name)]),
      categories: {
        ...makeState().categories,
        lands,
        synergy: [
          scryfallCard('Spell A', '20', { mana_cost: '{B}{G}' }),
          scryfallCard('Spell B', '15', { mana_cost: '{W}{U}' }),
        ],
      },
      edhrecData: {
        cardlists: {
          // A page whose other cards cost more than these spells save.
          allNonLand: [edhrecCard('Spell A', 30), edhrecCard('Spell B', 30)],
          lands: [
            edhrecCard('Urborg, Tomb of Yawgmoth', 31),
            edhrecCard('Nykthos, Shrine to Nyx', 9),
          ],
        },
      } as unknown as GenerationState['edhrecData'],
    });
    const basics = new Map(
      lands.filter((l) => l.type_line.startsWith('Basic')).map((l) => [l.name, l])
    );
    const ctx = baseCtx({
      deckBudget: 100,
      getBasicLand: async (n: string) => basics.get(n) ?? null,
      landSpares: spares,
    });
    const first = await convergeBudget(state, ctx);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: undefined,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    expect(totalOf(state)).toBeLessThanOrEqual(100);
    expect(tally.budgetResidualReason).toBeUndefined();
    // Nykthos (9% of decks, $43) is the least play per dollar; one swap fits,
    // and among the duals that reach the budget the cheapest goes in.
    expect(tally.budgetRepairs.map((r) => [r.cut, r.added])).toEqual([
      ['Nykthos, Shrine to Nyx', 'Adarkar Wastes'],
    ]);
  });

  // E1147 B1: a $25 budget is a hard line. Lathril, Sythis, Yuriko and Atraxa
  // $25 took duals for duals and ended $0.10-0.61 further over than with basics.
  it('takes the basic over a cheaper dual that leaves the deck over budget', async () => {
    // $47.61 against $47.30: the dual saves $0.21 (still over), the Forest $0.56.
    const { state, result } = await run([dual('Woodland Cemetery', '0.61')], 47.3, {
      spares: [dual('Twilight Mire', '0.40')],
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Woodland Cemetery', 'Forest']]);
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Forest']);
    expect(result.residualReason).toBeUndefined();
  });

  it('takes the cheaper dual when the deck reaches the budget with it', async () => {
    const { result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      spares: [dual('Twilight Mire', '0.40')],
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Woodland Cemetery', 'Twilight Mire'],
    ]);
  });

  // E1147 C1, mirroring the spell side: a land the deck's plan uses, or one the
  // commander's page plays it for, never goes in a plain build; a staple, wide
  // fixer or utility land goes only above the budget's per-card share (no budget
  // tracker here, so 99 slots: $3.84 at $47.50, $4.04 at $50).
  it('never cuts a land the deck plan uses, however pricey, and names it', async () => {
    const stripMine = land(
      'Strip Mine',
      '30.00',
      ['C'],
      '{T}: Add {C}.\n{T}, Sacrifice this land: Destroy target land.'
    );
    const { state, result } = await run([stripMine], 60, { spellText: 'Destroy target land.' });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Strip Mine']);
    expect(result.residualReason).toBe(
      "every remaining card is protected or has no cheaper equivalent. Strip Mine stays: the deck's plan uses it"
    );
  });

  it("never cuts a land the commander's page plays it for", async () => {
    const { state } = await run([nykthos()], 60, {
      synergy: { 'Nykthos, Shrine to Nyx': 0.42 },
    });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Nykthos, Shrine to Nyx']);
  });

  it('cuts a staple land that costs more than the per-card share', async () => {
    const { state, result } = await run([dual('Woodland Cemetery', '12.00')], 50, {
      landInclusion: 54,
    });
    expect(result.repairs).toEqual([
      {
        cut: 'Woodland Cemetery',
        added: 'Forest',
        reason: 'Saves $11.95: a basic in place of a pricier land, to fit your budget.',
      },
    ]);
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Forest']);
  });

  it('keeps a staple land at or under the per-card share, and says why', async () => {
    const { state, result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      landInclusion: 54,
    });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Woodland Cemetery']);
    expect(result.residualReason).toBe(
      "every remaining card is protected or has no cheaper equivalent. Woodland Cemetery stays: a land in at least 40% of this commander's decks is cut only when it costs over $3.84"
    );
  });

  it('names the kept land whose cut would save the most, and none that would save too little', async () => {
    const lands = [dual('Sunpetal Grove', '0.61'), dual('Woodland Cemetery', '2.00')];
    const { result } = await run(lands, 48.5, { landInclusion: 54 });
    expect(result.residualReason).toBe(
      "every remaining card is protected or has no cheaper equivalent. Woodland Cemetery stays: a land in at least 40% of this commander's decks is cut only when it costs over $3.92"
    );
    // $47.61 against $40: a $0.56 saving is under a tenth of the $7.61 overage.
    const far = await run([dual('Woodland Cemetery', '0.61')], 40, { landInclusion: 54 });
    expect(far.result.residualReason).toBe(
      'every remaining card is protected or has no cheaper equivalent'
    );
  });

  it('keeps a utility land under the per-card share, and says why', async () => {
    const lands = [
      land('Reliquary Tower', '0.50', ['C'], 'You have no maximum hand size.\n{T}: Add {C}.'),
    ];
    const { result } = await run(lands, 47.2);
    expect(result.residualReason).toBe(
      'every remaining card is protected or has no cheaper equivalent. Reliquary Tower stays: a land other than a plain dual or a fetch for a basic is cut only when it costs over $3.81'
    );
  });

  // E1147 C6: never a basic the player excluded or banned.
  it('takes another basic of a needed color when the first is excluded', async () => {
    const { result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      banned: ['Forest'],
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Woodland Cemetery', 'Swamp']]);
  });

  it('keeps the land, and says so, when every basic it could go for is excluded', async () => {
    const { state, result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      banned: ['Forest', 'Swamp'],
    });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Woodland Cemetery']);
    expect(result.residualReason).toBe(
      'every remaining card is protected or has no cheaper equivalent. Woodland Cemetery stays: every basic it could go for is excluded'
    );
  });

  it('takes a spare that reaches the budget though a better spare does not', async () => {
    // $48.01 against $47.50: the first spare saves $0.31, the second $0.53.
    const { result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      spares: [dual('Twilight Mire', '0.30'), dual('Llanowar Wastes', '0.08')],
    });
    expect(result.repairs).toEqual([
      {
        cut: 'Woodland Cemetery',
        added: 'Llanowar Wastes',
        reason: 'Saves $0.53: a cheaper fixing land, to fit your budget.',
      },
    ]);
  });

  it('calls a one-color spare a cheaper land, not a fixing land', async () => {
    const { result } = await run([urborg()], 60, {
      spares: [land('Bojuka Bog', '0.50', ['B'], 'This land enters tapped.\n{T}: Add {B}.')],
    });
    expect(result.repairs.map((r) => r.reason)).toEqual([
      'Saves $51.43: a cheaper land, to fit your budget.',
    ]);
  });

  it('keeps a land when no basic resolver and no cheaper spare are there', async () => {
    const { state, result } = await run([dual('Woodland Cemetery', '0.61')], 47.5, {
      withBasics: false,
    });
    expect(state.categories.lands.map((l) => l.name)).toEqual(['Woodland Cemetery']);
    expect(result.residualReason).toBeDefined();
  });
});

// E1116 round 7: two takes from the 2026-12-13b live run, rebuilt as plain data
// (__fixtures__/takeBudgetLive.fixtures.ts). The budget always wins over a card a
// take keeps, and a take's new picks give way before it.
describe('a take under a budget, from the live run (E1116)', () => {
  const ROLE_OF: Record<string, RoleKey> = {
    ramp: 'ramp',
    singleRemoval: 'removal',
    boardWipes: 'boardwipe',
    cardDraw: 'cardDraw',
  };
  const liveCard = ([name, , type_line, cmc, price, , mi, ci]: LiveRow): ScryfallCard =>
    scryfallCard(name, price, {
      type_line,
      cmc,
      color_identity: ci.split(''),
      ...(mi === 'take' && { isMustInclude: true, mustIncludeSource: 'take' as const }),
      ...(mi && mi !== 'take' && { isMustInclude: true, mustIncludeSource: 'user' as const }),
    });

  async function converge(shape: LiveShape, from: 'deck' | 'final', pool = shape.pool) {
    const deck = shape[from];
    const roles = new Map([...deck, ...pool].map((r) => [r[0], ROLE_OF[r[1]] ?? null] as const));
    vi.mocked(getCardRole).mockImplementation((n: string) => roles.get(n) ?? null);
    const state = makeState();
    state.context.commander = scryfallCard(shape.commander, null);
    state.context.colorIdentity = shape.colorIdentity;
    state.context.customization = {
      tempDemotedCards: shape.lastBuild,
      tempTakeLands: shape.lastLands,
    } as GenerationState['context']['customization'];
    const categories = makeState().categories;
    for (const key of Object.keys(categories) as (keyof typeof categories)[]) categories[key] = [];
    for (const r of deck) {
      const cat = r[1] as keyof typeof categories;
      (categories[cat] ?? categories.synergy).push(liveCard(r));
    }
    state.categories = categories;
    state.usedNames = new Set(deck.map((r) => r[0]));
    state.takeProtected = new Map(
      deck.filter((r) => r[6] === 'take').map((r) => [r[0], 'staple' as const])
    );
    const row = (r: LiveRow) => ({ ...edhrecCard(r[0], r[5]), primary_type: r[2] });
    state.edhrecData = {
      cardlists: {
        allNonLand: [...deck, ...pool].filter((r) => r[1] !== 'lands').map(row),
        lands: deck.filter((r) => r[1] === 'lands').map(row),
      },
    } as unknown as GenerationState['edhrecData'];
    // Every card the run fetched, the last build's included; the page rows are `pool`.
    const map = new Map(shape.pool.map((r) => [r[0], liveCard(r)]));
    const basics = new Map(
      deck.filter((r) => r[2].startsWith('Basic')).map((r) => [r[0], liveCard(r)])
    );
    const combos = (shape.combos ?? []).map((cards, i) => ({
      ...{ comboId: `c${i}`, cards, results: [], isComplete: true, missingCards: [] },
      ...{ deckCount: 1, bracket: 0, bracketTag: null, cardCount: cards.length },
    }));
    state.combos = combos.map((c) => ({
      ...c,
      cards: c.cards.map((name) => ({ name }) as EDHRECCombo['cards'][number]),
    })) as unknown as GenerationState['combos'];
    const ctx = baseCtx({
      deckBudget: shape.budget,
      scryfallCardMap: map,
      getBasicLand: async (n: string) => basics.get(n) ?? null,
      detectedCombos: combos,
    });
    // The generator's two calls: the same-role stages, then the last resort.
    const first = await convergeBudget(state, ctx);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: combos,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    const cuts = tally.budgetRepairs.map((r) => r.cut);
    vi.mocked(getCardRole).mockReset();
    // A card a swap added ranks as it would have in the deck: new unless the last build's.
    const kept = new Set(deck.filter((r) => r[6] === 'take').map((r) => r[0]));
    const rank = {
      get: (n: string) => (kept.has(n) ? 'kept' : shape.lastBuild.includes(n) ? 'last' : 'new'),
    };
    // No swap reports a cut that is still in the deck (E1046's cutHere, carried
    // across every pass and the last resort).
    const seated = Object.values(state.categories)
      .flat()
      .map((c) => c.name);
    for (const r of tally.budgetRepairs)
      expect(seated, `${r.cut} cut, still seated`).not.toContain(r.cut);
    const incl = new Map([...deck, ...pool].map((r) => [r[0], r[5]]));
    const keptStaples = deck.filter((r) => r[6] === 'take' && r[5] >= 40).map((r) => r[0]);
    return {
      ...{ total: totalOf(state), cuts, rank, residual: tally.budgetResidualReason },
      ...{ incl, keptStaples, seated },
    };
  }

  it('Krenko $100, take 3: a combo piece the take brought in leaves before any staple it keeps', async () => {
    // The combo audit had swapped in Phyrexian Altar ($56.11) for three combos with
    // kept goblins. The live run held the Altar as a complete combo's piece, cut the
    // kept goblins (and 13 more kept staples) instead, and kept the Altar with no
    // combo left. Here the Altar is a new pick like any other while its combos stand.
    const shape = KRENKO_100_TAKE3;
    const { total, cuts, rank, keptStaples, seated } = await converge(shape, 'deck');
    expect(total).toBeLessThanOrEqual(shape.budget);
    expect(cuts).toContain('Phyrexian Altar');
    // No staple the take keeps is lost, and so none leaves before the Altar.
    expect(keptStaples.length).toBeGreaterThan(20);
    expect(keptStaples.filter((n) => !seated.includes(n))).toEqual([]);
    // Every new pick that gave way did so before any kept card.
    const ranks = cuts.map((n) => rank.get(n));
    expect(ranks.slice(ranks.indexOf('kept') + 1 || ranks.length)).not.toContain('new');
  });

  it('Meren $100, take 1: where the live run stopped over with no cheaper card left, it ends within the budget', async () => {
    // The live run's own word: "No cheaper alternative for the remaining cards." So the
    // page offers no cheaper replacement here; the last build's own picks still fit.
    const { total, cuts, rank } = await converge(MEREN_100_TAKE1, 'final', []);
    expect(total).toBeLessThanOrEqual(MEREN_100_TAKE1.budget);
    // With no page rows the only cheaper cards are the last build's, so the picks
    // that give way are the ones the live run brought back (Twilight Diviner), and
    // never a kept card.
    expect(cuts.length).toBeGreaterThan(0);
    expect(cuts.filter((n) => rank.get(n) === 'kept')).toEqual([]);
  });

  it('Meren $100, take 1: from the deck before the budget, no new pick is cut after a kept card', async () => {
    const { total, cuts, rank } = await converge(MEREN_100_TAKE1, 'deck');
    expect(total).toBeLessThanOrEqual(MEREN_100_TAKE1.budget);
    const ranks = cuts.map((n) => rank.get(n));
    expect(cuts.length).toBeGreaterThan(0);
    expect(ranks.slice(ranks.indexOf('kept') + 1 || ranks.length)).not.toContain('new');
  });

  it("cuts a take's new staple before a staple it keeps, though the kept one would lose less play", async () => {
    // Meren $100 take 1's prices and rates: Ashnod's Altar (49.6%, $16.66) was new
    // to the take, Skullclamp (59.6%, $4.91) kept. Each is a 40%+ staple, so only
    // stage 3 (least play lost per dollar) reaches them, and on its own it would
    // trade the kept one, whose replacement is played as often.
    const state = makeState();
    const fresh = scryfallCard('New Staple', '16.66', { type_line: 'Creature' });
    const kept = scryfallCard('Kept Staple', '4.91', {
      isMustInclude: true,
      mustIncludeSource: 'take',
    });
    state.categories.synergy = [fresh, kept];
    state.usedNames = new Set([fresh.name, kept.name]);
    state.takeProtected = new Map([['Kept Staple', 'staple']]);
    state.context.customization = {
      tempDemotedCards: ['Kept Staple', 'Set Aside'],
    } as GenerationState['context']['customization'];
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('New Staple', 49.6),
          edhrecCard('Kept Staple', 59.6),
          edhrecCard('Kept Alt', 60),
          { ...edhrecCard('New Alt', 45), primary_type: 'Creature' },
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const map = new Map([
      ['Kept Alt', scryfallCard('Kept Alt', '0.50')],
      ['New Alt', scryfallCard('New Alt', '1.00', { type_line: 'Creature' })],
    ]);
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 20, scryfallCardMap: map })
    );
    expect(result.finalTotal).toBeLessThanOrEqual(20);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['New Staple', 'New Alt']]);
    expect(state.usedNames.has('Kept Staple')).toBe(true);
  });

  it('Krenko $100, take 2: the new picks give way before a staple the take keeps', async () => {
    const { total, cuts, rank } = await converge(KRENKO_100_TAKE2, 'deck');
    expect(total).toBeLessThanOrEqual(KRENKO_100_TAKE2.budget);
    // Every cut is ranked, and no new pick is cut after a card the take keeps.
    const ranks = cuts.map((n) => rank.get(n));
    expect(cuts.length).toBeGreaterThan(0);
    expect(ranks.slice(ranks.indexOf('kept') + 1 || ranks.length)).not.toContain('new');
  });
});

// E1116 round 8: a take's budget passes run the convergence path itself: a new
// pick gives way to a card new to the chain first, and a pick of the last build
// comes back only through the same gates and bookkeeping as any other swap.
describe("a take's budget passes (E1116)", () => {
  const kept = (name: string, price: string, overrides: Partial<ScryfallCard> = {}) =>
    scryfallCard(name, price, { isMustInclude: true, mustIncludeSource: 'take', ...overrides });
  const names = (state: GenerationState) =>
    Object.values(state.categories)
      .flat()
      .map((c) => c.name);

  /** A take's deck: `lastBuild` is the last build's picks, `page` the rows a swap may draw from. */
  function takeState(deck: ScryfallCard[], lastBuild: string[], page: EDHRECCard[] = []) {
    const state = makeState();
    const cats = state.categories;
    for (const key of Object.keys(cats) as (keyof typeof cats)[]) cats[key] = [];
    for (const c of deck)
      (c.type_line.includes('Creature') ? cats.creatures : cats.synergy).push(c);
    state.usedNames = new Set(deck.map((c) => c.name));
    state.takeProtected = new Map(
      deck.filter((c) => c.mustIncludeSource === 'take').map((c) => [c.name, 'staple' as const])
    );
    state.context.customization = {
      tempDemotedCards: lastBuild,
    } as GenerationState['context']['customization'];
    const listed = new Set(page.map((r) => r.name));
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          ...deck.filter((c) => !listed.has(c.name)).map((c) => edhrecCard(c.name, 10)),
          ...page,
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    return state;
  }
  const mapOf = (...cards: ScryfallCard[]) => new Map(cards.map((c) => [c.name, c]));

  it('trades a new pick for a card new to the chain before one of the last build', async () => {
    const state = takeState(
      [scryfallCard('New Pricey', '30')],
      ['Old Pick'],
      [edhrecCard('Old Pick', 50), edhrecCard('Fresh Pick', 50)]
    );
    const map = mapOf(scryfallCard('Old Pick', '1'), scryfallCard('Fresh Pick', '2'));
    const result = await convergeBudget(state, baseCtx({ deckBudget: 20, scryfallCardMap: map }));
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['New Pricey', 'Fresh Pick']]);
  });

  it('brings a pick of the last build back only once no new card fits the slot', async () => {
    const state = takeState(
      [scryfallCard('New Pricey', '30')],
      ['Old Pick'],
      [edhrecCard('Old Pick', 50)]
    );
    const map = mapOf(scryfallCard('Old Pick', '1'));
    const result = await convergeBudget(state, baseCtx({ deckBudget: 20, scryfallCardMap: map }));
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['New Pricey', 'Old Pick']]);
    expect(result.finalTotal).toBeLessThanOrEqual(20);
  });

  // The review's findings on the trade-back it replaces: each is a gate or a
  // count that only the convergence path keeps.
  it.each([
    ['the salt cap', { isSaltBlocked: (n: string) => n === 'Old Pick' }, {}],
    [
      'the synergy-dependency gate',
      { cardAllowed: (c: ScryfallCard) => c.name !== 'Old Pick' },
      {},
    ],
    ['an owned-only build', {}, { owned: true }],
  ] as const)(
    'never brings back a pick of the last build that %s keeps out',
    async (_, gate, opts) => {
      const state = takeState(
        [scryfallCard('New Pricey', '30')],
        ['Old Pick'],
        [edhrecCard('Old Pick', 50)]
      );
      if ('owned' in opts) {
        state.cfg.collectionStrategy = 'full';
        state.context.collectionNames = new Set(['New Pricey']);
      }
      const map = mapOf(scryfallCard('Old Pick', '1'));
      await convergeBudget(state, baseCtx({ deckBudget: 20, scryfallCardMap: map, ...gate }));
      expect(names(state)).not.toContain('Old Pick');
    }
  );

  it.each([
    ['a staple rock', 'Sol Ring'],
    ['the last alt-win card', 'Win Card'],
  ])('never cuts %s for a pick of the last build', async (_, name) => {
    vi.mocked(isAltWinCard).mockImplementation((c) => (c as ScryfallCard).name === 'Win Card');
    const state = takeState([scryfallCard(name, '3')], ['Old Rock']);
    const combo: DetectedCombo = {
      comboId: 'c',
      cards: ['Combo Piece', 'Test Commander'],
      results: ['Win the game'],
      isComplete: true,
      missingCards: [],
      deckCount: 100,
      bracket: 3,
      bracketTag: null,
      cardCount: 2,
    };
    const map = mapOf(scryfallCard('Old Rock', '1'));
    await convergeBudget(
      state,
      baseCtx({ deckBudget: 2, scryfallCardMap: map, detectedCombos: [combo] })
    );
    vi.mocked(isAltWinCard).mockReturnValue(false);
    expect(names(state)).toEqual([name]);
  });

  it('counts a Game Changer it seats, so nothing later admits one past the limit', async () => {
    // Three Game Changers allowed, two seated. No new card fits Ramp A's slot, so
    // the last build's Old GC comes back for it (off the page, it joins the pool
    // once a pass may bring the last build back: takeCandidatePool). New GC, on
    // the page, is the last resort's candidate for the kept removal spell; the
    // Game Changer Old GC booked keeps it out.
    const roles: Record<string, RoleKey> = {
      'Ramp A': 'ramp',
      'Old GC': 'ramp',
      'Wipe K': 'removal',
      'New GC': 'removal',
    };
    vi.mocked(getCardRole).mockImplementation((n: string) => roles[n] ?? null);
    const state = takeState(
      [
        kept('GC One', '0.50', { isGameChanger: true }),
        kept('GC Two', '0.50', { isGameChanger: true }),
        scryfallCard('Ramp A', '30'),
        kept('Wipe K', '8'),
      ],
      ['GC One', 'GC Two', 'Wipe K', 'Old GC'],
      [edhrecCard('New GC', 50)]
    );
    state.gameChangerNames = new Set(['GC One', 'GC Two', 'Old GC', 'New GC']);
    const ctx = baseCtx({
      deckBudget: 9,
      scryfallCardMap: mapOf(scryfallCard('Old GC', '1'), scryfallCard('New GC', '6')),
      gameChangerCount: { value: 2 },
      maxGameChangers: 3,
    });
    const first = await convergeBudget(state, ctx);
    await runBudgetLastResort(state, ctx, {
      detectedCombos: undefined,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    vi.mocked(getCardRole).mockReset();
    const changers = names(state).filter((n) => state.gameChangerNames.has(n));
    expect(changers.sort()).toEqual(['GC One', 'GC Two', 'Old GC']);
    expect(ctx.gameChangerCount.value).toBe(changers.length);
  });

  it('books every card it seats: category by type, both names of a double-faced card, role count, bracket guard', async () => {
    // No new card fits, so the last build's Old Charm (off the page: a theme-page
    // pick) comes back for Fresh Beast.
    vi.mocked(getCardRole).mockImplementation((n: string) =>
      n === 'Old Charm // Old Land' || n === 'Fresh Beast' ? 'removal' : null
    );
    const state = takeState([scryfallCard('Fresh Beast', '30')], ['Old Charm // Old Land']);
    const recorded: string[] = [];
    const guard = { record: (n: string) => recorded.push(n), exceedsCeiling: () => false };
    const map = mapOf(scryfallCard('Old Charm // Old Land', '1', { type_line: 'Instant' }));
    await convergeBudget(
      state,
      baseCtx({
        deckBudget: 20,
        scryfallCardMap: map,
        bracketGuard: guard as unknown as BracketGuard,
      })
    );
    const routed = makeState().categories;
    for (const key of Object.keys(routed) as (keyof typeof routed)[]) routed[key] = [];
    const deck = Object.values(state.categories).flat();
    expect(deck.map((c) => c.name)).toEqual(['Old Charm // Old Land']);
    expect(stampRoleSubtypes, 'role subtypes stamped').toHaveBeenCalledWith(deck[0]);
    for (const c of deck) routeCardByType(c, routed);
    for (const [cat, cards] of Object.entries(state.categories))
      expect(
        cards.map((c) => c.name),
        cat
      ).toEqual(routed[cat as keyof typeof routed].map((c) => c.name));
    for (const c of deck) {
      expect(state.usedNames.has(c.name), c.name).toBe(true);
      if (c.name.includes(' // ')) expect(state.usedNames.has(c.name.split(' // ')[0])).toBe(true);
      if (c.name !== 'Fresh Beast') expect(recorded, c.name).toContain(c.name);
    }
    expect(state.currentRoleCounts.removal).toBe(
      deck.filter((c) => getCardRole(c.name) === 'removal').length
    );
    vi.mocked(getCardRole).mockReset();
  });

  it('checks a card against the seated deck, not only the seated names', async () => {
    // The whole-deck search does not keep usedNames in step: Dup is seated, but not named there.
    const state = takeState(
      [scryfallCard('New Pricey', '30'), scryfallCard('Dup', '1')],
      ['Dup'],
      [edhrecCard('Dup', 50)]
    );
    state.usedNames.delete('Dup');
    await convergeBudget(
      state,
      baseCtx({ deckBudget: 20, scryfallCardMap: mapOf(scryfallCard('Dup', '1')) })
    );
    expect(names(state).filter((n) => n === 'Dup')).toHaveLength(1);
  });

  it('touches a kept card only while the deck is over budget, never for the step of headroom', async () => {
    // $20: the new staple's trade takes the deck to $19.81, inside the budget but
    // over the step below it. The kept staple's trade loses no play, and still stays.
    const state = takeState(
      [
        scryfallCard('Filler', '14.40'),
        scryfallCard('New Staple', '1.70', { type_line: 'Creature' }),
        kept('Kept Staple', '4.91'),
      ],
      ['Kept Staple', 'Set Aside'],
      [
        edhrecCard('New Staple', 49.6),
        edhrecCard('Kept Staple', 59.6),
        edhrecCard('Kept Alt', 60),
        { ...edhrecCard('New Alt', 45), primary_type: 'Creature' },
      ]
    );
    const map = mapOf(
      scryfallCard('Kept Alt', '0.50'),
      scryfallCard('New Alt', '0.50', { type_line: 'Creature' })
    );
    const result = await applyBudgetConvergence(
      state,
      baseCtx({ deckBudget: 20, scryfallCardMap: map, mustIncludeNames: new Set(['filler']) })
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['New Staple', 'New Alt']]);
    expect(names(state)).toContain('Kept Staple');
  });

  it('in the last resort, cuts a new protection piece before a combo piece the take keeps', async () => {
    // $0.40 over. Deflecting Swat is new to the take and reads as protection; the
    // kept combo piece has a value-cut replacement too. The new card goes.
    vi.mocked(readsAsProtection).mockImplementation((c) => c.name === 'Deflecting Swat');
    const state = takeState(
      [
        scryfallCard('Filler', '9'),
        scryfallCard('Deflecting Swat', '0.60'),
        kept('Kept Piece', '0.80'),
      ],
      ['Kept Piece'],
      [
        edhrecCard('Deflecting Swat', 30),
        edhrecCard('Kept Piece', 30),
        edhrecCard('Swat Alt', 40),
        edhrecCard('Piece Alt', 40),
      ]
    );
    state.comboCardNames = new Set(['Kept Piece']);
    const map = mapOf(scryfallCard('Swat Alt', '0.10'), scryfallCard('Piece Alt', '0.10'));
    const result = await applyBudgetConvergence(
      state,
      baseCtx({
        deckBudget: 10,
        scryfallCardMap: map,
        mustIncludeNames: new Set(['filler']),
        lastResort: true,
      })
    );
    vi.mocked(readsAsProtection).mockReturnValue(false);
    expect(result.repairs.map((r) => r.cut)).toEqual(['Deflecting Swat']);
    expect(names(state)).toContain('Kept Piece');
  });

  it('holds a kept staple through the first call and leaves the search that verdict; the last resort trades it', async () => {
    // Held, the kept staple is out of reach and the deck stays over; the search
    // reads the verdict of the pass that ran last. Only the last resort, once no
    // new pick can go by any stage, trades the kept staple.
    const state = takeState(
      [scryfallCard('Filler', '10'), kept('Kept Staple', '14')],
      ['Kept Staple'],
      [edhrecCard('Kept Staple', 59), edhrecCard('Kept Alt', 60)]
    );
    const ctx = baseCtx({
      deckBudget: 20,
      scryfallCardMap: mapOf(scryfallCard('Kept Alt', '1')),
      mustIncludeNames: new Set(['filler']),
    });
    const first = await convergeBudget(state, ctx);
    expect(first.finalTotal).toBe(24);
    expect(names(state)).toContain('Kept Staple');
    const verdict = state.budgetKeepsStaples;
    state.context.customization.wholeDeckSearch = true;
    await wholeDeckSearch.run(state, { detectedCombos: undefined } as unknown as Parameters<
      typeof wholeDeckSearch.run
    >[1]);
    expect(searchInputs.at(-1)?.keepStaples).toBe(verdict);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: undefined,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    expect(tally.budgetRepairs.map((r) => [r.cut, r.added])).toEqual([['Kept Staple', 'Kept Alt']]);
    expect(totalOf(state)).toBeLessThanOrEqual(20);
  });

  it('cuts a combo piece the take seated before any card it keeps, and holds it only while its combo is whole', async () => {
    // Phyrexian Altar's shape in Krenko $100 take 3: a pricey new pick completing a
    // combo with a kept card. Each is protected (a combo piece, a staple); the new
    // one goes first. Its partner is cut too, then the Altar is no piece of anything.
    const altar = scryfallCard('New Altar', '56', { type_line: 'Artifact' });
    const partner = kept('Kept Goblin', '1.60', { type_line: 'Creature' });
    const staple = kept('Kept Staple', '6', { type_line: 'Creature' });
    const state = takeState(
      [altar, partner, staple],
      ['Kept Goblin', 'Kept Staple'],
      [
        { ...edhrecCard('New Altar', 15), primary_type: 'Artifact' },
        { ...edhrecCard('Kept Staple', 59), primary_type: 'Creature' },
        { ...edhrecCard('Cheap Rock', 20), primary_type: 'Artifact' },
        { ...edhrecCard('Staple Alt', 59), primary_type: 'Creature' },
      ]
    );
    const combo: DetectedCombo = {
      ...{ comboId: 'c', cards: ['New Altar', 'Kept Goblin', 'Test Commander'], results: [] },
      ...{ isComplete: true, missingCards: [], deckCount: 1, bracket: 3, bracketTag: null },
      cardCount: 3,
    };
    const ctx = baseCtx({
      deckBudget: 20,
      detectedCombos: [combo],
      scryfallCardMap: mapOf(
        scryfallCard('Cheap Rock', '1', { type_line: 'Artifact' }),
        scryfallCard('Staple Alt', '1', { type_line: 'Creature' })
      ),
    });
    const first = await convergeBudget(state, ctx);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: [combo],
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    expect(tally.budgetRepairs.map((r) => r.cut)).toEqual(['New Altar']);
    expect(tally.budgetRepairs[0].reason).toContain('Cut a combo piece to fit your budget');
    expect(names(state)).toEqual(expect.arrayContaining(['Kept Goblin', 'Kept Staple']));
    expect(totalOf(state)).toBeLessThanOrEqual(20);
  });

  it('bounds a take like a plain build: one count of each kind of cut across every pass', async () => {
    // 30 new picks at $2, each with a $1 alternative, against a budget only 30
    // cuts reach: a plain build stops at MAX_BUDGET_SWAPS swaps, and so do the
    // take's passes together, not twenty each.
    const deck = Array.from({ length: 30 }, (_, i) =>
      scryfallCard(`New ${i}`, '2', { type_line: 'Creature' })
    );
    const page = Array.from({ length: 30 }, (_, i) => ({
      ...edhrecCard(`Alt ${i}`, 10),
      primary_type: 'Creature',
    }));
    const alts = page.map((c) => scryfallCard(c.name, '1', { type_line: 'Creature' }));
    const state = takeState(deck, ['Old Pick'], page);
    const ctx = baseCtx({ deckBudget: 30, scryfallCardMap: mapOf(...alts) });
    const first = await convergeBudget(state, ctx);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: undefined,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    // The first call's swaps stop at the cap (four passes made 30 before), and the
    // last resort's value cuts finish the job under their own cap.
    expect(first.repairs).toHaveLength(MAX_BUDGET_SWAPS);
    expect(state.budgetSpent).toEqual({ swaps: MAX_BUDGET_SWAPS, value: 10, lands: 0 });
    expect(tally.budgetRepairs).toHaveLength(30);
  });

  it('never brings back a card it cut, across its passes and the last resort', async () => {
    // The held passes trade the last build's Old Pick for a new card; the deck is
    // still over, and once released, Old Pick would fit the kept card's slot. It stays out.
    const state = takeState(
      [kept('Kept Pricey', '15'), scryfallCard('Old Pick', '8')],
      ['Kept Pricey', 'Old Pick'],
      [edhrecCard('Old Pick', 50), edhrecCard('Pick Alt', 50)]
    );
    const ctx = baseCtx({
      deckBudget: 12,
      scryfallCardMap: mapOf(scryfallCard('Old Pick', '8'), scryfallCard('Pick Alt', '1')),
    });
    const first = await convergeBudget(state, ctx);
    const tally = await runBudgetLastResort(state, ctx, {
      detectedCombos: undefined,
      budgetRepairs: first.repairs,
      budgetConvergedSwaps: first.applied,
      budgetResidualReason: first.residualReason,
      lastResortSwaps: 0,
    });
    expect(tally.budgetRepairs.map((r) => r.cut)).toContain('Old Pick');
    expect(names(state)).not.toContain('Old Pick');
    for (const r of tally.budgetRepairs) expect(names(state), r.cut).not.toContain(r.cut);
  });

  it('drops the first call’s reason once the deck is within budget', async () => {
    const state = takeState([scryfallCard('New Cheap', '5')], ['Old Pick']);
    const tally = await runBudgetLastResort(state, baseCtx({ deckBudget: 20 }), {
      detectedCombos: undefined,
      budgetRepairs: [],
      budgetConvergedSwaps: 0,
      budgetResidualReason: 'no cheaper alternative for the remaining cards',
      lastResortSwaps: 0,
    });
    expect(tally.budgetResidualReason).toBeUndefined();
  });

  it('drops the first call’s reason in a plain build too, once the deck is within budget', async () => {
    // A plain build reaches this only when its first call stopped over budget and a
    // later pass (the whole-deck search) brought it within: the reason no longer stands.
    const state = makeState();
    state.categories.synergy = [scryfallCard('Cheap', '5')];
    const tally = await runBudgetLastResort(state, baseCtx({ deckBudget: 20 }), {
      detectedCombos: undefined,
      budgetRepairs: [],
      budgetConvergedSwaps: 0,
      budgetResidualReason: 'no cheaper alternative for the remaining cards',
      lastResortSwaps: 0,
    });
    expect(tally.budgetResidualReason).toBeUndefined();
  });

  it('charges a take’s seated cards by price, without taking their slots off the count again', () => {
    const state = takeState([kept('Kept A', '30'), kept('Kept B', '20')], ['Kept A', 'Kept B']);
    const tracker = new BudgetTracker(100, 10);
    const rest = takeProtect.chargeSeated(
      state,
      tracker,
      Object.values(state.categories).flat(),
      15
    );
    expect(rest).toEqual([]);
    expect(tracker.remainingBudget).toBe(50);
    expect(tracker.cardsRemaining).toBe(10);
    expect(tracker.getEffectiveCap(null)).not.toBeNull();
  });

  it('charges a plain build’s locked spells by price only, so the cap holds through the last pick (E1144)', () => {
    // $100, 10 locked spells at $2 each. The tracker's count is the 57 open spell
    // slots (the spell target already less the 10 seated) and 10 nonbasic slots.
    // Taking the locks off the count again made the first cap $11.23 (8 x 80/57)
    // and lifted it entirely for the last 10 picks.
    const state = makeState();
    const locks = Array.from({ length: 10 }, (_, i) =>
      scryfallCard(`Locked ${i}`, '2', { isMustInclude: true, mustIncludeSource: 'user' })
    );
    const tracker = new BudgetTracker(100, 57 + 10);
    tracker.deductMustIncludes(takeProtect.chargeSeated(state, tracker, locks, 10));
    expect(tracker.remainingBudget).toBe(80);
    expect(tracker.cardsRemaining).toBe(67);
    expect(tracker.getEffectiveCap(null)).toBeCloseTo((80 / 67) * 8, 6); // $9.55
    for (let pick = 0; pick < 67; pick++) {
      expect(tracker.getEffectiveCap(null), `pick ${pick + 1}`).not.toBeNull();
      tracker.deductCard(scryfallCard(`Pick ${pick}`, '1'));
    }
  });

  it('keeps a plain build’s locked nonbasic land on its counted slot, and a basic off it (E1144)', () => {
    const state = makeState();
    const land = (name: string, type: string) =>
      scryfallCard(name, '1', { type_line: type, isMustInclude: true });
    const nonbasics = [land('Dual A', 'Land'), land('Dual B', 'Land')];
    const tracker = new BudgetTracker(100, 20);
    const rest = takeProtect.chargeSeated(
      state,
      tracker,
      [...nonbasics, land('Forest', 'Basic Land — Forest')],
      1
    );
    // One nonbasic slot in the count: the first land takes it, the second and the
    // basic are charged by price only (a basic prices at $0.05).
    expect(rest).toEqual([nonbasics[0]]);
    expect(tracker.remainingBudget).toBeCloseTo(98.95, 6);
    tracker.deductMustIncludes(rest);
    expect(tracker.remainingBudget).toBeCloseTo(97.95, 6);
    expect(tracker.cardsRemaining).toBe(19);
  });
});
