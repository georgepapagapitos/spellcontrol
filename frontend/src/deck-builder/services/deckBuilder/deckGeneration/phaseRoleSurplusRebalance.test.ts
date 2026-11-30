import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';

// Deterministic role signals — individual tests set `ROLE_OF` per case rather
// than depending on real tagger/bundled JSON data.
const ROLE_OF = new Map<string, RoleKey>();
// E112/E113 coordination fix: same deterministic-mock shape as ROLE_OF/
// NONBO_FLAGGED — individual tests set which names are one-sided and what
// scope they carry, rather than depending on real oracle text (that's
// tagger/client.test.ts's job).
const ONE_SIDED_WIPE_NAMES = new Set<string>();
const COLORED_ONLY_WIPE_NAMES = new Set<string>();
interface MockWipeScope {
  creatures: boolean;
  artifacts: boolean;
  enchantments: boolean;
  planeswalkers: boolean;
  all: boolean;
}
const EMPTY_WIPE_SCOPE: MockWipeScope = {
  creatures: false,
  artifacts: false,
  enchantments: false,
  planeswalkers: false,
  all: false,
};
const WIPE_SCOPE_OF = new Map<string, MockWipeScope>();
// E113 follow-up (donor-defect fixes): same deterministic-mock shape —
// individual tests mark which names are free-interaction pieces (Fierce
// Guardianship/Commandeer-class), rather than depending on real oracle text.
const FREE_INTERACTION_NAMES = new Set<string>();
// E166: a card whose own text corroborates a different role than its raw
// tag (Liliana, Dreadhorde General: tagged boardwipe, reads as removal).
// Unset names validate to their ROLE_OF role, as before.
const VALIDATED_OF = new Map<string, RoleKey | null>();
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardRole: vi.fn((name: string) => ROLE_OF.get(name) ?? null),
  validateCardRole: vi.fn((card: { name: string }) =>
    VALIDATED_OF.has(card.name) ? VALIDATED_OF.get(card.name)! : (ROLE_OF.get(card.name) ?? null)
  ),
  getRampSubtype: vi.fn(() => null),
  getRemovalSubtype: vi.fn(() => null),
  getBoardwipeSubtype: vi.fn(() => null),
  getCardDrawSubtype: vi.fn(() => null),
  // #1022 gap fix: isProtected() now also checks readsAsProtection — default
  // false, overridden per-test via mockReturnValueOnce where protection
  // behavior itself is under test (mirrors phaseCoherenceRepair.test.ts).
  readsAsProtection: vi.fn(() => false),
  isOneSidedWipe: vi.fn((card: { name: string }) => ONE_SIDED_WIPE_NAMES.has(card.name)),
  isColoredOnlyWipe: vi.fn((card: { name: string }) => COLORED_ONLY_WIPE_NAMES.has(card.name)),
  getWipeScope: vi.fn((card: { name: string }) => WIPE_SCOPE_OF.get(card.name) ?? EMPTY_WIPE_SCOPE),
  isFreeInteraction: vi.fn((card: { name: string }) => FREE_INTERACTION_NAMES.has(card.name)),
}));

vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return {
    ...actual,
    stampRoleSubtypes: () => {},
  };
});

// Nonbo findings are individually pure-function tested elsewhere (nonbo.ts);
// this file only needs control over WHICH cards are flagged.
const NONBO_FLAGGED = new Set<string>();
vi.mock('../nonbo', () => ({
  nonboFindings: vi.fn((cards: ScryfallCard[]) =>
    cards
      .filter((c) => NONBO_FLAGGED.has(c.name))
      .map((c) => ({ kind: 'nonbo', severity: 'warn', card: c.name, message: 'nonbo' }))
  ),
}));
vi.mock('@/deck-builder/services/synergy/deckSynergy', () => ({
  analyzeDeckSynergy: vi.fn(() => ({ invested: [] })),
}));

import {
  applyRoleSurplusRebalance,
  MAX_SURPLUS_CONVERSIONS,
  type RoleSurplusRebalanceContext,
} from './phaseRoleSurplusRebalance';
import type { GenerationState } from './state';
import { readsAsProtection } from '@/deck-builder/services/tagger/client';
import { OWNED_PRIORITY_BOOST } from '../cardPicking';

// ── helpers ──────────────────────────────────────────────────────────────────

function scryfallCard(name: string, overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

function edhrecCard(name: string, inclusion: number): EDHRECCard {
  return { name, sanitized: name, primary_type: 'Artifact', inclusion, num_decks: 1000 };
}

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Test Commander');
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
    edhrecData: { cardlists: { allNonLand: [] } } as unknown as GenerationState['edhrecData'],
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

function makeCtx(
  state: GenerationState,
  overrides: Partial<RoleSurplusRebalanceContext> = {}
): RoleSurplusRebalanceContext {
  return {
    scryfallCardMap: new Map(
      (state.edhrecData?.cardlists.allNonLand ?? []).map((c) => [c.name, scryfallCard(c.name)])
    ),
    roleTargets: null,
    detectedCombos: undefined,
    mustIncludeNames: new Set<string>(),
    liftScoreOf: () => 0,
    gameChangerCount: { value: 0 },
    maxGameChangers: Infinity,
    budgetTracker: null,
    maxCardPrice: null,
    maxRarity: null,
    maxCmc: null,
    arenaOnly: false,
    currency: 'USD',
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    deckBudget: null,
    ...overrides,
  };
}

function addRampCards(state: GenerationState, count: number, prefix = 'Ramp'): ScryfallCard[] {
  const cards = Array.from({ length: count }, (_, i) => scryfallCard(`${prefix}_${i + 1}`));
  for (const c of cards) {
    ROLE_OF.set(c.name, 'ramp');
    state.usedNames.add(c.name);
  }
  state.categories.synergy.push(...cards);
  return cards;
}

function addBoardWipes(
  state: GenerationState,
  specs: Array<{ name: string; oneSided?: boolean; scope?: Partial<MockWipeScope> }>
): ScryfallCard[] {
  return specs.map((s) => {
    const c = scryfallCard(s.name, { type_line: 'Sorcery' });
    ROLE_OF.set(s.name, 'boardwipe');
    if (s.oneSided) ONE_SIDED_WIPE_NAMES.add(s.name);
    if (s.scope) WIPE_SCOPE_OF.set(s.name, { ...EMPTY_WIPE_SCOPE, ...s.scope });
    state.usedNames.add(s.name);
    state.categories.boardWipes.push(c);
    return c;
  });
}

describe('applyRoleSurplusRebalance', () => {
  beforeEach(() => {
    vi.mocked(readsAsProtection).mockImplementation(() => false);
    ROLE_OF.clear();
    NONBO_FLAGGED.clear();
    ONE_SIDED_WIPE_NAMES.clear();
    COLORED_ONLY_WIPE_NAMES.clear();
    WIPE_SCOPE_OF.clear();
    FREE_INTERACTION_NAMES.clear();
    VALIDATED_OF.clear();
  });

  it('converts from the role most over its target first, not the lowest-scored card overall', () => {
    // meren-budget100 (E476 gate): the one affordable replacement went to a
    // draw card 30% over target while ramp sat 73% over and kept its filler.
    const state = makeState();
    addRampCards(state, 7); // target 2 -> 3.5x
    const draws = Array.from({ length: 6 }, (_, i) => scryfallCard(`Draw_${i + 1}`));
    for (const c of draws) {
      ROLE_OF.set(c.name, 'cardDraw');
      state.usedNames.add(c.name);
    }
    state.categories.synergy.push(...draws); // target 3 -> 2x
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('The Only Payoff', 95),
          ...Array.from({ length: 7 }, (_, i) => edhrecCard(`Ramp_${i + 1}`, 30)),
          ...Array.from({ length: 6 }, (_, i) => edhrecCard(`Draw_${i + 1}`, i === 0 ? 1 : 30)),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 3 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('The Only Payoff');
    expect(result.conversions[0].cut).toMatch(/^Ramp_/); // not Draw_1, the lowest-scored card
  });

  it('lets an over-cap staple leave for a card played more often (E563: Narset for Ezuri)', () => {
    const state = makeState();
    addRampCards(state, 7); // target 2 -> 3.5x
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('The Only Payoff', 95),
          ...Array.from({ length: 7 }, (_, i) => edhrecCard(`Ramp_${i + 1}`, 45)),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('The Only Payoff');
    expect(result.conversions[0].cut).toMatch(/^Ramp_/);
  });

  it('never converts a spell into a land from the pool (E485)', () => {
    // allNonLand carries utility lands; kozilek converted Oblivion Stone into
    // Eldrazi Temple and shipped 40 lands on 38.
    const state = makeState();
    addRampCards(state, 7); // target 2 -> over cap
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard('Utility Land', 99), edhrecCard('Spell Payoff', 90)],
      },
    } as unknown as GenerationState['edhrecData'];
    const ctx = makeCtx(state, { roleTargets: { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 } });
    ctx.scryfallCardMap.set('Utility Land', scryfallCard('Utility Land', { type_line: 'Land' }));
    const result = applyRoleSurplusRebalance(state, ctx);

    expect(result.conversions.map((c) => c.added)).toEqual(['Spell Payoff']);
  });

  it('is a no-op when no role target is set', () => {
    const state = makeState();
    addRampCards(state, 8);
    const before = state.categories.synergy;
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets: null }));
    expect(result.conversions).toEqual([]);
    expect(state.categories.synergy).toBe(before);
  });

  it('is an exact no-op when nothing is over its role cap', () => {
    const state = makeState();
    addRampCards(state, 5); // target 5, cap 7 — well under
    const before = state.categories.synergy;
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));
    expect(result.conversions).toEqual([]);
    expect(state.categories.synergy).toBe(before);
    expect(state.usedNames.size).toBe(5);
  });

  it('evicts ramp surplus down to cap and seats a gated payoff candidate', () => {
    const state = makeState();
    addRampCards(state, 8); // target 5 -> tolerance max(2, round(1))=2 -> cap 7; 1 over
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('Payoff A');
    expect(state.usedNames.has('Payoff A')).toBe(true);
    expect(state.usedNames.has(result.conversions[0].cut)).toBe(false);
    // Exactly evicted down to cap (7), not to target (5).
    const remainingRamp = state.categories.synergy.filter((c) => ROLE_OF.get(c.name) === 'ramp');
    expect(remainingRamp).toHaveLength(7);
  });

  it('names only lifters still in the deck (E509 salvage)', () => {
    // krenko-mob-boss-budget50 on main: "Converted to Swiftfoot Boots, lifted
    // by ... Goblin King, Goblin Chieftain" in a deck running neither.
    const state = makeState();
    addRampCards(state, 8);
    const seed = scryfallCard('Goblin Warchief');
    state.categories.creatures.push(seed);
    state.usedNames.add(seed.name);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Swiftfoot Boots', 90)] },
    } as unknown as GenerationState['edhrecData'];
    state.liftIndexCache = {
      size: state.liftSeedPools.size,
      index: new Map([
        ['swiftfoot boots', { clusterScore: 9, liftedBy: ['Goblin King', 'Goblin Warchief'] }],
      ]),
    };
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].reason).toContain('lifted by Goblin Warchief.');
    expect(result.conversions[0].reason).not.toContain('Goblin King');
  });

  // E112/E113 coordination fix: when the boardwipe role is rationed, the wipes
  // that SURVIVE must be the low-collateral / one-sided ones — not whichever
  // has the highest raw EDHREC priority. Before this fix, E113's count-cut
  // evicted by priority alone and cut the deck-appropriate wipe (sythis lost
  // Wrath while keeping Farewell+Austere; krenko swapped one-sided Vandalblast
  // for symmetric Chain Reaction). survivalScoreOf now subtracts
  // wipeQualityPenalty for the boardwipe role, so a symmetric/high-collateral
  // wipe is the first evicted even when its priority is highest.
  it('E112/E113: evicts the high-collateral symmetric wipe first, keeping the one-sided and low-collateral ones', () => {
    const state = makeState();
    // boardwipe target 1 -> BOARDWIPE_SURPLUS_TOLERANCE 1 -> cap 2; three wipes = 1 over.
    addBoardWipes(state, [
      { name: 'Ruinous Ultimatum', oneSided: true }, // penalty 0 -> KEEP (best wipe)
      { name: 'Wrath of God', scope: { creatures: true } }, // symmetric, 0 non-creature collateral -> KEEP
      { name: 'Farewell', scope: { creatures: true, artifacts: true, enchantments: true } }, // symmetric + own-board collateral -> EVICT
    ]);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    // Enchantment-heavy own board so Farewell's collateral term bites.
    const deckTypeTargets = { creature: 10, artifact: 5, enchantment: 20, instant: 5, sorcery: 5 };
    const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(
      state,
      makeCtx(state, { roleTargets, deckTypeTargets })
    );

    // Exactly one wipe evicted (down to cap 2 = target + 1), and it's the high-collateral modal one.
    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].cut).toBe('Farewell');
    expect(state.usedNames.has('Farewell')).toBe(false);
    expect(state.usedNames.has('Ruinous Ultimatum')).toBe(true);
    expect(state.usedNames.has('Wrath of God')).toBe(true);
  });

  // E87: an earlier-run coherence repair marks its cut card's name into
  // state.bannedCards (deckGenerator.ts's auditRemove / phaseCoherenceRepair's
  // removeCard) so its coherenceRepairs disclosure stays truthful. This pins
  // the other half of that contract — the payoff-conversion candidate pool
  // this phase draws from must actually honor the veto, not just the
  // must-include/combo/staple protections already covered above.
  it('never re-adds a name already banned by an earlier coherence-repair cut, even as the top EDHREC candidate', () => {
    const state = makeState();
    addRampCards(state, 8); // same over-cap setup as the test above
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    // Simulate: an earlier coherence-repair pass cut "Payoff A" this same run
    // (e.g. evicted as an incomplete-combo orphan) and vetoed it.
    state.bannedCards.add('Payoff A');
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    // "Payoff A" was the only candidate in the pool — banned, there's nothing
    // legal to convert into, so the surplus goes unconverted rather than
    // resurrecting the vetoed card.
    expect(result.conversions).toEqual([]);
    expect(state.usedNames.has('Payoff A')).toBe(false);
  });

  it('never evicts a must-include or combo piece', () => {
    const state = makeState();
    const cards = addRampCards(state, 8);
    cards[0].isMustInclude = true;
    state.comboCardNames.add(cards[1].name);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    const cutName = result.conversions[0].cut;
    expect([cards[0].name, cards[1].name]).not.toContain(cutName);
    expect(state.usedNames.has(cards[0].name)).toBe(true);
    expect(state.usedNames.has(cards[1].name)).toBe(true);
  });

  // #1022 gap fix: this pass's isProtected() didn't check readsAsProtection
  // until now — a roleless protection/free-interaction piece (Heroic
  // Intervention/Fierce Guardianship-class) tagged with a reactive role could
  // still be evicted here even though every sibling pass already protects it.
  it('never evicts a card flagged readsAsProtection', () => {
    const state = makeState();
    const cards = addRampCards(state, 8);
    vi.mocked(readsAsProtection).mockImplementation((c) => c.name === cards[3].name);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    try {
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).not.toBe(cards[3].name);
      expect(state.usedNames.has(cards[3].name)).toBe(true);
    } finally {
      vi.mocked(readsAsProtection).mockReturnValue(false);
    }
  });

  it('never evicts a staple rock flagged isStapleRock', () => {
    const state = makeState();
    const cards = addRampCards(state, 8);
    cards[2].isStapleRock = true;
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].cut).not.toBe(cards[2].name);
    expect(state.usedNames.has(cards[2].name)).toBe(true);
  });

  // Defect 1 regression (live-eval gate): Sythis lost Sol Ring + Arcane Signet
  // to conversions because `card.isStapleRock` is only ever set on a copy
  // stapleManaRocksPhase itself adds — a staple already in the deck via
  // normal EDHREC-pool picking (the common case, 28/30 decks) arrives here
  // flagless, so the old flag-only check didn't protect it.
  it('never evicts a staple picked from the EDHREC pool (no isStapleRock flag)', () => {
    const state = makeState();
    const solRing = scryfallCard('Sol Ring'); // no isStapleRock, no EDHREC pool entry -> priority 0
    ROLE_OF.set(solRing.name, 'ramp');
    state.usedNames.add(solRing.name);
    state.categories.synergy.push(solRing);
    // Fillers WITH a positive pool entry — Sol Ring would rank as the worst
    // (lowest survival score) if name-based staple protection weren't applied.
    const fillers = addRampCards(state, 7, 'Filler');
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          ...fillers.map((c, i) => edhrecCard(c.name, 10 + i)),
          edhrecCard('Payoff A', 95),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions.length).toBeGreaterThan(0);
    expect(result.conversions.some((c) => c.cut === 'Sol Ring')).toBe(false);
    expect(state.usedNames.has('Sol Ring')).toBe(true);
  });

  it('evicts a nonbo-flagged card before a higher-survival non-flagged one', () => {
    const state = makeState();
    const cards = addRampCards(state, 8);
    // cards[0] has BETTER inclusion than its untagged siblings (survival 20
    // vs their 0) but is nonbo-flagged — it must still evict first. Kept
    // modest (not the deck's best) so the replacement can still clear the
    // margin against it.
    NONBO_FLAGGED.add(cards[0].name);
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard(cards[0].name, 20), edhrecCard('Payoff A', 50)],
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].cut).toBe(cards[0].name);
    expect(result.conversions[0].reason).toMatch(/nonbo/);
  });

  it('rejects a salt-blocked candidate and falls through to a legal one', () => {
    const state = makeState();
    addRampCards(state, 8);
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard('Salty Payoff', 95), edhrecCard('Legal Payoff', 80)],
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const ctx = makeCtx(state, {
      roleTargets,
      isSaltBlocked: (name) => name === 'Salty Payoff',
    });
    const result = applyRoleSurplusRebalance(state, ctx);

    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('Legal Payoff');
    expect(state.usedNames.has('Salty Payoff')).toBe(false);
  });

  it('applies no conversion when every candidate is gated out', () => {
    const state = makeState();
    addRampCards(state, 8);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Salty Payoff', 95)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const ctx = makeCtx(state, {
      roleTargets,
      isSaltBlocked: () => true,
    });
    const result = applyRoleSurplusRebalance(state, ctx);
    expect(result.conversions).toEqual([]);
  });

  it('never pushes a DIFFERENT role over ITS OWN cap (cross-role destination check)', () => {
    const state = makeState();
    addRampCards(state, 8); // ramp target 5, cap 7 -> 1 over
    const removalCards = Array.from({ length: 4 }, (_, i) => scryfallCard(`Removal_${i + 1}`));
    for (const c of removalCards) {
      ROLE_OF.set(c.name, 'removal');
      state.usedNames.add(c.name);
    }
    state.categories.synergy.push(...removalCards); // removal target 2, cap 4 -> already AT cap
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard('Removal Candidate', 95), edhrecCard('Generic Payoff', 80)],
      },
    } as unknown as GenerationState['edhrecData'];
    ROLE_OF.set('Removal Candidate', 'removal');
    const roleTargets = { ramp: 5, removal: 2, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(1);
    // Removal Candidate would win on raw priority (95 > 80) but is blocked —
    // it's a DIFFERENT role than the evicted ramp card, and removal is
    // already at its own cap (4).
    expect(result.conversions[0].added).toBe('Generic Payoff');
  });

  it('allows a same-role replacement even though that role is over its own cap (net-zero swap)', () => {
    const state = makeState();
    const cards = addRampCards(state, 8); // ramp target 5, cap 7 -> 1 over
    state.edhrecData = {
      cardlists: {
        // Incumbents get their OWN low pool entries — with no entry at all,
        // their survival score would fall back to the role's average pool
        // inclusion (defect 7 fix), which in a fixture with only ONE 'ramp'
        // pool entry would equal the candidate's own score and never clear
        // the improvement margin against it.
        allNonLand: [...cards.map((c) => edhrecCard(c.name, 5)), edhrecCard('Ramp Payoff', 90)],
      },
    } as unknown as GenerationState['edhrecData'];
    ROLE_OF.set('Ramp Payoff', 'ramp'); // same role as every evictable candidate
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    // A same-role swap removes one ramp card and adds one back — the count
    // never increases, so it must not be blocked by ramp's own cap.
    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('Ramp Payoff');
  });

  it('allows a deficit-role candidate to win the vacated slot (no artificial non-reactive-only filter)', () => {
    const state = makeState();
    addRampCards(state, 8); // ramp: over cap
    // removal target 8, currently only 1 in deck -> deeply under cap
    const removalCard = scryfallCard('Removal_1');
    ROLE_OF.set(removalCard.name, 'removal');
    state.usedNames.add(removalCard.name);
    state.categories.synergy.push(removalCard);
    state.edhrecData = {
      cardlists: {
        allNonLand: [edhrecCard('Removal Payoff', 90), edhrecCard('Generic Payoff', 70)],
      },
    } as unknown as GenerationState['edhrecData'];
    ROLE_OF.set('Removal Payoff', 'removal');
    const roleTargets = { ramp: 5, removal: 8, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    // The higher-priority REMOVAL-role candidate is a legitimate winner —
    // its own role (removal) has plenty of room under cap.
    expect(result.conversions[0].added).toBe('Removal Payoff');
    // E1061: ramp is then at its cap (7/5) but still above target, and the
    // generic payoff clears the doubled in-cap bar.
    expect(result.conversions).toHaveLength(2);
    expect(result.conversions[1].added).toBe('Generic Payoff');
    expect(result.conversions[1].reason).toContain('Ramp is above target (7/5).');
  });

  it('never applies more than MAX_SURPLUS_CONVERSIONS swaps', () => {
    const state = makeState();
    addRampCards(state, 20); // target 3 -> tolerance max(2, round(0.6))=2 -> cap 5; 15 over
    state.edhrecData = {
      cardlists: {
        allNonLand: Array.from({ length: 10 }, (_, i) => edhrecCard(`Payoff_${i + 1}`, 90 - i)),
      },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 3, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toHaveLength(MAX_SURPLUS_CONVERSIONS);
  });

  it('still functions (priority-only ranking) when lift pools are empty', () => {
    const state = makeState();
    addRampCards(state, 8);
    state.edhrecData = {
      cardlists: { allNonLand: [edhrecCard('Payoff A', 90)] },
    } as unknown as GenerationState['edhrecData'];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
    // liftScoreOf always 0 (default in makeCtx) — clusterScore contributes nothing.
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));
    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0].added).toBe('Payoff A');
  });

  // ── Defect 2 regressions (live-eval gate) ──────────────────────────────────
  describe('eviction ordering on realistic inclusion spreads', () => {
    it('evicts the lowest-inclusion ramp card, never a high-inclusion one (Kozilek repro)', () => {
      const state = makeState();
      const names = [
        'Thran Dynamo',
        'Rise of the Eldrazi',
        'Mox Diamond',
        'Manakin',
        'Hedron Crawler',
      ];
      const cards = names.map((n) => scryfallCard(n));
      for (const c of cards) {
        ROLE_OF.set(c.name, 'ramp');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...cards);
      // Pad to real surplus (target 5, cap 7 -> need 8) with fillers scored
      // ABOVE Mox Diamond's 6% so Mox Diamond stays the unambiguous worst —
      // an unscored filler would default to survival 0, below Mox Diamond,
      // and mask the very ordering bug this test exists to catch.
      const fillers = addRampCards(state, 3, 'Filler');

      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Thran Dynamo', 90.2),
            edhrecCard('Rise of the Eldrazi', 49),
            edhrecCard('Mox Diamond', 6),
            edhrecCard('Manakin', 12.1),
            edhrecCard('Hedron Crawler', 23.4),
            ...fillers.map((c, i) => edhrecCard(c.name, 15 + i)),
            edhrecCard('Payoff A', 40), // clears the margin over Mox Diamond (6) only
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Mox Diamond');
      expect(state.usedNames.has('Thran Dynamo')).toBe(true);
      expect(state.usedNames.has('Rise of the Eldrazi')).toBe(true);
    });

    it('protects a lift-connected card even when its regex role reads reactive (Warstorm Surge repro)', () => {
      const state = makeState();
      const payoff = scryfallCard('Warstorm Surge'); // regex-tagged 'removal' but a live token payoff
      const filler = scryfallCard('Weak Removal Filler');
      ROLE_OF.set(payoff.name, 'removal');
      ROLE_OF.set(filler.name, 'removal');
      state.usedNames.add(payoff.name);
      state.usedNames.add(filler.name);
      state.categories.synergy.push(payoff, filler);
      // 3 more removal fillers to build surplus (target 2, cap 4 -> need 5).
      const extra = Array.from({ length: 3 }, (_, i) => scryfallCard(`Removal_${i + 1}`));
      for (const c of extra) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...extra);

      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Payoff A', 40)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 };
      // Neither `payoff` nor `filler` has an EDHREC pool entry (priority 0) —
      // only the lift signal distinguishes them.
      const ctx = makeCtx(state, {
        roleTargets,
        liftScoreOf: (name) => (name === 'Warstorm Surge' ? 5000 : 0),
      });
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions.length).toBeGreaterThan(0);
      expect(result.conversions.some((c) => c.cut === 'Warstorm Surge')).toBe(false);
    });
  });

  // ── Defect 3 regressions (live-eval gate) ──────────────────────────────────
  describe('total-deck budget headroom', () => {
    it('rejects a swap whose price delta would push the deck over the budget ask', () => {
      const state = makeState();
      const cheap = scryfallCard('Lightning Bolt', { prices: { usd: '0.83' } });
      ROLE_OF.set(cheap.name, 'removal');
      state.usedNames.add(cheap.name);
      state.categories.synergy.push(cheap);
      const extra = Array.from({ length: 4 }, (_, i) =>
        scryfallCard(`Removal_${i + 1}`, { prices: { usd: '1.00' } })
      );
      for (const c of extra) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...extra);
      // Deck total = 0.83 + 4*1.00 = 4.83; ask is exactly 4.83 (zero headroom).
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Brightstone Ritual', 90)], // priced ABOVE the cut -> breaches
        },
      } as unknown as GenerationState['edhrecData'];
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 },
        deckBudget: 4.83,
        scryfallCardMap: new Map([
          ['Brightstone Ritual', scryfallCard('Brightstone Ritual', { prices: { usd: '2.58' } })],
        ]),
      });
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions).toEqual([]);
      expect(state.usedNames.has('Lightning Bolt')).toBe(true);
    });

    it('accepts a swap that fits the remaining budget headroom', () => {
      const state = makeState();
      const cheap = scryfallCard('Lightning Bolt', { prices: { usd: '0.83' } });
      ROLE_OF.set(cheap.name, 'removal');
      state.usedNames.add(cheap.name);
      state.categories.synergy.push(cheap);
      const extra = Array.from({ length: 4 }, (_, i) =>
        scryfallCard(`Removal_${i + 1}`, { prices: { usd: '1.00' } })
      );
      for (const c of extra) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...extra);
      // Deck total = 4.83; ask 10 -> plenty of headroom for a $2.58 candidate.
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Brightstone Ritual', 90)] },
      } as unknown as GenerationState['edhrecData'];
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 },
        deckBudget: 10,
        scryfallCardMap: new Map([
          ['Brightstone Ritual', scryfallCard('Brightstone Ritual', { prices: { usd: '2.58' } })],
        ]),
      });
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Brightstone Ritual');
    });

    it('requires a strictly cheaper card once the deck is already over the ask', () => {
      const state = makeState();
      const pricey = scryfallCard('Pricey Removal', { prices: { usd: '5.00' } });
      ROLE_OF.set(pricey.name, 'removal');
      state.usedNames.add(pricey.name);
      state.categories.synergy.push(pricey);
      const extra = Array.from({ length: 4 }, (_, i) =>
        scryfallCard(`Removal_${i + 1}`, { prices: { usd: '1.00' } })
      );
      for (const c of extra) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...extra);
      // Deck total = 5 + 4 = 9, already over the $5 ask.
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Same Price Payoff', 90), edhrecCard('Cheaper Payoff', 85)],
        },
      } as unknown as GenerationState['edhrecData'];
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 },
        deckBudget: 5,
        scryfallCardMap: new Map([
          ['Same Price Payoff', scryfallCard('Same Price Payoff', { prices: { usd: '5.00' } })],
          ['Cheaper Payoff', scryfallCard('Cheaper Payoff', { prices: { usd: '4.00' } })],
        ]),
      });
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions).toHaveLength(1);
      // Same-price-as-cut (delta 0) is rejected while already over ask;
      // strictly cheaper (delta -1) is accepted.
      expect(result.conversions[0].added).toBe('Cheaper Payoff');
    });
  });

  // E572: with no deck budget set, nothing weighed a conversion's price. Sythis
  // partial50 traded Exploration (42%, $30.70) for Teferi's Protection (22%,
  // $48.58): a staple for a pricier, less-played card.
  describe('price bar with no deck budget (E572)', () => {
    function sythisRamp(): GenerationState {
      const state = makeState();
      const specs: [string, string][] = [
        ['Exploration', '30.70'],
        ['Cultivate', '0.50'],
        ['Rampant Growth', '0.30'],
        ['Wild Growth', '0.40'],
        ['Farseek', '0.45'],
        ['Kodama’s Reach', '0.60'],
      ];
      for (const [name, usd] of specs) {
        ROLE_OF.set(name, 'ramp');
        state.usedNames.add(name);
        state.categories.ramp.push(scryfallCard(name, { prices: { usd } }));
      }
      return state;
    }
    const ctxFor = (state: GenerationState, name: string, usd: string) =>
      makeCtx(state, {
        roleTargets: { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 },
        scryfallCardMap: new Map([[name, scryfallCard(name, { prices: { usd } })]]),
      });
    // Teferi's Protection reads as protection, so the keeper (E563) lets it
    // take a staple's slot: the price bar is the only thing left to judge it.
    const asProtection = (name: string) =>
      vi.mocked(readsAsProtection).mockImplementation((c) => c.name === name);
    const pool = (state: GenerationState, name: string, inclusion: number, exploration = 42) => {
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            ...[
              ['Exploration', exploration],
              ['Cultivate', 70],
              ['Rampant Growth', 68],
              ['Wild Growth', 66],
              ['Farseek', 64],
              ['Kodama’s Reach', 62],
            ].map(([n, i]) => edhrecCard(n as string, i as number)),
            { ...edhrecCard(name, inclusion), synergy: 0.6 },
          ],
        },
      } as unknown as GenerationState['edhrecData'];
    };

    it("does not trade Exploration for the pricier, less-played Teferi's Protection", () => {
      const state = sythisRamp();
      asProtection("Teferi's Protection");
      pool(state, "Teferi's Protection", 22);
      const result = applyRoleSurplusRebalance(
        state,
        ctxFor(state, "Teferi's Protection", '48.58')
      );
      expect(result.conversions.some((c) => c.cut === 'Exploration')).toBe(false);
      expect(state.usedNames.has('Exploration')).toBe(true);
    });

    it('still converts into a pricier card played enough more to pay the bar', () => {
      const state = sythisRamp();
      asProtection("Teferi's Protection");
      pool(state, "Teferi's Protection", 75);
      const result = applyRoleSurplusRebalance(
        state,
        ctxFor(state, "Teferi's Protection", '48.58')
      );
      expect(result.conversions[0]).toMatchObject({
        cut: 'Exploration',
        added: "Teferi's Protection",
      });
    });

    it('still converts into a cheaper, less-played payoff (price is never the only reason)', () => {
      const state = sythisRamp();
      pool(state, 'Smothering Tithe', 22, 35); // a 35% Exploration is no staple
      const result = applyRoleSurplusRebalance(state, ctxFor(state, 'Smothering Tithe', '12.00'));
      expect(result.conversions[0]).toMatchObject({ cut: 'Exploration' });
    });
  });

  // E572 gate round 2: the bar must not veto a conversion on play rate alone
  // when the price gap is small or the incoming card is the deck's theme.
  describe('price bar scope (E572 round 2)', () => {
    function rampSurplus(leaving: [string, string], incoming: EDHRECCard & { synergy?: number }) {
      const state = makeState();
      const specs: [string, string][] = [
        leaving,
        ['Cultivate', '0.50'],
        ['Rampant Growth', '0.30'],
        ['Wild Growth', '0.40'],
        ['Farseek', '0.45'],
        ['Kodama’s Reach', '0.60'],
      ];
      for (const [name, usd] of specs) {
        ROLE_OF.set(name, 'ramp');
        state.usedNames.add(name);
        state.categories.ramp.push(scryfallCard(name, { prices: { usd } }));
      }
      return { state, incoming };
    }
    const run = (
      leaving: [string, string],
      leavingIncl: number,
      incoming: EDHRECCard & { synergy?: number; isThemeSynergyCard?: boolean },
      usd: string
    ) => {
      const { state } = rampSurplus(leaving, incoming);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard(leaving[0], leavingIncl),
            ...[
              ['Cultivate', 70],
              ['Rampant Growth', 68],
              ['Wild Growth', 66],
              ['Farseek', 64],
              ['Kodama’s Reach', 62],
            ].map(([n, i]) => edhrecCard(n as string, i as number)),
            incoming,
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, {
          roleTargets: { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 },
          scryfallCardMap: new Map([
            [incoming.name, scryfallCard(incoming.name, { prices: { usd } })],
          ]),
        })
      );
      return result.conversions;
    };

    it('lets Path to Exile ($0.75, 36%) replace Astral Cornucopia ($0.29, 43%): no premium past the free line', () => {
      // Whatever lets the keeper pass a lower-inclusion answer, the price bar
      // must not add a play-rate veto over a $0.46 gap.
      FREE_INTERACTION_NAMES.add('Path to Exile');
      const conversions = run(
        ['Astral Cornucopia', '0.29'],
        43,
        { ...edhrecCard('Path to Exile', 36.1), synergy: 0.6 },
        '0.75'
      );
      expect(conversions[0]).toMatchObject({
        cut: 'Astral Cornucopia',
        added: 'Path to Exile',
      });
    });

    it('lets Reanimate ($9.81, 29.7%, synergy 0.06) replace a cheap 13% card', () => {
      const conversions = run(
        ['Wight of the Reliquary', '0.30'],
        13,
        { ...edhrecCard('Reanimate', 29.7), synergy: 0.058 },
        '9.81'
      );
      expect(conversions[0]).toMatchObject({ cut: 'Wight of the Reliquary', added: 'Reanimate' });
    });
  });

  // E488 (meren-budget100 at $97.83/$100): the worst draw cards couldn't fund
  // the payoff, so the walk climbed to the one expensive draw card whose
  // eviction freed enough money and cut Protean Hulk (survival 90) while
  // Vampiric Rites and Deadbridge Chant (10) stayed.
  describe('budget-bound eviction reach (E488)', () => {
    function drawDeck(state: GenerationState, specs: [string, number, string][]): void {
      for (const [name, , usd] of specs) {
        const c = scryfallCard(name, { prices: { usd } });
        ROLE_OF.set(name, 'cardDraw');
        state.usedNames.add(name);
        state.categories.cardDraw.push(c);
      }
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Payoff', 95),
            ...specs.map(([name, inclusion]) => edhrecCard(name, inclusion)),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
    }
    const payoffCtx = (state: GenerationState, deckBudget: number) => {
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 2 }, // cap 4
        deckBudget,
      });
      ctx.scryfallCardMap.set('Payoff', scryfallCard('Payoff', { prices: { usd: '5.00' } }));
      return ctx;
    };

    it("never cuts a role's best card just because evicting it funds the swap", () => {
      const state = makeState();
      drawDeck(state, [
        ['Vampiric Rites', 10, '0.30'],
        ['Deadbridge Chant', 10, '0.30'],
        ['Draw Filler A', 20, '0.30'],
        ['Draw Filler B', 20, '0.30'],
        ['Protean Hulk', 60, '5.00'],
      ]);
      // Total $6.20 on a $6.20 ask: only evicting the $5 Hulk pays for Payoff.
      const result = applyRoleSurplusRebalance(state, payoffCtx(state, 6.2));

      expect(result.conversions).toEqual([]);
      expect(state.usedNames.has('Protean Hulk')).toBe(true);
    });

    it('still steps past a stuck worst card to a near-tie', () => {
      const state = makeState();
      drawDeck(state, [
        ['Vampiric Rites', 10, '0.30'],
        ['Deadbridge Chant', 10, '0.30'],
        ['Draw Filler A', 20, '0.30'],
        ['Pricey Filler', 20, '5.00'],
        ['Protean Hulk', 60, '5.00'],
      ]);
      // Total $10.90 on an $11.10 ask: a $4.70 delta doesn't fit, a $0 one does.
      const result = applyRoleSurplusRebalance(state, payoffCtx(state, 11.1));

      expect(result.conversions.map((c) => [c.cut, c.added])).toEqual([
        ['Pricey Filler', 'Payoff'],
      ]);
    });
  });

  // ── Defect 4 regression (live-eval gate) ───────────────────────────────────
  // A same-role replacement is a net-zero swap for that role's count (see the
  // 'net-zero swap' test above) — this reproduces the FULL under-firing bug:
  // when the global-worst surplus card's only real candidate is cross-role
  // and blocked, the pass must move on to the next-worst surplus card
  // instead of giving up entirely (this silently zeroed out Talrand/
  // meren-budget100/the-ur-dragon/atraxa-bracket2 and cut Isshin off after 1
  // of ~4 expected conversions).
  it('does not stall the whole pass when the global-worst card has no legal replacement', () => {
    const state = makeState();
    // Global worst (lowest survival, tried first): a removal card with no
    // pool entry at all (priority 0).
    const removalWorst = scryfallCard('Removal Worst');
    ROLE_OF.set(removalWorst.name, 'removal');
    state.usedNames.add(removalWorst.name);
    state.categories.synergy.push(removalWorst);
    const removalPad = Array.from({ length: 4 }, (_, i) => scryfallCard(`Removal_${i + 1}`));
    for (const c of removalPad) {
      ROLE_OF.set(c.name, 'removal');
      state.usedNames.add(c.name);
      c.prices = { usd: '1.00' };
    }
    state.categories.synergy.push(...removalPad); // removal: 5 total, target 2 -> cap 4, 1 over

    // Ramp is ALSO over cap, and its incumbents have a slightly better
    // (but still weak) survival score than Removal Worst, so they're tried
    // SECOND, not first.
    const rampCards = addRampCards(state, 8); // target 5 -> cap 7, 1 over

    state.edhrecData = {
      cardlists: {
        allNonLand: [
          // Clears the margin for both the removal and ramp incumbents on
          // raw priority, but its role is 'ramp' — which is ALSO over cap,
          // so it can only ever legally replace a RAMP incumbent (net-zero),
          // never the removal one (a real role-count increase).
          edhrecCard('Ramp Payoff', 30),
          ...rampCards.map((c, i) => edhrecCard(c.name, 5 + i)), // slightly > 0, so tried 2nd
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    ROLE_OF.set('Ramp Payoff', 'ramp');

    const roleTargets = { ramp: 5, removal: 2, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    // Removal Worst (tried first) has no legal replacement — Ramp Payoff is
    // cross-role and removal is already at cap. The pass must move on and
    // still convert the ramp surplus instead of giving up entirely.
    expect(result.conversions.length).toBeGreaterThan(0);
    expect(result.conversions.every((c) => c.cut !== 'Removal Worst')).toBe(true);
    expect(state.usedNames.has('Removal Worst')).toBe(true); // untouched — never found a legal swap
  });

  // ── Defect 5 regressions (round-2 live-eval gate) ──────────────────────────
  describe('price sanity on incoming candidates', () => {
    it('rejects a wildly-pricier candidate and disclose the price of the one it accepts instead', () => {
      const state = makeState();
      const cheapEviction = scryfallCard('Ornithopter of Paradise', { prices: { usd: '0.77' } });
      ROLE_OF.set(cheapEviction.name, 'ramp');
      state.usedNames.add(cheapEviction.name);
      state.categories.synergy.push(cheapEviction);
      // Fillers with a decent score so Ornithopter (inclusion 0) stays the
      // clear worst and is tried first.
      const fillers = Array.from({ length: 7 }, (_, i) => scryfallCard(`Filler_${i + 1}`));
      for (const c of fillers) {
        ROLE_OF.set(c.name, 'ramp');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...fillers);

      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Ornithopter of Paradise', 0),
            ...fillers.map((c) => edhrecCard(c.name, 20)),
            edhrecCard('Mishras Workshop', 90), // clears margin on priority, but 20x+ pricier
            edhrecCard('Near Equivalent', 50), // clears margin, modestly pricier
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 },
        scryfallCardMap: new Map([
          ['Mishras Workshop', scryfallCard('Mishras Workshop', { prices: { usd: '3000.97' } })],
          ['Near Equivalent', scryfallCard('Near Equivalent', { prices: { usd: '5.00' } })],
        ]),
      });
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Ornithopter of Paradise');
      expect(result.conversions[0].added).toBe('Near Equivalent');
      expect(state.usedNames.has('Mishras Workshop')).toBe(false);
      // A large price delta must appear in the disclosure text.
      expect(result.conversions[0].reason).toMatch(/\+\$4\.23/);
    });

    it('exempts a combo piece from the price-sanity ceiling', () => {
      const state = makeState();
      const cheap = scryfallCard('Cheap Ramp', { prices: { usd: '1.00' } });
      ROLE_OF.set(cheap.name, 'ramp');
      state.usedNames.add(cheap.name);
      state.categories.synergy.push(cheap);
      const fillers = Array.from({ length: 7 }, (_, i) => scryfallCard(`Filler_${i + 1}`));
      for (const c of fillers) {
        ROLE_OF.set(c.name, 'ramp');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...fillers);

      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Cheap Ramp', 5),
            ...fillers.map((c) => edhrecCard(c.name, 20)),
            edhrecCard('Combo Piece', 90),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const ctx = makeCtx(state, {
        roleTargets: { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 },
        scryfallCardMap: new Map([
          ['Combo Piece', scryfallCard('Combo Piece', { prices: { usd: '3000.00' } })],
        ]),
      });
      state.comboCardNames.add('Combo Piece'); // live combo-assembly signal
      const result = applyRoleSurplusRebalance(state, ctx);

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Combo Piece');
    });
  });

  // ── Defect 6 regressions (round-2 live-eval gate) ──────────────────────────
  describe('role-exit priority over same-role churn', () => {
    it('picks a true role-exit conversion over a higher-priority same-role candidate', () => {
      const state = makeState();
      const removalWorst = scryfallCard('Removal Worst');
      ROLE_OF.set(removalWorst.name, 'removal');
      state.usedNames.add(removalWorst.name);
      state.categories.synergy.push(removalWorst);
      const pad = Array.from({ length: 4 }, (_, i) => scryfallCard(`Removal_${i + 1}`));
      for (const c of pad) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...pad); // removal: 5 total, target 2 -> cap 4, 1 over

      state.edhrecData = {
        cardlists: {
          allNonLand: [
            // Incumbents get their own LOW pool entries — otherwise, with no
            // entry at all, they'd fall back to the role average (defect 7
            // fix), which with only 'Removal Payoff' in the pool as a
            // 'removal'-tagged entry would equal ITS score and never clear
            // the improvement margin against it.
            edhrecCard('Removal Worst', 5),
            ...pad.map((c) => edhrecCard(c.name, 5)),
            edhrecCard('Removal Payoff', 90), // higher priority, but SAME role — must lose to the role-exit
            edhrecCard('Payoff', 50), // lower priority, but role-null -> a genuine role-exit
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Removal Payoff', 'removal');
      const roleTargets = { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions[0].added).toBe('Payoff');
      expect(result.conversions[0].reason).toMatch(/over cap/);
      // ROLE_LABEL is lowercase; the reason opens a sentence, so it's capitalized.
      expect(result.conversions[0].reason).toMatch(/^[A-Z]/);
      expect(result.conversions[0].reason).not.toMatch(/The count stays/);
      // E1061: the same-role candidate still upgrades the role once the exit
      // has brought it to its cap, without claiming the role is over cap.
      expect(result.conversions).toHaveLength(2);
      expect(result.conversions[1].added).toBe('Removal Payoff');
      expect(result.conversions[1].reason).toMatch(/^Removal is at 4\/2\. .*The count stays/);
    });

    it('labels a same-role swap as an upgrade, never as fixing the overage', () => {
      const state = makeState();
      const cards = addRampCards(state, 8); // no cross-role candidate exists at all
      state.edhrecData = {
        cardlists: {
          allNonLand: [...cards.map((c) => edhrecCard(c.name, 5)), edhrecCard('Ramp Payoff', 90)],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Ramp Payoff', 'ramp');
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Ramp Payoff');
      expect(result.conversions[0].reason).toMatch(/Upgraded to Ramp Payoff/);
      expect(result.conversions[0].reason).toMatch(/The count stays/);
    });

    it('caps same-role upgrades at MAX_SAME_ROLE_UPGRADES even with plenty of surplus left', () => {
      const state = makeState();
      const cards = addRampCards(state, 20); // target 3 -> cap 5; 15 over, no cross-role candidate exists
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            ...cards.map((c) => edhrecCard(c.name, 5)),
            ...Array.from({ length: 10 }, (_, i) => edhrecCard(`Ramp Payoff_${i + 1}`, 90 - i)),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      for (let i = 1; i <= 10; i++) ROLE_OF.set(`Ramp Payoff_${i}`, 'ramp');
      const roleTargets = { ramp: 3, removal: 0, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      // Every candidate is same-role — the pass must NOT spend its whole
      // 6-swap budget on churn that never reduces the ramp overage.
      expect(result.conversions.length).toBeLessThanOrEqual(3);
      expect(result.conversions.length).toBeGreaterThan(0);
    });
  });

  // Meren of Clan Nel Toth: the two same-role upgrades went by role order, to
  // Grisly Salvage -> Bolas's Citadel (card draw) and ramp, and the removal
  // upgrade Liliana (15%) -> Grave Pact (34%) never ran.
  describe('same-role upgrades are ranked across roles by what they gain', () => {
    it('spends the upgrades on the largest gains, not on the roles most over target', () => {
      const state = makeState();
      const mk = (role: RoleKey, prefix: string, n: number) => {
        const cards = Array.from({ length: n }, (_, i) => scryfallCard(`${prefix}_${i + 1}`));
        for (const c of cards) {
          ROLE_OF.set(c.name, role);
          state.usedNames.add(c.name);
        }
        state.categories.synergy.push(...cards);
        return cards;
      };
      const ramp = mk('ramp', 'Rock', 7);
      const draw = mk('cardDraw', 'Draw', 7);
      const removal = mk('removal', 'Kill', 6);
      for (const n of ['Rock Payoff', 'Draw Payoff', 'Grave Pact']) {
        ROLE_OF.set(n, n === 'Rock Payoff' ? 'ramp' : n === 'Draw Payoff' ? 'cardDraw' : 'removal');
      }
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            ...[...ramp, ...draw, ...removal].map((c) => edhrecCard(c.name, 15)),
            edhrecCard('Rock Payoff', 36),
            edhrecCard('Draw Payoff', 34),
            edhrecCard('Grave Pact', 70),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 3, removal: 3, boardwipe: 0, cardDraw: 3 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));
      const added = result.conversions.map((c) => c.added);
      expect(added[0]).toBe('Grave Pact');
      expect(added).toHaveLength(3);
    });
  });

  // ── Defect 7 regression (round-2 live-eval gate) ───────────────────────────
  describe('eviction ordering with pool-absent incumbents', () => {
    it('never evicts a pool-absent premium card ahead of a genuinely weak, pool-listed one (atraxa-bracket2 repro)', () => {
      const state = makeState();
      // "Path to Exile": absent from THIS generation's (bracket-restricted)
      // pool entirely — before the fix this defaulted to survival 0,
      // guaranteeing it looked like the worst card in its role.
      const premium = scryfallCard('Path to Exile');
      ROLE_OF.set(premium.name, 'removal');
      state.usedNames.add(premium.name);
      state.categories.synergy.push(premium);

      const weak = scryfallCard('Whisper of the Dross');
      ROLE_OF.set(weak.name, 'removal');
      state.usedNames.add(weak.name);
      state.categories.synergy.push(weak);

      // Establishes a role average (35) comfortably above the weak card's
      // real inclusion (5) but with no bearing on the premium card at all
      // (which has no entry and falls back to this average).
      const decent = [
        scryfallCard('Decent Removal 1'),
        scryfallCard('Decent Removal 2'),
        scryfallCard('Decent Removal 3'),
      ];
      for (const c of decent) {
        ROLE_OF.set(c.name, 'removal');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...decent);

      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Whisper of the Dross', 5),
            edhrecCard('Decent Removal 1', 40),
            edhrecCard('Decent Removal 2', 45),
            edhrecCard('Decent Removal 3', 50),
            edhrecCard('Payoff', 25), // clears the margin over Whisper (5) only
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Whisper of the Dross');
      expect(state.usedNames.has('Path to Exile')).toBe(true);
    });
  });

  // E112/E113: board wipes get a tighter surplus band (cap = target + 1) than
  // every other reactive role's generic max(2, 20%). The tightening lives ONLY
  // in this post-fill pass (BOARDWIPE_SURPLUS_TOLERANCE), not at pick time, so
  // the deck-appropriate low-inclusion wipes get picked and the quality-aware
  // survival score below chooses which survive. Cap is target+1, NOT target:
  // trimming to exactly target pushed at-target decks under their own wipe
  // target in iter-15 r3 (atraxa 3/3, meren 2/1). Panel evidence: sythis 4/2,
  // isshin 3/1 carried genuine target+2 piles the critics flagged.
  describe('boardwipe overshoot cap (E112/E113)', () => {
    function addWipeCards(state: GenerationState, count: number, prefix = 'Wipe'): ScryfallCard[] {
      const cards = Array.from({ length: count }, (_, i) => scryfallCard(`${prefix}_${i + 1}`));
      for (const c of cards) {
        ROLE_OF.set(c.name, 'boardwipe');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...cards);
      return cards;
    }

    it('trims a target+2 wipe overshoot down to target+1', () => {
      const state = makeState();
      addWipeCards(state, 5); // target 3 -> cap 4 (tol 1) -> 1 over
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Wipe Payoff', 90)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 3, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      const remainingWipes = state.categories.synergy.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      expect(remainingWipes).toHaveLength(4); // target + 1
    });

    it('trims down to target+1, never below (a bigger overshoot)', () => {
      const state = makeState();
      addWipeCards(state, 4); // target 1 -> cap 2 (tol 1) -> 2 over
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Wipe Payoff 1', 90), edhrecCard('Wipe Payoff 2', 85)],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(2);
      const remainingWipes = state.categories.synergy.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      expect(remainingWipes).toHaveLength(2); // target + 1, never below
    });

    it('is an exact no-op when the wipe count is already at target+1 (leaves at-target decks alone)', () => {
      const state = makeState();
      addWipeCards(state, 4); // target 3 -> cap 4, exactly at cap (not over)
      const before = state.categories.synergy;
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 3, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toEqual([]);
      expect(state.categories.synergy).toBe(before);
    });
  });

  // E1002: Emrakul + Eldrazi on 2026-10-13. Three symmetric-reading wipes against
  // a cap of 2, so the surplus pass cut the lowest-included one, Ugin, the Spirit
  // Dragon (50.6%), for Eldritch Immunity (62.7%). Oracle text and inclusions below
  // are the real ones (Scryfall bulk, EDHREC Emrakul Eldrazi page).
  describe('a staple planeswalker is not the surplus sweeper (E1002)', () => {
    const ALL_IS_DUST = 'All Is Dust';
    const CALAMITY = 'Calamity of the Titans';
    const UGIN = 'Ugin, the Spirit Dragon';

    function seatWipes(state: GenerationState, specs: Array<{ name: string; type: string }>): void {
      for (const spec of specs) {
        const card = scryfallCard(spec.name, { type_line: spec.type });
        ROLE_OF.set(spec.name, 'boardwipe');
        state.usedNames.add(spec.name);
        state.categories.boardWipes.push(card);
      }
    }

    it('cuts the sorcery sweeper that costs the same, keeping the 50.6% walker', () => {
      const state = makeState();
      seatWipes(state, [
        { name: ALL_IS_DUST, type: 'Kindred Sorcery — Eldrazi' },
        { name: CALAMITY, type: 'Sorcery' },
        { name: UGIN, type: 'Legendary Planeswalker — Ugin' },
      ]);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard(ALL_IS_DUST, 94),
            edhrecCard(CALAMITY, 55.4),
            edhrecCard(UGIN, 50.6),
            edhrecCard('Eldritch Immunity', 62.7),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 2, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions.map((c) => c.cut)).toEqual([CALAMITY]);
      const names = state.categories.boardWipes.map((c) => c.name);
      expect(names).toContain(UGIN);
      expect(names).toContain(ALL_IS_DUST);
    });

    // All Is Dust: "Each player sacrifices all permanents they control that are one
    // or more colors." Scored as the worst wipe to keep in an artifact deck (-1244
    // against Calamity's -915), though a colorless deck loses nothing to it.
    function allIsDustVsCalamity(colorIdentity: string[]) {
      const state = makeState();
      state.context = { ...state.context, colorIdentity } as GenerationState['context'];
      seatWipes(state, [
        { name: ALL_IS_DUST, type: 'Kindred Sorcery — Eldrazi' },
        { name: CALAMITY, type: 'Sorcery' },
        { name: 'Toxic Deluge', type: 'Sorcery' },
      ]);
      COLORED_ONLY_WIPE_NAMES.add(ALL_IS_DUST);
      WIPE_SCOPE_OF.set(ALL_IS_DUST, { ...EMPTY_WIPE_SCOPE, all: true });
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard(ALL_IS_DUST, 50),
            edhrecCard(CALAMITY, 55.4),
            edhrecCard('Toxic Deluge', 43),
            edhrecCard('Eldritch Immunity', 80),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 2, cardDraw: 0 };
      return applyRoleSurplusRebalance(
        state,
        makeCtx(state, {
          roleTargets,
          isBoardCentricPlan: true,
          deckTypeTargets: { artifact: 12, creature: 20 },
        })
      );
    }

    it('reads a colored-only sweep as clean in a colorless deck, so All Is Dust stays', () => {
      expect(allIsDustVsCalamity([]).conversions.map((c) => c.cut)).toEqual(['Toxic Deluge']);
    });

    it('still bills the same sweep to its collateral in a colored deck', () => {
      expect(allIsDustVsCalamity(['W']).conversions.map((c) => c.cut)).toEqual([ALL_IS_DUST]);
    });

    it('still cuts a walker the page does not play before a sweeper it does', () => {
      const state = makeState();
      seatWipes(state, [
        { name: 'Toxic Deluge', type: 'Sorcery' },
        { name: 'Damnation', type: 'Sorcery' },
        { name: 'Chandra, Flamecaller', type: 'Legendary Planeswalker — Chandra' },
      ]);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Toxic Deluge', 43),
            edhrecCard('Damnation', 41),
            edhrecCard('Chandra, Flamecaller', 4),
            edhrecCard('A Better Card', 80),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 2, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions.map((c) => c.cut)).toEqual(['Chandra, Flamecaller']);
    });
  });

  // E113 follow-up (iter-19): (a) board-centric decks (isBoardCentricPlan)
  // still shipped target+1 wipes because BOARDWIPE_SURPLUS_TOLERANCE was
  // global; scoping it to 0 for a board-centric plan closes that residual.
  // (b) nothing upstream of this pass ever ADDS a card to close a boardwipe
  // deficit (meren-base 0 vs target 1, ur-dragon 1 vs 3) — Phase 3 backfills
  // it through the same quality-aware machinery every other boardwipe pick
  // in this pass uses.
  describe('E113 follow-up: board-centric tol-0 + boardwipe deficit backfill', () => {
    function addWipeCards(state: GenerationState, count: number, prefix = 'Wipe'): ScryfallCard[] {
      const cards = Array.from({ length: count }, (_, i) => scryfallCard(`${prefix}_${i + 1}`));
      for (const c of cards) {
        ROLE_OF.set(c.name, 'boardwipe');
        state.usedNames.add(c.name);
      }
      state.categories.synergy.push(...cards);
      return cards;
    }

    it('trims a board-centric target+1 pile down to exactly target (tol scoped to 0)', () => {
      const state = makeState();
      addWipeCards(state, 2); // target 1, board-centric cap 1 (tol 0) -> 1 over
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Wipe Payoff', 90)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions).toHaveLength(1);
      const remainingWipes = state.categories.synergy.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      expect(remainingWipes).toHaveLength(1); // exactly target, not target+1
    });

    it('E166: never evicts a card the validated wipe count does not hold, so it trims a real wipe', () => {
      // meren, live: raw-tagged wipes Golgari Charm, Toxic Deluge, Massacre
      // Wurm and Liliana, Dreadhorde General, whose text reads as removal.
      // Evicting Liliana "because wipes are 4/2" decremented a count she was
      // never in, and three real wipes shipped against a cap of 2.
      const state = makeState();
      addWipeCards(state, 3);
      const walker = scryfallCard('Edict Walker', { type_line: 'Legendary Planeswalker' });
      ROLE_OF.set(walker.name, 'boardwipe');
      VALIDATED_OF.set(walker.name, 'removal');
      state.usedNames.add(walker.name);
      state.categories.synergy.push(walker);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Wipe Payoff', 90),
            edhrecCard('Wipe_1', 30),
            edhrecCard('Wipe_2', 30),
            edhrecCard('Wipe_3', 30),
            edhrecCard('Edict Walker', 1), // the worst-scored card: first to go on the raw tag
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 2, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).not.toBe('Edict Walker');
      expect(state.categories.synergy.map((c) => c.name)).toContain('Edict Walker');
      const validatedWipes = state.categories.synergy.filter(
        (c) =>
          (VALIDATED_OF.has(c.name) ? VALIDATED_OF.get(c.name) : ROLE_OF.get(c.name)) ===
          'boardwipe'
      );
      expect(validatedWipes).toHaveLength(2); // exactly the board-centric cap
    });

    it('leaves the identical target+1 pile alone when the plan is NOT board-centric (global tol-1 unaffected)', () => {
      const state = makeState();
      addWipeCards(state, 2); // target 1, generic cap 2 (tol 1) -> not over
      const before = state.categories.synergy;
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: false })
      );

      expect(result.conversions).toEqual([]);
      expect(state.categories.synergy).toBe(before);
    });

    it('never trims a board-centric deck below its own wipe target on a bigger overshoot', () => {
      const state = makeState();
      addWipeCards(state, 4); // target 1, board-centric cap 1 (tol 0) -> 3 over
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Wipe Payoff 1', 90),
            edhrecCard('Wipe Payoff 2', 85),
            edhrecCard('Wipe Payoff 3', 80),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions).toHaveLength(3); // 4 -> 1, three evictions
      const remainingWipes = state.categories.synergy.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      expect(remainingWipes.length).toBeGreaterThanOrEqual(1); // never below target
      expect(remainingWipes).toHaveLength(1); // trims all the way to target, not past it
    });

    it('is a no-op on a board-centric deck already exactly at target', () => {
      const state = makeState();
      addWipeCards(state, 1); // exactly at target
      const before = state.categories.synergy;
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(
        state,
        makeCtx(state, { roleTargets, isBoardCentricPlan: true })
      );

      expect(result.conversions).toEqual([]);
      expect(state.categories.synergy).toBe(before);
    });

    it('backfills a boardwipe deficit, preferring the one-sided/low-collateral candidate over a symmetric one', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ONE_SIDED_WIPE_NAMES.clear();
      ROLE_OF.set('One-Sided Wipe', 'boardwipe');
      ROLE_OF.set('Symmetric Wipe', 'boardwipe');
      ONE_SIDED_WIPE_NAMES.add('One-Sided Wipe');
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            // Higher raw EDHREC priority, but symmetric — must lose to the
            // one-sided candidate through wipeQualityPenalty, never raw
            // inclusion.
            edhrecCard('Symmetric Wipe', 90),
            edhrecCard('One-Sided Wipe', 60),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('One-Sided Wipe');
      expect(result.conversions[0].cut).toBe('Filler A');
      expect(state.usedNames.has('One-Sided Wipe')).toBe(true);
      expect(state.usedNames.has('Filler A')).toBe(false);
    });

    it('does not backfill past target, and is a no-op when boardwipe is already at target', () => {
      const state = makeState();
      addWipeCards(state, 1); // already at target
      const before = state.categories.synergy;
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toEqual([]);
      expect(state.categories.synergy).toBe(before);
    });

    it('never opens a new deficit while closing a boardwipe one — skips a donor whose own role is exactly at its target', () => {
      const state = makeState();
      // Ramp is exactly at its own target (5) — evicting it would open a new
      // ramp deficit, so it must be skipped in favor of the roleless filler.
      addRampCards(state, 5);
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Wipe Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Wipe Candidate', 'boardwipe');
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Filler A');
      // Every ramp card survives — donating one would have dropped ramp
      // below its own target.
      const remainingRamp = state.categories.synergy.filter((c) => ROLE_OF.get(c.name) === 'ramp');
      expect(remainingRamp).toHaveLength(5);
    });

    // Donor-defect fix 3 (orchestrator diff-review): readsAsProtection()
    // deliberately returns false for a free-interaction piece (#1037's
    // overlap exclusion), so a Fierce Guardianship/Commandeer-class roleless
    // card was protected by nothing in the donor pool and — on raw priority
    // alone — the cheapest candidate to cut.
    // E563: with every donor a kept card the backfill makes no swap, and says why
    // (the deficit note must not call that "lost out to stronger picks").
    it('records a role it found no donor for because the deck keeps every candidate', () => {
      const state = makeState();
      const donor = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(donor);
      state.keeperBlocked = new Set();
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Filler A', 45), edhrecCard('Wipe Candidate', 30)],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Wipe Candidate', 'boardwipe');
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(0);
      expect(state.keeperBlocked.has('role:boardwipe')).toBe(true);
    });

    // E563: the keeper blocks a downgrade, not a donation to a better-played card.
    it('lets a kept staple donate its slot to a boardwipe played more often', () => {
      const state = makeState();
      const donor = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(donor);
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Filler A', 45), edhrecCard('Wipe Candidate', 70)],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Wipe Candidate', 'boardwipe');
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Filler A');
      expect(result.conversions[0].added).toBe('Wipe Candidate');
    });

    it('never chooses a free-interaction filler as the boardwipe-deficit donor, even when it scores lowest', () => {
      const state = makeState();
      const freeInteraction = scryfallCard('Fierce Guardianship');
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Fierce Guardianship');
      state.usedNames.add('Filler A');
      state.categories.utility.push(freeInteraction, filler);
      FREE_INTERACTION_NAMES.add('Fierce Guardianship');
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Fierce Guardianship', 5), // lowest priority — would be
            // the eviction target without the isFreeInteraction guard.
            edhrecCard('Filler A', 30),
            edhrecCard('Wipe Candidate', 70),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Wipe Candidate', 'boardwipe');
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Filler A');
      expect(state.usedNames.has('Fierce Guardianship')).toBe(true);
    });

    // Donor-defect fix 2 (orchestrator diff-review, this wave's own E128 bug
    // class): the donor sort is a brand-new eviction ranking — without its
    // own ownedBoostFor term, an owned filler that only won its pick-time
    // slot via cardPicking.ts's owned boost reads as the worst donor and gets
    // silently evicted, undoing collectionStrategy='prefer'. Mirrors the
    // E122 "keeps an owned near-tie incumbent" test's magnitudes exactly.
    it('never evicts an owned near-tie filler as the boardwipe-deficit donor (ownedBoostFor symmetry)', () => {
      const state = makeState();
      const ownedFiller = scryfallCard('Owned Filler');
      const plainFiller = scryfallCard('Plain Filler');
      state.usedNames.add('Owned Filler');
      state.usedNames.add('Plain Filler');
      state.categories.utility.push(ownedFiller, plainFiller);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Owned Filler', 15), // worst on raw priority alone —
            // boosted to 15 + OWNED_PRIORITY_BOOST(40) = 55 once owned.
            edhrecCard('Plain Filler', 20),
            edhrecCard('Wipe Candidate', 70),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      ROLE_OF.set('Wipe Candidate', 'boardwipe');
      state.cfg.collectionStrategy = 'prefer';
      state.context.collectionNames = new Set(['Owned Filler']);
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('Plain Filler');
      expect(state.usedNames.has('Owned Filler')).toBe(true);
    });
  });

  // E160: Phase 3's backfill generalizes from boardwipe-only
  // (DEFICIT_BACKFILL_ROLES = ['boardwipe', 'removal']) — pick-time slot
  // competition can displace an under-target removal bearer with no
  // disclosure anywhere (E139 gate: lathril lost Assassin's Trophy, removal
  // 7/8 -> 6/8, outcompeted not devalued). Mirrors the boardwipe-backfill
  // describe block above; the donor/replacement machinery is identical,
  // just parameterized by role instead of hardcoded to boardwipe.
  describe('E160: removal deficit backfill', () => {
    it('backfills a removal deficit, seating the pool candidate and disclosing the under-target wording', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ROLE_OF.set('Removal Candidate', 'removal');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Removal Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 1, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Removal Candidate');
      expect(result.conversions[0].cut).toBe('Filler A');
      expect(result.conversions[0].reason).toMatch(/Removal is under target \(0\/1\)/);
      expect(state.usedNames.has('Removal Candidate')).toBe(true);
      expect(state.usedNames.has('Filler A')).toBe(false);
    });

    // Every donor exclusion class findRoleDeficitDonor enforces, pinned
    // together for the removal path specifically (generalizing the role
    // param must not have quietly dropped one of these for a non-boardwipe
    // deficit) — mirrors Phase 1/2's own isProtected/isFreeInteraction
    // pinned tests above, plus the donor role-slack guard.
    it('refuses every disqualified donor for a removal backfill and falls through to the one legal filler', () => {
      const state = makeState();

      const mustIncludeFiller = scryfallCard('MustInclude Filler');
      mustIncludeFiller.isMustInclude = true;
      const comboFiller = scryfallCard('Combo Filler');
      const stapleFiller = scryfallCard('Staple Filler', { isStapleRock: true });
      const protectionFiller = scryfallCard('Protection Filler');
      const freeInteractionFiller = scryfallCard('Free Interaction Filler');
      const legalFiller = scryfallCard('Legal Filler');
      for (const c of [
        mustIncludeFiller,
        comboFiller,
        stapleFiller,
        protectionFiller,
        freeInteractionFiller,
        legalFiller,
      ]) {
        state.usedNames.add(c.name);
        state.categories.utility.push(c);
      }
      state.comboCardNames.add('Combo Filler');
      FREE_INTERACTION_NAMES.add('Free Interaction Filler');
      vi.mocked(readsAsProtection).mockImplementation((c) => c.name === 'Protection Filler');
      // Ramp sits EXACTLY at its own target — donating one would drop ramp
      // under target, so every ramp card is refused too.
      addRampCards(state, 5);

      ROLE_OF.set('Removal Candidate', 'removal');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Removal Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 5, removal: 1, boardwipe: 0, cardDraw: 0 };
      try {
        const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

        expect(result.conversions).toHaveLength(1);
        expect(result.conversions[0].cut).toBe('Legal Filler');
        expect(result.conversions[0].added).toBe('Removal Candidate');
        for (const name of [
          'MustInclude Filler',
          'Combo Filler',
          'Staple Filler',
          'Protection Filler',
          'Free Interaction Filler',
        ]) {
          expect(state.usedNames.has(name)).toBe(true);
        }
        const remainingRamp = state.categories.synergy.filter(
          (c) => ROLE_OF.get(c.name) === 'ramp'
        );
        expect(remainingRamp).toHaveLength(5);
      } finally {
        vi.mocked(readsAsProtection).mockReturnValue(false);
      }
    });

    it('lets a boardwipe donate to a removal backfill only when boardwipe has slack above its own target', () => {
      const state = makeState();
      addBoardWipes(state, [{ name: 'Wipe_1' }, { name: 'Wipe_2' }]); // target 1, count 2 -> 1 of slack
      ROLE_OF.set('Removal Candidate', 'removal');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Removal Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 1, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Removal Candidate');
      expect(['Wipe_1', 'Wipe_2']).toContain(result.conversions[0].cut);
      // Boardwipe still meets its own target after donating the slack copy.
      const remainingWipes = state.categories.boardWipes.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      expect(remainingWipes).toHaveLength(1);
    });

    it('refuses a boardwipe donor for a removal backfill when boardwipe sits exactly at its own target', () => {
      const state = makeState();
      addBoardWipes(state, [{ name: 'Wipe_1' }]); // target 1, count 1 -> zero slack
      ROLE_OF.set('Removal Candidate', 'removal');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Removal Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 1, boardwipe: 1, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      // No legal donor anywhere in the deck (the only card would open a NEW
      // boardwipe deficit) — the removal deficit goes unconverted.
      expect(result.conversions).toEqual([]);
      expect(state.usedNames.has('Wipe_1')).toBe(true);
      expect(state.usedNames.has('Removal Candidate')).toBe(false);
    });

    it('stops backfilling a removal deficit exactly at target even with more legal donors and candidates available', () => {
      const state = makeState();
      const fillers = Array.from({ length: 4 }, (_, i) => scryfallCard(`Filler_${i + 1}`));
      for (const f of fillers) {
        state.usedNames.add(f.name);
        state.categories.utility.push(f);
      }
      for (let i = 1; i <= 4; i++) ROLE_OF.set(`Removal Candidate ${i}`, 'removal');
      state.edhrecData = {
        cardlists: {
          allNonLand: Array.from({ length: 4 }, (_, i) =>
            edhrecCard(`Removal Candidate ${i + 1}`, 90 - i)
          ),
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(2);
      const untouchedFillers = fillers.filter((f) => state.usedNames.has(f.name));
      expect(untouchedFillers).toHaveLength(2); // only 2 of 4 donors spent
    });

    it('never applies more than MAX_SURPLUS_CONVERSIONS swaps backfilling a large removal deficit', () => {
      const state = makeState();
      const fillers = Array.from({ length: 10 }, (_, i) => scryfallCard(`Filler_${i + 1}`));
      for (const f of fillers) {
        state.usedNames.add(f.name);
        state.categories.utility.push(f);
      }
      for (let i = 1; i <= 10; i++) ROLE_OF.set(`Removal Candidate ${i}`, 'removal');
      state.edhrecData = {
        cardlists: {
          allNonLand: Array.from({ length: 10 }, (_, i) =>
            edhrecCard(`Removal Candidate ${i + 1}`, 90 - i)
          ),
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 10, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(MAX_SURPLUS_CONVERSIONS);
    });

    it('backfills boardwipe before removal when both are deficient and the shared budget is tight (DEFICIT_BACKFILL_ROLES order)', () => {
      const state = makeState();
      const fillers = Array.from({ length: 8 }, (_, i) => scryfallCard(`Filler_${i + 1}`));
      for (const f of fillers) {
        state.usedNames.add(f.name);
        state.categories.utility.push(f);
      }
      for (let i = 1; i <= 4; i++) {
        ROLE_OF.set(`Wipe Candidate ${i}`, 'boardwipe');
        ROLE_OF.set(`Removal Candidate ${i}`, 'removal');
      }
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            ...Array.from({ length: 4 }, (_, i) => edhrecCard(`Wipe Candidate ${i + 1}`, 90 - i)),
            ...Array.from({ length: 4 }, (_, i) =>
              edhrecCard(`Removal Candidate ${i + 1}`, 90 - i)
            ),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 4, boardwipe: 4, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      // Shared 6-swap budget can't close both 4-card deficits (8 needed) —
      // boardwipe (first in DEFICIT_BACKFILL_ROLES) exhausts its own deficit
      // in full before removal gets a turn with what's left.
      expect(result.conversions).toHaveLength(MAX_SURPLUS_CONVERSIONS);
      const addedRoles = result.conversions.map((c) => ROLE_OF.get(c.added));
      expect(addedRoles.filter((r) => r === 'boardwipe')).toHaveLength(4);
      expect(addedRoles.filter((r) => r === 'removal')).toHaveLength(2);
    });
  });

  // E122 follow-up (E82 attempt-6 pick/cut symmetry): survivalScoreOf and
  // findReplacement must weigh ownership the SAME way cardPicking.ts's
  // priorityWithBoosts does at pick time, or an owned card that only made
  // the cut because of that boost gets evicted right back out here.
  describe('E122: owned-preference symmetry in survival scoring', () => {
    function addRampIncumbents(
      state: GenerationState,
      specs: Array<{ name: string; inclusion: number }>
    ): void {
      for (const { name, inclusion } of specs) {
        ROLE_OF.set(name, 'ramp');
        state.usedNames.add(name);
        state.categories.synergy.push(scryfallCard(name));
        (state.edhrecData!.cardlists.allNonLand as EDHRECCard[]).push(edhrecCard(name, inclusion));
      }
    }

    it('keeps an owned near-tie incumbent that would otherwise have been evicted', () => {
      const state = makeState();
      state.edhrecData = {
        cardlists: { allNonLand: [] },
      } as unknown as GenerationState['edhrecData'];
      // 7 non-owned at inclusion=20 (priority 20) + 1 owned at inclusion=15
      // (priority 15 — the worst on raw priority alone, by less than
      // OWNED_PRIORITY_BOOST=40). Target 5 -> cap 7, 1 over.
      const nonOwned = Array.from({ length: 7 }, (_, i) => ({
        name: `RampNonOwned_${i + 1}`,
        inclusion: 20,
      }));
      addRampIncumbents(state, [...nonOwned, { name: 'RampOwned', inclusion: 15 }]);
      state.edhrecData!.cardlists.allNonLand.push(edhrecCard('Payoff A', 90));
      state.cfg.collectionStrategy = 'prefer';
      state.context.collectionNames = new Set(['RampOwned']);
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };

      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Payoff A');
      // Boosted survival score (15 + 40 = 55) beats every 20-priority
      // non-owned incumbent, so RampOwned is NOT the one cut.
      expect(result.conversions[0].cut).not.toBe('RampOwned');
      expect(state.usedNames.has('RampOwned')).toBe(true);
    });

    it('still evicts a clearly-worse owned card — the bias is bounded', () => {
      const state = makeState();
      state.edhrecData = {
        cardlists: { allNonLand: [] },
      } as unknown as GenerationState['edhrecData'];
      // 7 non-owned at inclusion=60 vs 1 owned at inclusion=5. Even fully
      // boosted (5 + OWNED_PRIORITY_BOOST = 45) the owned card stays well
      // below the non-owned incumbents — it's genuinely the worst card, not
      // a near-tie, so ownership must not save it.
      const nonOwned = Array.from({ length: 7 }, (_, i) => ({
        name: `RampNonOwned_${i + 1}`,
        inclusion: 60,
      }));
      addRampIncumbents(state, [...nonOwned, { name: 'RampOwned', inclusion: 5 }]);
      expect(5 + OWNED_PRIORITY_BOOST).toBeLessThan(60); // sanity: gap really is unbridgeable
      state.edhrecData!.cardlists.allNonLand.push(edhrecCard('Payoff A', 90));
      state.cfg.collectionStrategy = 'prefer';
      state.context.collectionNames = new Set(['RampOwned']);
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };

      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('RampOwned');
      expect(state.usedNames.has('RampOwned')).toBe(false);
    });

    it('no collection / strategy off: eviction order is untouched (byte-identical to today)', () => {
      const state = makeState();
      state.edhrecData = {
        cardlists: { allNonLand: [] },
      } as unknown as GenerationState['edhrecData'];
      const nonOwned = Array.from({ length: 7 }, (_, i) => ({
        name: `RampNonOwned_${i + 1}`,
        inclusion: 20,
      }));
      addRampIncumbents(state, [...nonOwned, { name: 'RampOwned', inclusion: 15 }]);
      state.edhrecData!.cardlists.allNonLand.push(edhrecCard('Payoff A', 90));
      // collectionStrategy stays 'full' (makeState default) and no
      // collectionNames is set — strategy='prefer' is required for any
      // boost, so this must evict the lowest raw-priority incumbent exactly
      // as it did before this PR.
      const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };

      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].cut).toBe('RampOwned');
    });

    // E123 zero-slack guard: an owned-boost-driven conversion must never push
    // the exited role's live count below its own target — cardPicking.ts's
    // ownership term only reorders WHICH card survives an already-over-cap
    // role, it never widens how far this pass is allowed to cut. Boardwipe
    // carries the tightest tolerance in the codebase (BOARDWIPE_SURPLUS_
    // TOLERANCE = 1, vs roleCapTolerance's floor of 2 for ramp/removal/
    // cardDraw), so target=1 here is the tightest margin reachable — the
    // same boundary the pre-existing non-owned "never below" test (boardwipe
    // overshoot cap describe, above) pins, now proven to hold when the
    // survivor set is reshaped by the owned boost.
    it('never drops the exited role below target even when the owned boost reshuffles survivors', () => {
      const state = makeState();
      state.edhrecData = {
        cardlists: { allNonLand: [] },
      } as unknown as GenerationState['edhrecData'];
      const wipes = Array.from({ length: 3 }, (_, i) => ({
        name: `WipeNonOwned_${i + 1}`,
        inclusion: 30,
      }));
      for (const { name, inclusion } of [...wipes, { name: 'WipeOwned', inclusion: 25 }]) {
        ROLE_OF.set(name, 'boardwipe');
        state.usedNames.add(name);
        state.categories.synergy.push(scryfallCard(name));
        state.edhrecData!.cardlists.allNonLand.push(edhrecCard(name, inclusion));
      }
      state.edhrecData!.cardlists.allNonLand.push(
        edhrecCard('Wipe Payoff 1', 90),
        edhrecCard('Wipe Payoff 2', 85)
      );
      state.cfg.collectionStrategy = 'prefer';
      state.context.collectionNames = new Set(['WipeOwned']);
      // target 1 -> cap 2 (boardwipe tolerance 1) -> 4 incumbents is 2 over.
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 1, cardDraw: 0 };

      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(2);
      expect(result.conversions.map((c) => c.cut)).not.toContain('WipeOwned');
      expect(state.usedNames.has('WipeOwned')).toBe(true);
      const remainingWipes = state.categories.synergy.filter(
        (c) => ROLE_OF.get(c.name) === 'boardwipe'
      );
      // target + 1, never below target — the zero-slack floor holds exactly
      // as it does without ownership in play.
      expect(remainingWipes).toHaveLength(2);
    });
  });

  // E161: DEFICIT_BACKFILL_ROLES completes the reactive set (ramp, cardDraw)
  // — the E139 re-gate measured krenko shipping ramp 7/11 after re-ranking
  // displaced Arcane Signet + a coherence-added Phyrexian Altar, with the
  // backfill unable to answer (removal-only at the time). Same machinery,
  // two more roles; ordering keeps boardwipe > removal > ramp > cardDraw.
  describe('E161: ramp + cardDraw deficit backfill', () => {
    it('backfills a ramp deficit, seating the pool candidate and disclosing the under-target wording', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ROLE_OF.set('Ramp Candidate', 'ramp');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Ramp Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 1, removal: 0, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Ramp Candidate');
      expect(result.conversions[0].reason).toMatch(/Ramp is under target \(0\/1\)/);
    });

    it('backfills a cardDraw deficit through the same machinery', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ROLE_OF.set('Draw Candidate', 'cardDraw');
      state.edhrecData = {
        cardlists: { allNonLand: [edhrecCard('Draw Candidate', 80)] },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 1 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Draw Candidate');
      expect(result.conversions[0].reason).toMatch(/Card draw is under target \(0\/1\)/);
    });

    it('spends a lone donor on removal before ramp (DEFICIT_BACKFILL_ROLES order)', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ROLE_OF.set('Removal Candidate', 'removal');
      ROLE_OF.set('Ramp Candidate', 'ramp');
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Removal Candidate', 80), edhrecCard('Ramp Candidate', 90)],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 1, removal: 1, boardwipe: 0, cardDraw: 0 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Removal Candidate');
    });

    it('spends a lone donor on ramp before cardDraw (DEFICIT_BACKFILL_ROLES order)', () => {
      const state = makeState();
      const filler = scryfallCard('Filler A');
      state.usedNames.add('Filler A');
      state.categories.utility.push(filler);
      ROLE_OF.set('Ramp Candidate', 'ramp');
      ROLE_OF.set('Draw Candidate', 'cardDraw');
      state.edhrecData = {
        cardlists: {
          allNonLand: [edhrecCard('Ramp Candidate', 80), edhrecCard('Draw Candidate', 90)],
        },
      } as unknown as GenerationState['edhrecData'];
      const roleTargets = { ramp: 1, removal: 0, boardwipe: 0, cardDraw: 1 };
      const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

      expect(result.conversions).toHaveLength(1);
      expect(result.conversions[0].added).toBe('Ramp Candidate');
    });
  });
});

// E1061: the cross-pass seat ranking fills a role to its target, not past its
// cap, so a surplus pass that only ran over cap stopped improving decks:
// Meren kept a 15% Liliana in removal with Sheoldred, Whispering One (36%)
// unseated, and Yuriko at bracket 4 kept a 21% Preordain at card draw 22/18
// with Force of Negation (39%) unpicked.
describe('applyRoleSurplusRebalance at and above target, inside the cap (E1061)', () => {
  beforeEach(() => {
    vi.mocked(readsAsProtection).mockImplementation(() => false);
    ROLE_OF.clear();
    NONBO_FLAGGED.clear();
    ONE_SIDED_WIPE_NAMES.clear();
    COLORED_ONLY_WIPE_NAMES.clear();
    WIPE_SCOPE_OF.clear();
    FREE_INTERACTION_NAMES.clear();
    VALIDATED_OF.clear();
  });

  /** `seated` in the deck with their role, plus `unseated` pool entries. */
  function deckWith(
    role: RoleKey,
    seated: [string, number][],
    unseated: [string, number, RoleKey | null][]
  ): GenerationState {
    const state = makeState();
    for (const [name] of seated) {
      ROLE_OF.set(name, role);
      state.usedNames.add(name);
      state.categories.utility.push(scryfallCard(name));
    }
    for (const [name, , r] of unseated) if (r) ROLE_OF.set(name, r);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          ...seated.map(([name, incl]) => edhrecCard(name, incl)),
          ...unseated.map(([name, incl]) => edhrecCard(name, incl)),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    return state;
  }

  it('upgrades a role sitting exactly at its target, not only one over its cap', () => {
    const state = deckWith(
      'removal',
      [
        ['Weak Removal', 15],
        ['Mid Removal A', 30],
        ['Mid Removal B', 31],
      ],
      [['Better Removal', 36, 'removal']]
    );
    const roleTargets = { ramp: 0, removal: 3, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toEqual([
      expect.objectContaining({ cut: 'Weak Removal', added: 'Better Removal' }),
    ]);
    expect(result.conversions[0].reason).toContain('Removal is at 3/3.');
    expect(result.conversions[0].reason).not.toContain('over cap');
  });

  it('never lets a role at its target trade a card to another role', () => {
    const state = deckWith(
      'removal',
      [
        ['Weak Removal', 15],
        ['Mid Removal A', 30],
        ['Mid Removal B', 31],
      ],
      [['Roleless Payoff', 90, null]]
    );
    const roleTargets = { ramp: 0, removal: 3, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));

    expect(result.conversions).toEqual([]);
    expect(state.usedNames.has('Weak Removal')).toBe(true);
  });

  it('converts a role above target inside its cap only past twice the usual bar', () => {
    // Ramp 6 on a target of 5 (cap 7): one card above target, not over cap.
    const seated: [string, number][] = [
      ['Ramp A', 10],
      ['Ramp B', 40],
      ['Ramp C', 40],
      ['Ramp D', 40],
      ['Ramp E', 40],
      ['Ramp F', 40],
    ];
    const roleTargets = { ramp: 5, removal: 0, boardwipe: 0, cardDraw: 0 };

    // 35 points over Ramp A clears the doubled bar (30).
    const clears = deckWith('ramp', seated, [['Force of Negation', 45, null]]);
    const converted = applyRoleSurplusRebalance(clears, makeCtx(clears, { roleTargets }));
    expect(converted.conversions).toEqual([
      expect.objectContaining({ cut: 'Ramp A', added: 'Force of Negation' }),
    ]);
    expect(converted.conversions[0].reason).toContain('Ramp is above target (6/5).');

    // 25 points over it clears the usual bar (15) but not the doubled one.
    const short = deckWith('ramp', seated, [['Force of Negation', 35, null]]);
    expect(applyRoleSurplusRebalance(short, makeCtx(short, { roleTargets })).conversions).toEqual(
      []
    );
  });

  it('stops converting inside the cap at the role target', () => {
    const state = deckWith(
      'ramp',
      [
        ['Ramp A', 5],
        ['Ramp B', 6],
        ['Ramp C', 7],
      ],
      [
        ['Payoff A', 90, null],
        ['Payoff B', 89, null],
        ['Payoff C', 88, null],
      ]
    );
    // Target 2, cap 4: three ramp cards, one above target.
    const roleTargets = { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 };
    const result = applyRoleSurplusRebalance(state, makeCtx(state, { roleTargets }));
    expect(result.conversions).toHaveLength(1);
    expect(state.categories.utility.filter((c) => ROLE_OF.get(c.name) === 'ramp')).toHaveLength(2);
  });
});
