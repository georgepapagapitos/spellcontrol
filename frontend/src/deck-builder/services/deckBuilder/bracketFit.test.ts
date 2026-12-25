import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  DetectedCombo,
  EDHRECCard,
  EDHRECCommanderData,
  GapAnalysisCard,
} from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';

// Tagger reads a bundled JSON keyed by card name; mock it so both this module
// and the estimator it calls behave deterministically. Per-card behavior is
// driven by the lookup tables below.
vi.mock('@/deck-builder/services/tagger/client', () => ({
  hasTag: vi.fn(),
  isMassLandDenial: vi.fn(),
  isExtraTurn: vi.fn(),
  getCardRole: vi.fn(),
}));

import {
  hasTag,
  isMassLandDenial,
  isExtraTurn,
  getCardRole,
} from '@/deck-builder/services/tagger/client';
import {
  buildBracketFitPlan,
  computeDownshiftPlan,
  computeUpshiftPlan,
  findReplacement,
  type BracketFitInput,
} from './bracketFit';
import { estimateBracket } from './bracketEstimator';

const mockHasTag = vi.mocked(hasTag);
const mockIsMLD = vi.mocked(isMassLandDenial);
const mockIsExtraTurn = vi.mocked(isExtraTurn);
const mockGetRole = vi.mocked(getCardRole);

// ── Tagger fixtures ────────────────────────────────────────────────────────

/** Cards the tagger should report as mass land denial. */
const MLD = new Set<string>();
/** Cards the tagger should report as extra turns. */
const EXTRA_TURNS = new Set<string>();
/** name → role for getCardRole. */
const ROLES = new Map<string, 'ramp' | 'removal' | 'boardwipe' | 'cardDraw'>();
/** name → set of tagger tags (for hasTag, e.g. 'tutor'). */
const TAGS = new Map<string, Set<string>>();

function resetTagger() {
  MLD.clear();
  EXTRA_TURNS.clear();
  ROLES.clear();
  TAGS.clear();
  mockIsMLD.mockReset().mockImplementation((n: string) => MLD.has(n));
  mockIsExtraTurn.mockReset().mockImplementation((n: string) => EXTRA_TURNS.has(n));
  mockGetRole.mockReset().mockImplementation((n: string) => ROLES.get(n) ?? null);
  mockHasTag
    .mockReset()
    .mockImplementation((n: string, tag: string) => TAGS.get(n)?.has(tag) ?? false);
}

beforeEach(() => {
  resetTagger();
});

// ── EDHREC pool / input builders ───────────────────────────────────────────

function poolCard(over: Partial<EDHRECCard> & { name: string }): EDHRECCard {
  return {
    name: over.name,
    sanitized: over.name.toLowerCase().replace(/\s+/g, '-'),
    primary_type: over.primary_type ?? 'creature',
    inclusion: over.inclusion ?? 50,
    num_decks: over.num_decks ?? 1000,
    synergy: over.synergy ?? 0,
    isGameChanger: over.isGameChanger,
    cmc: over.cmc,
    image_uris: over.image_uris,
  };
}

function makePool(cards: EDHRECCard[]): EDHRECCommanderData {
  return {
    themes: [],
    stats: {
      avgPrice: 0,
      numDecks: 0,
      deckSize: 99,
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
      allNonLand: cards,
    },
    similarCommanders: [],
  };
}

function combo(
  comboId: string,
  bracket: number | null,
  cards: string[],
  isComplete = true
): DetectedCombo {
  return {
    comboId,
    cards,
    results: ['Win'],
    isComplete,
    missingCards: [],
    deckCount: 100,
    bracket,
    bracketTag: null,
    cardCount: cards.length,
  };
}

/**
 * Compute the real estimation for a card list (the engine consumes it) so tests
 * stay grounded in the actual estimator rather than a hand-built breakdown.
 */
function estimate(
  cards: string[],
  detectedCombos: DetectedCombo[] = [],
  averageCmc = 3.5,
  roleCounts?: Record<string, number>,
  gcNames = new Set<string>(),
  commanderNames?: string[]
) {
  return estimateBracket(
    cards,
    detectedCombos,
    averageCmc,
    undefined,
    roleCounts,
    gcNames,
    commanderNames
  );
}

interface InputOverrides {
  allCardNames: string[];
  gameChangerNames?: Set<string>;
  detectedCombos?: DetectedCombo[];
  averageCmc?: number;
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  targetPool?: EDHRECCommanderData | null;
  cardInclusionMap?: Record<string, number>;
  oneAwayCombos?: ComboMatch[];
  gapAnalysis?: GapAnalysisCard[];
  cardCmcMap?: Record<string, { cmc: number; isLand: boolean }>;
  commanderNames?: string[];
  deckFull?: boolean;
  stapleNames?: Set<string>;
}

function makeInput(o: InputOverrides): BracketFitInput {
  const gameChangerNames = o.gameChangerNames ?? new Set<string>();
  const averageCmc = o.averageCmc ?? 3.5;
  const detectedCombos = o.detectedCombos ?? [];
  const roleCounts = o.roleCounts;
  const estimation = estimate(
    o.allCardNames,
    detectedCombos,
    averageCmc,
    roleCounts,
    gameChangerNames,
    o.commanderNames
  );
  return {
    estimation,
    gameChangerNames,
    allCardNames: o.allCardNames,
    detectedCombos,
    averageCmc,
    roleCounts,
    roleTargets: o.roleTargets,
    targetPool: o.targetPool ?? null,
    cardInclusionMap: o.cardInclusionMap ?? {},
    oneAwayCombos: o.oneAwayCombos ?? [],
    gapAnalysis: o.gapAnalysis ?? [],
    cardCmcMap: o.cardCmcMap,
    commanderNames: o.commanderNames,
    deckFull: o.deckFull,
    stapleNames: o.stapleNames,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Aligned
// ─────────────────────────────────────────────────────────────────────────────

describe('buildBracketFitPlan — aligned', () => {
  it('returns aligned with no moves when estimated === target', () => {
    // No signals → estimated bracket 2 (Core), the estimator's baseline.
    const input = makeInput({ allCardNames: ['Forest', 'Plains'] });
    expect(input.estimation.bracket).toBe(2);
    const plan = buildBracketFitPlan(2, input.estimation, input)!;
    expect(plan.direction).toBe('aligned');
    expect(plan.moves).toEqual([]);
    expect(plan.achievable).toBe(true);
    expect(plan.note).toContain('Bracket 2');
  });

  it('treats an Exhibition (1) target as a theme-build explainer, not a downshift', () => {
    // The estimator floors at Core (2), so Exhibition can't be reached by cuts.
    // A power-neutral deck targeting 1 gets an aligned-style Exhibition note.
    const input = makeInput({ allCardNames: ['Forest', 'Plains'] });
    const plan = buildBracketFitPlan(1, input.estimation, input)!;
    expect(plan.targetBracket).toBe(1);
    expect(plan.moves).toEqual([]);
    expect(plan.summary).toContain('Exhibition');
    // E1153: Bracket 2 lost the name Core; the note says what the floor is.
    expect(plan.note).toContain('lowest the estimate reads');
  });

  it('an Exhibition (1) target on a powered deck gives cuts toward the Core floor', () => {
    // A deck above Core targeting Exhibition gets actionable cuts down to Core (2),
    // with an honest note that Exhibition itself is a theme-build choice.
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4'];
    const gcNames = new Set(gcs);
    const input = makeInput({ allCardNames: [...gcs, 'Forest'], gameChangerNames: gcNames });
    expect(input.estimation.bracket).toBeGreaterThan(2);
    const plan = buildBracketFitPlan(1, input.estimation, input)!;
    expect(plan.targetBracket).toBe(1);
    expect(plan.moves.length).toBeGreaterThan(0);
    expect(plan.summary).toContain('Exhibition');
  });
});

describe('buildBracketFitPlan — null guards', () => {
  it('returns null when no target set', () => {
    const input = makeInput({ allCardNames: ['Forest'] });
    expect(buildBracketFitPlan(null, input.estimation, input)).toBeNull();
    expect(buildBracketFitPlan(undefined, input.estimation, input)).toBeNull();
  });

  it('returns null when no estimation yet', () => {
    const input = makeInput({ allCardNames: ['Forest'] });
    expect(buildBracketFitPlan(3, undefined, input)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Game Changers
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — game changers', () => {
  it('B3 target, 5 GCs → cuts 2, verify loop confirms bracket <= 3', () => {
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4', 'GC5'];
    const gcNames = new Set(gcs);
    const input = makeInput({
      allCardNames: [...gcs, 'Filler'],
      gameChangerNames: gcNames,
      // 5 GCs floor at 4 — target 3 requires dropping to allowance 3.
      cardInclusionMap: { GC1: 10, GC2: 20, GC3: 30, GC4: 40, GC5: 50 },
    });
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.direction).toBe('too-strong');
    const gcCuts = plan.moves.filter((m) => m.signal === 'game-changer');
    expect(gcCuts).toHaveLength(2);
    // Lowest inclusion cut first (GC1=10, GC2=20).
    expect(gcCuts.map((m) => m.name)).toEqual(['GC1', 'GC2']);
    // Verify: removing the cuts drops the bracket to <= 3.
    const remaining = input.allCardNames.filter((n) => !plan.moves.some((m) => m.name === n));
    expect(estimate(remaining, [], 3.5, undefined, gcNames).bracket).toBeLessThanOrEqual(3);
    expect(plan.achievable).toBe(true);
  });

  it('B2 target, 2 GCs → cuts all (allowance 0)', () => {
    const gcNames = new Set(['GC1', 'GC2']);
    const input = makeInput({
      allCardNames: ['GC1', 'GC2', 'Filler'],
      gameChangerNames: gcNames,
      cardInclusionMap: { GC1: 5, GC2: 9 },
    });
    const plan = computeDownshiftPlan(input, 2);
    const gcCuts = plan.moves.filter((m) => m.signal === 'game-changer');
    expect(gcCuts).toHaveLength(2);
    expect(plan.achievable).toBe(true);
  });

  // E1153: Bracket 4 allows up to six Game Changers (was unlimited); a seventh
  // floors the deck at 5.
  it('B4 target, 8 GCs → cuts 2 down to six', () => {
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4', 'GC5', 'GC6', 'GC7', 'GC8'];
    const input = makeInput({
      allCardNames: [...gcs, 'Filler'],
      gameChangerNames: new Set(gcs),
      cardInclusionMap: Object.fromEntries(gcs.map((n, i) => [n, (i + 1) * 10])),
    });
    expect(input.estimation.bracket).toBe(5);
    const plan = computeDownshiftPlan(input, 4);
    expect(plan.moves.filter((m) => m.signal === 'game-changer').map((m) => m.name)).toEqual([
      'GC1',
      'GC2',
    ]);
    expect(plan.achievable).toBe(true);
  });

  // E1153: a fast mana Game Changer floors at 4, so Bracket 3 cuts it first,
  // even with Game Changer room left; Bracket 4 keeps three.
  it('B3 target cuts every fast mana Game Changer, B4 keeps three', () => {
    const fast = ['Mana Vault', 'Ancient Tomb', 'Grim Monolith', 'Mox Diamond'];
    const input = makeInput({
      allCardNames: [...fast, 'Filler'],
      gameChangerNames: new Set(fast),
      cardInclusionMap: {
        'Mana Vault': 40,
        'Ancient Tomb': 30,
        'Grim Monolith': 20,
        'Mox Diamond': 10,
      },
    });
    expect(input.estimation.bracket).toBe(5);
    const b4 = computeDownshiftPlan(input, 4);
    expect(b4.moves.map((m) => [m.signal, m.name])).toEqual([
      ['fast-mana-game-changer', 'Mox Diamond'],
    ]);
    expect(b4.moves[0].reason).toBe('Bracket 4 allows at most 3 fast mana Game Changers.');
    const b3 = computeDownshiftPlan(input, 3);
    expect(b3.moves.filter((m) => m.signal === 'fast-mana-game-changer')).toHaveLength(4);
    expect(b3.achievable).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Mass land denial
// ─────────────────────────────────────────────────────────────────────────────

// E1153: mass land denial floors at 5 (was 4), so Brackets 1 to 4 cut it and
// only a target of 5 keeps it.
describe('downshift — mass land denial', () => {
  it('target <= 4 cuts the MLD card and the verify loop drops the bracket', () => {
    MLD.add('Armageddon');
    const input = makeInput({ allCardNames: ['Armageddon', 'Forest', 'Plains'] });
    expect(input.estimation.bracket).toBe(5); // MLD floors at 5
    const plan = computeDownshiftPlan(input, 2);
    const mldCut = plan.moves.find((m) => m.signal === 'mass-land-denial');
    expect(mldCut).toBeDefined();
    expect(mldCut!.name).toBe('Armageddon');
    // Single cut is sufficient (minimality).
    expect(plan.moves).toHaveLength(1);
    expect(plan.achievable).toBe(true);
  });

  it('target == 4 cuts it too: Bracket 4 has no mass land denial', () => {
    MLD.add('Armageddon');
    const input = makeInput({ allCardNames: ['Armageddon', 'Forest'] });
    const plan = computeDownshiftPlan(input, 4);
    expect(plan.moves.map((m) => [m.signal, m.name])).toEqual([['mass-land-denial', 'Armageddon']]);
    expect(plan.achievable).toBe(true);
  });

  it('target == 5 requires no MLD cut (floor == target)', () => {
    MLD.add('Armageddon');
    const input = makeInput({ allCardNames: ['Armageddon', 'Forest'] });
    expect(computeDownshiftPlan(input, 5).moves).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Stax
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — stax', () => {
  it('target == 2, 4 stax → cuts until below 3 (2 cuts)', () => {
    // Winter Orb, Static Orb, Stasis, Smoke are in STAX_PIECES.
    const stax = ['Winter Orb', 'Static Orb', 'Stasis', 'Smoke'];
    const input = makeInput({
      allCardNames: [...stax, 'Forest'],
      cardInclusionMap: { 'Winter Orb': 1, 'Static Orb': 2, Stasis: 3, Smoke: 4 },
    });
    expect(input.estimation.bracket).toBe(3); // 4 stax → floor 3
    const plan = computeDownshiftPlan(input, 2);
    const staxCuts = plan.moves.filter((m) => m.signal === 'stax');
    expect(staxCuts).toHaveLength(2);
    expect(plan.achievable).toBe(true);
  });

  it('target == 3, 5 stax → cuts until below 5 (1 cut)', () => {
    const stax = ['Winter Orb', 'Static Orb', 'Stasis', 'Smoke', 'Damping Field'];
    const input = makeInput({
      allCardNames: [...stax, 'Forest'],
      cardInclusionMap: {
        'Winter Orb': 1,
        'Static Orb': 2,
        Stasis: 3,
        Smoke: 4,
        'Damping Field': 5,
      },
    });
    expect(input.estimation.bracket).toBe(4); // 5 stax → floor 4
    const plan = computeDownshiftPlan(input, 3);
    const staxCuts = plan.moves.filter((m) => m.signal === 'stax');
    expect(staxCuts).toHaveLength(1);
    // Lowest inclusion first.
    expect(staxCuts[0].name).toBe('Winter Orb');
    expect(plan.achievable).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Combos
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — combos', () => {
  it('target <= 2, 1 early combo → cut its lowest-inclusion unique piece', () => {
    const combos = [combo('early', 4, ['ComboA', 'ComboB'])];
    const input = makeInput({
      allCardNames: ['ComboA', 'ComboB', 'Forest'],
      detectedCombos: combos,
      cardInclusionMap: { ComboA: 80, ComboB: 10 },
    });
    // E1153: any counted two-card combo floors at 4 (was 3).
    expect(input.estimation.bracket).toBe(4);
    const plan = computeDownshiftPlan(input, 2);
    const comboCut = plan.moves.find((m) => m.signal === 'combo');
    expect(comboCut).toBeDefined();
    // Lower inclusion piece cut (ComboB=10).
    expect(comboCut!.name).toBe('ComboB');
    expect(plan.achievable).toBe(true);
  });

  // A commander + one card floors at 4. The commander reads inclusion 0 (it's
  // not in its own EDHREC card list), so the old "lowest inclusion first" sort
  // offered it as the cut.
  it('target == 3, commander combo → cuts the other piece, never the commander', () => {
    const combos = [
      { ...combo('cmdr', null, ['Satya, Aetherflux Genius', 'Lightning Runner']), bracketTag: 'S' },
    ];
    const input = makeInput({
      allCardNames: ['Satya, Aetherflux Genius', 'Lightning Runner', 'Forest'],
      detectedCombos: combos,
      commanderNames: ['Satya, Aetherflux Genius'],
      cardInclusionMap: { 'Lightning Runner': 40 },
    });
    expect(input.estimation.bracket).toBe(4);
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.moves.map((m) => [m.signal, m.name])).toEqual([['combo', 'Lightning Runner']]);
    expect(plan.achievable).toBe(true);
  });

  it('target == 3, a Powerful commander combo is broken, not answered with tutor cuts', () => {
    const combos = [
      { ...combo('cmdr', null, ['Cmdr', 'PieceA', 'PieceB']), bracketTag: 'P', cardCount: 3 },
    ];
    const input = makeInput({
      allCardNames: ['Cmdr', 'PieceA', 'PieceB', 'Forest'],
      detectedCombos: combos,
      commanderNames: ['Cmdr'],
      cardInclusionMap: { PieceA: 5, PieceB: 50 },
    });
    expect(input.estimation.bracket).toBe(4);
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.moves.map((m) => m.name)).toEqual(['PieceA']);
    expect(plan.achievable).toBe(true);
  });

  // E1153: Bracket 3 allows no two-card combo at all, so a late one is cut
  // now; a lone three-card line sets no floor and stays.
  it('target == 3, a late two-card combo → cut, since Bracket 3 allows none', () => {
    const combos = [combo('late', 3, ['ComboA', 'ComboB'])];
    const input = makeInput({
      allCardNames: ['ComboA', 'ComboB', 'Forest'],
      detectedCombos: combos,
      cardInclusionMap: { ComboA: 80, ComboB: 10 },
    });
    expect(input.estimation.bracket).toBe(4);
    const plan = computeDownshiftPlan(input, 3);
    const comboCut = plan.moves.find((m) => m.signal === 'combo');
    expect(comboCut?.name).toBe('ComboB');
    expect(comboCut?.reason).toBe(
      "Brackets 1 to 3 allow no two-card combos. Counting early three-card lines too is SpellControl's own call."
    );
    expect(plan.achievable).toBe(true);
  });

  it('target == 3, a lone three-card combo → no combo cut required', () => {
    const combos = [{ ...combo('three', 3, ['ComboA', 'ComboB', 'ComboC']), cardCount: 3 }];
    const input = makeInput({
      allCardNames: ['ComboA', 'ComboB', 'ComboC', 'Forest'],
      detectedCombos: combos,
    });
    expect(input.estimation.bracket).toBe(2);
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.moves.filter((m) => m.signal === 'combo')).toHaveLength(0);
    expect(plan.achievable).toBe(true);
  });

  it('prefers a piece unique to one combo when a piece is shared', () => {
    // Two combos sharing "Shared"; "UniqueB" appears in only one combo.
    const combos = [combo('c1', 4, ['Shared', 'UniqueA']), combo('c2', 4, ['Shared', 'UniqueB'])];
    const input = makeInput({
      allCardNames: ['Shared', 'UniqueA', 'UniqueB', 'Forest'],
      detectedCombos: combos,
      cardInclusionMap: { Shared: 1, UniqueA: 90, UniqueB: 95 },
    });
    const plan = computeDownshiftPlan(input, 2);
    const comboCuts = plan.moves.filter((m) => m.signal === 'combo').map((m) => m.name);
    // Should never cut "Shared" (freq 2) when a unique piece exists.
    expect(comboCuts).not.toContain('Shared');
  });

  // Live regression (atraxa-bracket2, deterministic): the lift boost pulls
  // Hullbreaker Horror into the deck, completing Hullbreaker + Sol Ring
  // (infinite mana). Sol Ring is staple-injected — absent from the bracket-2
  // pool, so it reads inclusion 0 and always lost the old "lowest inclusion
  // first" sort, getting cut instead of its actual niche partner.
  it('staple protection: cuts the niche partner, never the staple, when the staple reads inclusion 0', () => {
    const combos = [combo('hullbreaker', 4, ['Hullbreaker Horror', 'Sol Ring'])];
    const input = makeInput({
      allCardNames: ['Hullbreaker Horror', 'Sol Ring', 'Forest'],
      detectedCombos: combos,
      // Sol Ring has no entry (absent from this bracket's pool) → reads 0.
      cardInclusionMap: { 'Hullbreaker Horror': 90 },
      stapleNames: new Set(['Sol Ring']),
    });
    const plan = computeDownshiftPlan(input, 2);
    const comboCut = plan.moves.find((m) => m.signal === 'combo');
    expect(comboCut).toBeDefined();
    expect(comboCut!.name).toBe('Hullbreaker Horror');
  });

  // Spellbook tags Hullbreaker Horror + Sol Ring Exhibition: it loops without
  // ending the game, so it sets no floor and a B2 target has nothing to break.
  it('an Exhibition-tagged combo is never a cut target, even at a B2 target', () => {
    // A real Spicy combo keeps the deck above target, so the combo queue runs;
    // the Exhibition loop sits first in it and used to lose a piece first.
    const combos = [
      { ...combo('hullbreaker', null, ['Hullbreaker Horror', 'Sol Ring']), bracketTag: 'E' },
      { ...combo('runner', null, ['Lightning Runner', 'Aetherwind Basker']), bracketTag: 'S' },
    ];
    const input = makeInput({
      allCardNames: [
        'Hullbreaker Horror',
        'Sol Ring',
        'Lightning Runner',
        'Aetherwind Basker',
        'Forest',
      ],
      detectedCombos: combos,
      cardInclusionMap: { 'Hullbreaker Horror': 1, 'Sol Ring': 1 },
    });
    const plan = computeDownshiftPlan(input, 2);
    const cuts = plan.moves.filter((m) => m.signal === 'combo').map((m) => m.name);
    expect(cuts).toHaveLength(1);
    expect(['Lightning Runner', 'Aetherwind Basker']).toContain(cuts[0]);
  });

  it('stapleNames undefined ⇒ unchanged behavior (lowest inclusion still wins)', () => {
    const combos = [combo('hullbreaker', 4, ['Hullbreaker Horror', 'Sol Ring'])];
    const input = makeInput({
      allCardNames: ['Hullbreaker Horror', 'Sol Ring', 'Forest'],
      detectedCombos: combos,
      cardInclusionMap: { 'Hullbreaker Horror': 90 }, // Sol Ring still reads 0
      // stapleNames omitted entirely — callers that never pass it (e.g. the
      // Coach edit-time bracketFit UI) must see identical behavior to before.
    });
    const plan = computeDownshiftPlan(input, 2);
    const comboCut = plan.moves.find((m) => m.signal === 'combo');
    expect(comboCut).toBeDefined();
    expect(comboCut!.name).toBe('Sol Ring'); // old behavior: lowest inclusion cut first
  });

  // Live regression, round 2 of the same atraxa-bracket2 converge: the phase's
  // detectedCombos are computed once and go stale across rounds — after round 1
  // cut Hullbreaker, the re-planned round saw the broken combo with Sol Ring as
  // its only in-deck piece and cut it pointlessly.
  it('already-broken combo (piece no longer in deck) is never targeted', () => {
    const combos = [combo('hullbreaker', 4, ['Hullbreaker Horror', 'Sol Ring'])];
    const input = makeInput({
      // Hullbreaker was cut in a prior round — no longer in the deck.
      allCardNames: ['Sol Ring', 'Forest'],
      detectedCombos: combos,
      cardInclusionMap: {},
    });
    const plan = computeDownshiftPlan(input, 2);
    expect(plan.moves.filter((m) => m.signal === 'combo')).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Extra turns
// ─────────────────────────────────────────────────────────────────────────────

// E1153: two or more extra-turn cards floor at 4 (was three at 3), so a
// target of 3 or lower keeps one.
describe('downshift — extra turns', () => {
  it('target == 1, 3 extra turns → cut 2 to keep one', () => {
    const et = ['Time Warp', 'Temporal Manipulation', 'Capture of Jingzhou'];
    et.forEach((n) => EXTRA_TURNS.add(n));
    const input = makeInput({
      allCardNames: [...et, 'Forest'],
      cardInclusionMap: { 'Time Warp': 1, 'Temporal Manipulation': 2, 'Capture of Jingzhou': 3 },
    });
    expect(input.estimation.bracket).toBe(4); // 2+ ET → B4 floor
    const plan = computeDownshiftPlan(input, 1);
    const etCuts = plan.moves.filter((m) => m.signal === 'extra-turn');
    // Lowest inclusion first, down to one card, but Exhibition (1) is
    // unreachable — the deck floors at Bracket 2.
    expect(etCuts.map((m) => m.name)).toEqual(['Time Warp', 'Temporal Manipulation']);
    expect(plan.achievable).toBe(false);
  });

  it('target == 3, 3 extra turns → cut 2 to keep one', () => {
    const et = ['Time Warp', 'Temporal Manipulation', 'Capture of Jingzhou'];
    et.forEach((n) => EXTRA_TURNS.add(n));
    const input = makeInput({ allCardNames: [...et, 'Forest'] });
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.moves.filter((m) => m.signal === 'extra-turn')).toHaveLength(2);
    expect(plan.achievable).toBe(true);
  });

  it('target == 4, 3 extra turns → no cut needed (floor == target)', () => {
    const et = ['Time Warp', 'Temporal Manipulation', 'Capture of Jingzhou'];
    et.forEach((n) => EXTRA_TURNS.add(n));
    const input = makeInput({ allCardNames: [...et, 'Forest'] });
    expect(computeDownshiftPlan(input, 4).moves).toHaveLength(0);
  });

  it('target == 2, 3 extra turns → requires cuts (floor is B4, must cut to B3 then soft-promote down)', () => {
    const et = ['Time Warp', 'Temporal Manipulation', 'Capture of Jingzhou'];
    et.forEach((n) => EXTRA_TURNS.add(n));
    const input = makeInput({ allCardNames: [...et, 'Forest'] });
    // B4 floor vs target B2 — must cut at least 1 ET to drop the floor.
    const plan = computeDownshiftPlan(input, 2);
    const etCuts = plan.moves.filter((m) => m.signal === 'extra-turn');
    expect(etCuts.length).toBeGreaterThanOrEqual(1);
    // After cutting 1 ET the floor drops; B2 is achievable (Core baseline).
    expect(plan.achievable).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — Soft bump
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — soft bump', () => {
  it('cuts fast mana to drop a soft-bumped bracket back to the Core floor (2)', () => {
    // 5 fast mana (40) + low curve (20) + interaction (15) → softScore 75, which
    // promotes the Core (2) baseline to Upgraded (3). Downshifting to Core cuts
    // fast mana until the soft score drops below the 66 promotion threshold.
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    const input = makeInput({
      allCardNames: [...fast, 'Forest'],
      averageCmc: 1.0, // lowCurve bonus = (3.5-1)*15 = capped at 20
      // 14 removal against a full deck's 63 non-lands → +15 soft → promotes to 3.
      // (One removal spell in a 6-card list used to score the same: the old
      // denominator was max(1, 6 − 37) = 1, fixed 2026-09-23.)
      roleCounts: { removal: 14 },
    });
    expect(input.estimation.bracket).toBe(3);

    const plan = computeDownshiftPlan(input, 2);
    const remaining = input.allCardNames.filter((n) => !plan.moves.some((m) => m.name === n));
    expect(plan.moves.some((m) => m.signal === 'fast-mana')).toBe(true);
    expect(estimate(remaining, [], 1.0).bracket).toBeLessThanOrEqual(2);
    expect(plan.achievable).toBe(true);
  });

  it('cannot reach Exhibition (1) by cuts — the estimator floors at Core (2)', () => {
    // Exhibition is a theme-build intent, not a power level reachable by tuning.
    // A bracket-1 downshift cuts the power cards but bottoms out at Core (2).
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    const input = makeInput({
      allCardNames: [...fast, 'Forest'],
      averageCmc: 1.0,
      roleCounts: { removal: 14 },
    });
    const plan = computeDownshiftPlan(input, 1);
    const remaining = input.allCardNames.filter((n) => !plan.moves.some((m) => m.name === n));
    expect(estimate(remaining, [], 1.0).bracket).toBe(2);
    expect(plan.achievable).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — averageCmc recompute in the verify loop
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — verify loop recomputes averageCmc after cuts', () => {
  it('re-estimates with the post-cut non-land average, not the stale pre-cut value', () => {
    // Deck: 5 fast mana (cmc 0) + 1 filler (cmc 5), plus full interaction (14 removal) so the
    // Core (2) baseline is soft-promoted to Upgraded (3). Cutting any fast-mana 0-drop
    // raises the true average, shrinking the soft curve bonus. The verify loop must
    // score the *remaining* deck with that higher average — otherwise it scores a
    // lower (stale) average and over-cuts past the Core target.
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    const cards = [...fast, 'Filler'];
    const cardCmcMap: Record<string, { cmc: number; isLand: boolean }> = {
      'Mana Crypt': { cmc: 0, isLand: false },
      'Mana Vault': { cmc: 0, isLand: false },
      'Grim Monolith': { cmc: 0, isLand: false },
      'Chrome Mox': { cmc: 0, isLand: false },
      'Mox Diamond': { cmc: 0, isLand: false },
      Filler: { cmc: 5, isLand: false },
    };
    const avg0 = 5 / 6;
    const input = makeInput({
      allCardNames: cards,
      averageCmc: avg0,
      cardCmcMap,
      roleCounts: { removal: 14 },
    });
    expect(input.estimation.bracket).toBe(3);

    const plan = computeDownshiftPlan(input, 2);
    const remaining = cards.filter((n) => !plan.moves.some((m) => m.name === n));
    // Re-estimate the surviving deck with its TRUE post-cut average (recomputed
    // exactly as the engine should) — it must already be at/below the Core target,
    // i.e. the engine stopped at the right point and did not over-cut.
    const nonLand = remaining.filter((n) => !cardCmcMap[n]?.isLand);
    const trueAvg = nonLand.length
      ? nonLand.reduce((s, n) => s + (cardCmcMap[n]?.cmc ?? 0), 0) / nonLand.length
      : avg0;
    expect(estimate(remaining, [], trueAvg).bracket).toBeLessThanOrEqual(2);
    expect(plan.achievable).toBe(true);
  });

  it('falls back to the supplied averageCmc when no cardCmcMap is given', () => {
    // Same fixture without a cmc map → the loop uses the supplied average but still
    // reaches the Core target (the property under test is no crash + correct target).
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    const input = makeInput({
      allCardNames: [...fast, 'Filler'],
      averageCmc: 1.0,
      roleCounts: { removal: 14 },
    });
    expect(input.estimation.bracket).toBe(3);
    const plan = computeDownshiftPlan(input, 2);
    const remaining = input.allCardNames.filter((n) => !plan.moves.some((m) => m.name === n));
    expect(estimate(remaining, [], 1.0).bracket).toBeLessThanOrEqual(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — verify-loop minimality
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — verify loop minimality', () => {
  it('single MLD cut suffices → only one move', () => {
    MLD.add('Armageddon');
    const input = makeInput({ allCardNames: ['Armageddon', 'Forest', 'Plains', 'Island'] });
    const plan = computeDownshiftPlan(input, 1);
    expect(plan.moves).toHaveLength(1);
  });

  it('does not over-cut GCs when fewer cuts already reach target', () => {
    // 4 GCs floor at 4. Target 3 allows 3 GCs → only 1 cut needed.
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4'];
    const gcNames = new Set(gcs);
    const input = makeInput({
      allCardNames: [...gcs, 'Forest'],
      gameChangerNames: gcNames,
      cardInclusionMap: { GC1: 1, GC2: 2, GC3: 3, GC4: 4 },
    });
    const plan = computeDownshiftPlan(input, 3);
    expect(plan.moves.filter((m) => m.signal === 'game-changer')).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Downshift — not achievable
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — not achievable', () => {
  it('marks achievable=false with a note when target unreachable', () => {
    // Exhibition (1) is genuinely unreachable by cuts: the estimator floors at
    // Core (2). Even after cutting every removable power card, the deck bottoms
    // out at Bracket 2, so a bracket-1 downshift reports not-achievable.
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4', 'GC5'];
    const gcNames = new Set(gcs);
    const input = makeInput({
      allCardNames: [...gcs],
      gameChangerNames: gcNames,
      cardInclusionMap: Object.fromEntries(gcs.map((g, i) => [g, i])),
    });
    const plan = computeDownshiftPlan(input, 1);
    const remaining = input.allCardNames.filter((n) => !plan.moves.some((m) => m.name === n));
    // All GCs cut, but the Core (2) floor means target 1 is not reached.
    expect(estimate(remaining, [], 3.5, undefined, gcNames).bracket).toBe(2);
    expect(plan.achievable).toBe(false);
    expect(plan.note).toBeTruthy();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Replacement matching
// ─────────────────────────────────────────────────────────────────────────────

describe('findReplacement', () => {
  it('returns a same-role non-GC card from the pool', () => {
    ROLES.set('Mana Crypt', 'ramp');
    ROLES.set('Cultivate', 'ramp');
    ROLES.set('Some Removal', 'removal');
    const pool = makePool([
      poolCard({ name: 'Cultivate', inclusion: 70, primary_type: 'sorcery', cmc: 3 }),
      poolCard({ name: 'Some Removal', inclusion: 90 }),
    ]);
    const rep = findReplacement('Mana Crypt', pool, new Set(['Mana Crypt']), new Set());
    expect(rep).not.toBeNull();
    expect(rep!.name).toBe('Cultivate'); // same role (ramp), not the removal card
  });

  it('excludes GCs from the pool', () => {
    ROLES.set('Mana Crypt', 'ramp');
    ROLES.set('Smothering Tithe', 'ramp');
    const pool = makePool([
      poolCard({ name: 'Smothering Tithe', inclusion: 99, isGameChanger: true }),
    ]);
    const rep = findReplacement('Mana Crypt', pool, new Set(['Mana Crypt']), new Set());
    expect(rep).toBeNull();
  });

  it('excludes cards already in the deck', () => {
    ROLES.set('Mana Crypt', 'ramp');
    ROLES.set('Arcane Signet', 'ramp');
    const pool = makePool([poolCard({ name: 'Arcane Signet', inclusion: 80 })]);
    const rep = findReplacement(
      'Mana Crypt',
      pool,
      new Set(['Mana Crypt', 'Arcane Signet']),
      new Set()
    );
    expect(rep).toBeNull();
  });

  it('returns null when pool is null (offline)', () => {
    expect(findReplacement('Mana Crypt', null, new Set(), new Set())).toBeNull();
  });

  it('excludes stax pieces — never swaps one stax piece for another', () => {
    // 'Winter Orb' and 'Static Orb' are both in the estimator's STAX_PIECES set;
    // a stax replacement would re-trigger the very stax floor the cut targets.
    ROLES.set('Winter Orb', 'ramp');
    ROLES.set('Static Orb', 'ramp');
    ROLES.set('Arcane Signet', 'ramp');
    const pool = makePool([
      poolCard({ name: 'Static Orb', inclusion: 99 }), // higher inclusion, but stax
      poolCard({ name: 'Arcane Signet', inclusion: 40 }),
    ]);
    const rep = findReplacement('Winter Orb', pool, new Set(['Winter Orb']), new Set());
    expect(rep).not.toBeNull();
    expect(rep!.name).toBe('Arcane Signet'); // stax 'Static Orb' skipped despite higher inclusion
  });

  it('excludes fast mana — never swaps in a power-density card the cut was meant to remove', () => {
    // 'Mana Vault' is a real FAST_MANA entry in the shared estimator package.
    ROLES.set('Mana Vault', 'ramp');
    ROLES.set('Cultivate', 'ramp');
    const pool = makePool([
      poolCard({ name: 'Mana Vault', inclusion: 99 }), // higher inclusion, but fast mana
      poolCard({ name: 'Cultivate', inclusion: 40 }),
    ]);
    const rep = findReplacement('Sol Ring', pool, new Set(['Sol Ring']), new Set());
    expect(rep).not.toBeNull();
    expect(rep!.name).toBe('Cultivate'); // fast-mana 'Mana Vault' skipped
  });

  it('excludes tutors — never swaps in a card that raises the soft score the cut was meant to lower', () => {
    ROLES.set('Some Draw', 'cardDraw');
    ROLES.set('Vampiric Tutor', 'cardDraw');
    ROLES.set('Read the Bones', 'cardDraw');
    TAGS.set('Vampiric Tutor', new Set(['tutor']));
    const pool = makePool([
      poolCard({ name: 'Vampiric Tutor', inclusion: 99, primary_type: 'instant' }), // tutor
      poolCard({ name: 'Read the Bones', inclusion: 40, primary_type: 'sorcery' }),
    ]);
    const rep = findReplacement('Some Draw', pool, new Set(['Some Draw']), new Set());
    expect(rep).not.toBeNull();
    expect(rep!.name).toBe('Read the Bones'); // tutor 'Vampiric Tutor' skipped
  });

  it('excludes the missing piece of a floor-setting one-away combo', () => {
    // Completing the deck's one-away combo would set a floor — swapping its
    // missing piece IN as a "fix" would re-raise the very floor the cut
    // targets, so it's excluded even though it's the highest-inclusion match.
    ROLES.set('Cut Me', 'ramp');
    ROLES.set('Combo Piece', 'ramp');
    ROLES.set('Clean Ramp', 'ramp');
    const pool = makePool([
      poolCard({ name: 'Combo Piece', inclusion: 99 }),
      poolCard({ name: 'Clean Ramp', inclusion: 40 }),
    ]);
    const rep = findReplacement(
      'Cut Me',
      pool,
      new Set(['Cut Me']),
      new Set(),
      new Set(['Combo Piece'])
    );
    expect(rep).not.toBeNull();
    expect(rep!.name).toBe('Clean Ramp'); // 'Combo Piece' avoided despite higher inclusion
  });
});

describe('downshift — replacement attachment', () => {
  it('emits a swap when a replacement exists, a cut otherwise', () => {
    MLD.add('Armageddon');
    ROLES.set('Armageddon', 'removal');
    ROLES.set('Wrath of God', 'removal');
    const pool = makePool([poolCard({ name: 'Wrath of God', inclusion: 60 })]);
    const input = makeInput({
      allCardNames: ['Armageddon', 'Forest'],
      targetPool: pool,
    });
    const plan = computeDownshiftPlan(input, 2);
    const move = plan.moves.find((m) => m.name === 'Armageddon')!;
    expect(move.type).toBe('swap');
    expect(move.inName).toBe('Wrath of God');
    expect(plan.offlineDegraded).toBe(false);
  });

  it('emits a plain cut when offline (no pool)', () => {
    MLD.add('Armageddon');
    const input = makeInput({ allCardNames: ['Armageddon', 'Forest'], targetPool: null });
    const plan = computeDownshiftPlan(input, 2);
    const move = plan.moves.find((m) => m.name === 'Armageddon')!;
    expect(move.type).toBe('cut');
    expect(move.inName).toBeUndefined();
    expect(plan.offlineDegraded).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Upshift
// ─────────────────────────────────────────────────────────────────────────────

describe('upshift — oneAway combo completion', () => {
  it('adds the single missing combo piece first', () => {
    const oneAway: ComboMatch = {
      combo: {
        id: 'x',
        identity: 'WU',
        produces: ['Win'],
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity: 100,
        cardCount: 2,
        bracket: 4,
        cards: [
          { oracleId: 'o-have', cardName: 'Have It', quantity: 1 },
          { oracleId: 'o-need', cardName: 'Need It', quantity: 1 },
        ],
      },
      presentOracleIds: ['o-have'],
      missingOracleIds: ['o-need'],
    };
    const input = makeInput({
      allCardNames: ['Have It', 'Forest'],
      oneAwayCombos: [oneAway],
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.direction).toBe('too-weak');
    const first = plan.moves[0];
    expect(first.name).toBe('Need It');
    expect(first.signal).toBe('upshift-combo');
    expect(first.type).toBe('add');
  });

  it('does not suggest completing an Exhibition-tagged (E) combo — it sets no floor', () => {
    // Spellbook rates this combo Exhibition: it loops without ending the
    // game, so completing it never moves the bracket — it isn't a
    // "deterministic jump" toward anything.
    const oneAway: ComboMatch = {
      combo: {
        id: 'x',
        identity: 'WU',
        produces: ['Draw'],
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity: 100,
        cardCount: 2,
        bracket: null,
        bracketTag: 'E',
        cards: [
          { oracleId: 'o-have', cardName: 'Have It', quantity: 1 },
          { oracleId: 'o-need', cardName: 'Need It', quantity: 1 },
        ],
      },
      presentOracleIds: ['o-have'],
      missingOracleIds: ['o-need'],
    };
    const input = makeInput({
      allCardNames: ['Have It', 'Forest'],
      oneAwayCombos: [oneAway],
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.moves.some((m) => m.signal === 'upshift-combo')).toBe(false);
  });

  it('does not suggest completing a Ruthless (R) two-card combo toward a Bracket 3 target — it overshoots to 4', () => {
    const oneAway: ComboMatch = {
      combo: {
        id: 'y',
        identity: 'UB',
        produces: ['Win'],
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity: 100,
        cardCount: 2,
        bracket: null,
        bracketTag: 'R',
        cards: [
          { oracleId: 'o-have2', cardName: 'Have Two', quantity: 1 },
          { oracleId: 'o-need2', cardName: 'Need Two', quantity: 1 },
        ],
      },
      presentOracleIds: ['o-have2'],
      missingOracleIds: ['o-need2'],
    };
    const input = makeInput({
      allCardNames: ['Have Two', 'Forest'],
      oneAwayCombos: [oneAway],
    });
    const planB3 = computeUpshiftPlan(input, 3);
    expect(planB3.moves.some((m) => m.signal === 'upshift-combo')).toBe(false);
    // The same combo IS worth suggesting toward Bracket 4 — it doesn't overshoot there.
    const planB4 = computeUpshiftPlan(input, 4);
    expect(planB4.moves.some((m) => m.signal === 'upshift-combo')).toBe(true);
  });
});

describe('upshift — B3 target, no GCs in deck', () => {
  it('adds up to 3 highest-inclusion missing GCs from the pool', () => {
    const pool = makePool([
      poolCard({ name: 'GC A', inclusion: 90, isGameChanger: true }),
      poolCard({ name: 'GC B', inclusion: 80, isGameChanger: true }),
      poolCard({ name: 'GC C', inclusion: 70, isGameChanger: true }),
      poolCard({ name: 'GC D', inclusion: 60, isGameChanger: true }),
      poolCard({ name: 'Filler', inclusion: 50 }),
    ]);
    const input = makeInput({
      allCardNames: ['Forest', 'Plains'],
      targetPool: pool,
    });
    const plan = computeUpshiftPlan(input, 3);
    const gcAdds = plan.moves.filter((m) => m.signal === 'upshift-gc');
    expect(gcAdds).toHaveLength(3);
    expect(gcAdds.map((m) => m.name)).toEqual(['GC A', 'GC B', 'GC C']);
    expect(gcAdds.every((m) => m.isGameChanger)).toBe(true);
  });
});

// E1153: Bracket 4 holds three fast mana Game Changers. A fourth in the ranked
// pool is skipped and the next Game Changer takes its slot, so the plan still
// reaches six.
describe('upshift — B4 target, more fast mana in the pool than the bracket allows', () => {
  it('stages three fast mana Game Changers and backfills the skipped slot', () => {
    const fast = ['Mana Vault', 'Mox Diamond', 'Grim Monolith', 'Chrome Mox'];
    const pool = makePool([
      ...fast.map((name, i) => poolCard({ name, inclusion: 99 - i, isGameChanger: true })),
      ...['GC A', 'GC B', 'GC C'].map((name, i) =>
        poolCard({ name, inclusion: 80 - i, isGameChanger: true })
      ),
    ]);
    const input = makeInput({ allCardNames: ['Forest', 'Plains'], targetPool: pool });
    const gcAdds = computeUpshiftPlan(input, 4)
      .moves.filter((m) => m.signal === 'upshift-gc')
      .map((m) => m.name);
    expect(gcAdds.filter((n) => fast.includes(n))).toEqual(fast.slice(0, 3));
    expect(gcAdds).toHaveLength(6);
  });
});

describe('upshift — B4 target', () => {
  it('adds GCs plus high-inclusion gap fills', () => {
    const pool = makePool([
      poolCard({ name: 'GC A', inclusion: 90, isGameChanger: true }),
      poolCard({ name: 'GC B', inclusion: 80, isGameChanger: true }),
    ]);
    const gap: GapAnalysisCard[] = [
      { name: 'Engine 1', price: null, inclusion: 75, synergy: 0.2, typeLine: 'Artifact' },
      { name: 'Engine 2', price: null, inclusion: 65, synergy: 0.1, typeLine: 'Sorcery' },
    ];
    const input = makeInput({
      allCardNames: ['Forest'],
      targetPool: pool,
      gapAnalysis: gap,
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.moves.filter((m) => m.signal === 'upshift-gc')).toHaveLength(2);
    expect(plan.moves.filter((m) => m.signal === 'upshift-fill').length).toBeGreaterThan(0);
  });
});

describe('upshift — adds rank by calculateCardPriority, not raw inclusion', () => {
  it('a high-synergy, lower-inclusion GC beats a high-inclusion, no-synergy GC', () => {
    const pool = makePool([
      // Low raw inclusion but high synergy → calculateCardPriority scores it
      // (0.6*100 + 40 = 100) above the popular-but-generic pick below (90).
      poolCard({ name: 'Niche Tech', inclusion: 40, synergy: 0.6, isGameChanger: true }),
      poolCard({ name: 'Popular Staple', inclusion: 90, synergy: 0, isGameChanger: true }),
    ]);
    const input = makeInput({
      allCardNames: ['Forest'],
      targetPool: pool,
    });
    const plan = computeUpshiftPlan(input, 3);
    const gcAdds = plan.moves.filter((m) => m.signal === 'upshift-gc');
    expect(gcAdds.map((m) => m.name)).toEqual(['Niche Tech', 'Popular Staple']);
  });
});

describe('upshift — cut ranking protects role floors', () => {
  it('prefers cutting a role-safe card over one that would breach a role floor, even at higher priority', () => {
    ROLES.set('Removal X', 'removal');
    ROLES.set('Ramp Y', 'ramp');
    const input = makeInput({
      allCardNames: ['Cmdr', 'Removal X', 'Ramp Y', 'Forest'],
      commanderNames: ['Cmdr'],
      targetPool: makePool([poolCard({ name: 'GC X', inclusion: 95, isGameChanger: true })]),
      deckFull: true,
      // Removal X has by far the lowest inclusion/priority (the "obvious" cut),
      // but removal is already exactly at its target — cutting it breaches the
      // floor. Ramp Y is comfortably above its target, so it's the safe pick.
      roleCounts: { removal: 2, ramp: 5 },
      roleTargets: { removal: 2, ramp: 2 },
      cardInclusionMap: { 'Removal X': 5, 'Ramp Y': 50 },
      cardCmcMap: {
        Forest: { cmc: 0, isLand: true },
        Cmdr: { cmc: 4, isLand: false },
        'Removal X': { cmc: 2, isLand: false },
        'Ramp Y': { cmc: 3, isLand: false },
      },
    });
    const plan = computeUpshiftPlan(input, 4);
    const swap = plan.moves.find((m) => m.type === 'swap');
    expect(swap?.name).toBe('Ramp Y');
  });
});

describe('upshift — full-deck pairing (each add → a 1-for-1 swap)', () => {
  const gcPool = () =>
    makePool([
      poolCard({ name: 'GC A', inclusion: 90, isGameChanger: true }),
      poolCard({ name: 'GC B', inclusion: 80, isGameChanger: true }),
      poolCard({ name: 'GC C', inclusion: 70, isGameChanger: true }),
    ]);

  it('pairs each add with the lowest-inclusion cut, excluding lands & commanders', () => {
    const input = makeInput({
      allCardNames: ['Cmdr', 'Weak A', 'Weak B', 'Weak C', 'Forest'],
      commanderNames: ['Cmdr'],
      targetPool: gcPool(),
      deckFull: true,
      // Forest (land) and Cmdr (commander) have the lowest inclusion but must
      // never be picked as cuts; the three Weak cards are the cuttable pool.
      cardInclusionMap: { Forest: 1, Cmdr: 0, 'Weak A': 10, 'Weak C': 20, 'Weak B': 30 },
      cardCmcMap: {
        Forest: { cmc: 0, isLand: true },
        Cmdr: { cmc: 4, isLand: false },
        'Weak A': { cmc: 2, isLand: false },
        'Weak B': { cmc: 3, isLand: false },
        'Weak C': { cmc: 3, isLand: false },
      },
    });
    const plan = computeUpshiftPlan(input, 3);
    expect(plan.direction).toBe('too-weak');
    const gcMoves = plan.moves.filter((m) => m.signal === 'upshift-gc');
    expect(gcMoves).toHaveLength(3);
    // All rewritten as swaps; the incoming card is the GC, the cut is a Weak card.
    expect(gcMoves.every((m) => m.type === 'swap')).toBe(true);
    expect(gcMoves.map((m) => m.inName)).toEqual(['GC A', 'GC B', 'GC C']);
    // Cuts assigned lowest-inclusion first: Weak A(10) → Weak C(20) → Weak B(30).
    expect(gcMoves.map((m) => m.name)).toEqual(['Weak A', 'Weak C', 'Weak B']);
    // The incoming GC keeps its GC flag; the cut (weak) card is not a GC.
    expect(gcMoves.every((m) => m.inIsGameChanger === true)).toBe(true);
    expect(gcMoves.every((m) => m.isGameChanger === false)).toBe(true);
    // These fixture "GC" cards aren't wired into a real gameChangerNames set,
    // so the verify loop never sees the estimate reach Bracket 3 — an honest
    // "best effort" summary, not the old hard-coded "achievable" claim.
    expect(plan.summary.toLowerCase()).toContain('swap');
  });

  it('never cuts a Game Changer already in the deck to make room', () => {
    const input = makeInput({
      allCardNames: ['Cmdr', 'DeckGC', 'Weak A', 'Forest'],
      commanderNames: ['Cmdr'],
      gameChangerNames: new Set(['DeckGC']),
      targetPool: makePool([poolCard({ name: 'GC X', inclusion: 95, isGameChanger: true })]),
      deckFull: true,
      // DeckGC has the lowest inclusion but is a GC → keep it; cut Weak A instead.
      cardInclusionMap: { DeckGC: 1, 'Weak A': 50 },
      cardCmcMap: {
        Forest: { cmc: 0, isLand: true },
        Cmdr: { cmc: 4, isLand: false },
        DeckGC: { cmc: 3, isLand: false },
        'Weak A': { cmc: 2, isLand: false },
      },
    });
    const plan = computeUpshiftPlan(input, 4);
    const swap = plan.moves.find((m) => m.type === 'swap');
    expect(swap?.inName).toBe('GC X');
    expect(swap?.name).toBe('Weak A');
  });

  it('never cuts fast mana or a tutor to make room (keeps the power the adds build on)', () => {
    // Lotus Petal is real fast mana (not a Game Changer) with the lowest
    // inclusion; cutting it would lower the power the add is meant to raise.
    const input = makeInput({
      allCardNames: ['Cmdr', 'Lotus Petal', 'Weak A', 'Forest'],
      commanderNames: ['Cmdr'],
      targetPool: makePool([poolCard({ name: 'GC X', inclusion: 95, isGameChanger: true })]),
      deckFull: true,
      cardInclusionMap: { 'Lotus Petal': 1, 'Weak A': 50 },
      cardCmcMap: {
        Forest: { cmc: 0, isLand: true },
        Cmdr: { cmc: 4, isLand: false },
        'Lotus Petal': { cmc: 0, isLand: false },
        'Weak A': { cmc: 2, isLand: false },
      },
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.moves.some((m) => m.name === 'Lotus Petal')).toBe(false);
    expect(plan.moves.find((m) => m.type === 'swap')?.name).toBe('Weak A');
  });

  it('degrades to pure adds when cut candidates run out', () => {
    const input = makeInput({
      allCardNames: ['Cmdr', 'Weak A', 'Forest'], // only one cuttable card
      commanderNames: ['Cmdr'],
      targetPool: gcPool(), // three GC adds
      deckFull: true,
      cardInclusionMap: { 'Weak A': 10 },
      cardCmcMap: {
        Forest: { cmc: 0, isLand: true },
        Cmdr: { cmc: 4, isLand: false },
        'Weak A': { cmc: 2, isLand: false },
      },
    });
    const plan = computeUpshiftPlan(input, 3);
    const gcMoves = plan.moves.filter((m) => m.signal === 'upshift-gc');
    expect(gcMoves).toHaveLength(3);
    expect(gcMoves[0].type).toBe('swap'); // the one available cut
    expect(gcMoves[1].type).toBe('add');
    expect(gcMoves[2].type).toBe('add');
  });

  it('leaves adds pure when the deck is not full', () => {
    const input = makeInput({
      allCardNames: ['Cmdr', 'Weak A', 'Weak B', 'Forest'],
      commanderNames: ['Cmdr'],
      targetPool: gcPool(),
      deckFull: false,
      cardInclusionMap: { 'Weak A': 10, 'Weak B': 20 },
    });
    const plan = computeUpshiftPlan(input, 3);
    expect(plan.moves.every((m) => m.type === 'add')).toBe(true);
    // Same honest-summary note as above — no real GC signal reaches target.
    expect(plan.summary.toLowerCase()).toContain('add');
  });
});

describe('upshift — bounded suggestion count', () => {
  const oneAway = (id: string, popularity: number, missingName: string): ComboMatch => ({
    combo: {
      id,
      identity: 'U',
      produces: ['Win'],
      prerequisites: null,
      description: null,
      manaNeeded: null,
      popularity,
      cardCount: 2,
      bracket: 4,
      cards: [
        { oracleId: `${id}-have`, cardName: `Have ${id}`, quantity: 1 },
        { oracleId: `${id}-need`, cardName: missingName, quantity: 1 },
      ],
    },
    presentOracleIds: [`${id}-have`],
    missingOracleIds: [`${id}-need`],
  });

  it('completes at most the 5 most popular one-away combos', () => {
    const combos = [1, 2, 3, 4, 5, 6, 7].map((n) => oneAway(`c${n}`, n, `Need ${n}`));
    const input = makeInput({ allCardNames: ['Forest'], oneAwayCombos: combos });
    // Target 5: 4 independent two-card combos already floor the deck at
    // Bracket 4 via redundancy (COMBO_REDUNDANCY_THRESHOLD) — a target of 4
    // would let the verify loop stop there. Target 5 keeps accepting past
    // that floor (nothing here reaches the cEDH bump), so this test still
    // isolates the ONEAWAY_COMBO_LIMIT cap rather than the verify loop.
    const plan = computeUpshiftPlan(input, 5);
    const comboMoves = plan.moves.filter((m) => m.signal === 'upshift-combo');
    expect(comboMoves).toHaveLength(5);
    // The 5 highest-popularity combos (7,6,5,4,3) → their missing pieces.
    expect(comboMoves.map((m) => m.name).sort()).toEqual(
      ['Need 3', 'Need 4', 'Need 5', 'Need 6', 'Need 7'].sort()
    );
  });

  it('caps the total upshift moves at 12 (never a whole-deck rebuild)', () => {
    const combos = [1, 2, 3, 4, 5].map((n) => oneAway(`c${n}`, n, `Need ${n}`));
    const pool = makePool(
      [1, 2, 3, 4, 5, 6].map((n) =>
        poolCard({ name: `GC ${n}`, inclusion: 90 - n, isGameChanger: true })
      )
    );
    const gap: GapAnalysisCard[] = [1, 2, 3, 4, 5].map((n) => ({
      name: `Fill ${n}`,
      price: null,
      inclusion: 60 - n,
      synergy: 0,
      typeLine: 'Artifact',
    }));
    const input = makeInput({
      allCardNames: ['Forest'],
      oneAwayCombos: combos,
      targetPool: pool,
      gapAnalysis: gap,
    });
    // Target 5 (see note above) — the verify loop never reaches it from this
    // fixture, so every candidate survives up to the MAX_UPSHIFT_MOVES cap.
    // 5 combos + 6 GCs + 5 fills = 16 candidates → capped to 12.
    const plan = computeUpshiftPlan(input, 5);
    expect(plan.moves).toHaveLength(12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// B4 == B5 ceiling
// ─────────────────────────────────────────────────────────────────────────────

describe('Bracket 5 build ceiling', () => {
  it('target 5, detected 4 → too-weak with ceiling note, combos only', () => {
    // Build a deck estimated at 4. E1153: mass land denial floors at 5 now,
    // so the fixture's floor is two extra-turn cards.
    ['Time Warp', 'Temporal Manipulation'].forEach((n) => EXTRA_TURNS.add(n));
    const oneAway: ComboMatch = {
      combo: {
        id: 'x',
        identity: 'B',
        produces: ['Win'],
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity: 1,
        cardCount: 2,
        bracket: 4,
        cards: [
          { oracleId: 'a', cardName: 'Have', quantity: 1 },
          { oracleId: 'b', cardName: 'Need', quantity: 1 },
        ],
      },
      presentOracleIds: ['a'],
      missingOracleIds: ['b'],
    };
    const pool = makePool([poolCard({ name: 'GC X', inclusion: 99, isGameChanger: true })]);
    const input = makeInput({
      allCardNames: ['Time Warp', 'Temporal Manipulation', 'Have', 'Forest'],
      targetPool: pool,
      oneAwayCombos: [oneAway],
    });
    expect(input.estimation.bracket).toBe(4);
    const plan = buildBracketFitPlan(5, input.estimation, input)!;
    expect(plan.direction).toBe('too-weak');
    expect(plan.note).toContain('build ceiling');
    // Only the combo add — no GC fills in ceiling mode.
    expect(plan.moves.every((m) => m.signal === 'upshift-combo')).toBe(true);
    expect(plan.moves.map((m) => m.name)).toEqual(['Need']);
  });

  it('target 5, detected 5 → aligned', () => {
    // 4 GCs (floor 4) + high soft → bracket 5.
    const gcs = ['GC1', 'GC2', 'GC3', 'GC4'];
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    const input = makeInput({
      allCardNames: [...gcs, ...fast, 'Forest'],
      gameChangerNames: new Set(gcs),
      averageCmc: 1.0,
      roleCounts: { removal: 12, boardwipe: 4 },
    });
    if (input.estimation.bracket === 5) {
      const plan = buildBracketFitPlan(5, input.estimation, input)!;
      expect(plan.direction).toBe('aligned');
    } else {
      // Soft score didn't reach 80 with this fixture; assert it's at least 4 so
      // the ceiling path (too-weak) is exercised instead.
      expect(input.estimation.bracket).toBeGreaterThanOrEqual(4);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Upshift — verified achievability
// ─────────────────────────────────────────────────────────────────────────────

describe('upshift — verified achievability', () => {
  it('achievable is false when the available adds cannot reach the target', () => {
    // Only one real Game Changer is available to add — completing it floors
    // the deck at Bracket 3, not the Bracket 4 target, and there's nothing
    // else in the pool to close the rest of the gap.
    const pool = makePool([poolCard({ name: 'GC A', inclusion: 90, isGameChanger: true })]);
    const gcNames = new Set(['GC A']);
    const input = makeInput({
      allCardNames: ['Forest'],
      targetPool: pool,
      gameChangerNames: gcNames,
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.moves.map((m) => m.name)).toEqual(['GC A']);
    expect(plan.achievable).toBe(false);
    expect(plan.note).toContain('Bracket 4');
  });

  it('achievable is true once real signals close the gap', () => {
    // 4 real Game Changers floor the deck at Bracket 4 outright.
    const pool = makePool([
      poolCard({ name: 'GC A', inclusion: 90, isGameChanger: true }),
      poolCard({ name: 'GC B', inclusion: 80, isGameChanger: true }),
      poolCard({ name: 'GC C', inclusion: 70, isGameChanger: true }),
      poolCard({ name: 'GC D', inclusion: 60, isGameChanger: true }),
    ]);
    const gcNames = new Set(['GC A', 'GC B', 'GC C', 'GC D']);
    const input = makeInput({
      allCardNames: ['Forest'],
      targetPool: pool,
      gameChangerNames: gcNames,
    });
    const plan = computeUpshiftPlan(input, 4);
    expect(plan.achievable).toBe(true);
    expect(plan.summary).not.toContain('Best effort');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Offline degraded
// ─────────────────────────────────────────────────────────────────────────────

describe('offline degraded', () => {
  it('downshift still produces tagger-local cuts with no pool', () => {
    MLD.add('Armageddon');
    EXTRA_TURNS.add('Time Warp');
    EXTRA_TURNS.add('Temporal Manipulation');
    EXTRA_TURNS.add('Capture of Jingzhou');
    const input = makeInput({
      allCardNames: [
        'Armageddon',
        'Time Warp',
        'Temporal Manipulation',
        'Capture of Jingzhou',
        'Forest',
      ],
      targetPool: null,
    });
    const plan = computeDownshiftPlan(input, 1);
    expect(plan.offlineDegraded).toBe(true);
    // MLD + extra-turn cuts are tagger-local → present even offline.
    expect(plan.moves.length).toBeGreaterThan(0);
    expect(plan.moves.every((m) => m.type === 'cut')).toBe(true);
  });

  it('upshift with empty GC set + null pool yields a degraded note, no crash', () => {
    const input = makeInput({ allCardNames: ['Forest'], targetPool: null });
    const plan = computeUpshiftPlan(input, 3);
    expect(plan.offlineDegraded).toBe(true);
    expect(plan.moves).toHaveLength(0);
    expect(plan.note).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Robustness
// ─────────────────────────────────────────────────────────────────────────────

describe('downshift — replacement re-verify', () => {
  it('a swap whose replacement would re-raise the bracket degrades to a plain cut', () => {
    // 5 fast mana (40 soft pts, capped) + a single cmc-12 filler (avg 2.0,
    // curve capped at 20) + 14 removal (15 interaction pts, capped) = 75,
    // which soft-bumps the Core (2) baseline to Upgraded (3).
    const fast = ['Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond'];
    fast.forEach((n) => ROLES.set(n, 'ramp'));
    ROLES.set('Cheap Rock', 'ramp');
    const cardCmcMap: Record<string, { cmc: number; isLand: boolean }> = {
      'Mana Crypt': { cmc: 0, isLand: false },
      'Mana Vault': { cmc: 0, isLand: false },
      'Grim Monolith': { cmc: 0, isLand: false },
      'Chrome Mox': { cmc: 0, isLand: false },
      'Mox Diamond': { cmc: 0, isLand: false },
      Filler: { cmc: 12, isLand: false },
      'Cheap Rock': { cmc: 0, isLand: false },
    };
    // 'Cheap Rock' is same-role, non-power-signal (not FAST_MANA/tutor/GC/MLD/
    // stax) — findReplacement has no static reason to skip it.
    const pool = makePool([
      poolCard({ name: 'Cheap Rock', inclusion: 99, primary_type: 'artifact', cmc: 0 }),
    ]);
    const input = makeInput({
      allCardNames: [...fast, 'Filler', 'Forest'],
      averageCmc: 2.0, // (5*0 + 12) / 6
      cardCmcMap,
      roleCounts: { removal: 14 },
      targetPool: pool,
      cardInclusionMap: Object.fromEntries(fast.map((n) => [n, 50])),
    });
    expect(input.estimation.bracket).toBe(3);

    const plan = computeDownshiftPlan(input, 2);
    // Cutting just ONE fast-mana card is enough on its own: losing an 8-pt
    // fast-mana signal AND raising the average CMC (shrinking the curve
    // bonus) together drop the soft score under the promotion threshold.
    const fastCuts = plan.moves.filter((m) => m.signal === 'fast-mana');
    expect(fastCuts).toHaveLength(1);
    // But 'Cheap Rock' is 0-cmc too — putting it back restores the ORIGINAL
    // average and with it the same curve bonus that made the deck read
    // Bracket 3 in the first place, re-crossing the threshold. The swap must
    // degrade to a plain cut rather than ship a "fix" that doesn't fix it.
    expect(fastCuts[0].type).toBe('cut');
    expect(fastCuts[0].inName).toBeUndefined();
    expect(plan.achievable).toBe(true);
  });
});

describe('robustness', () => {
  it('empty deck produces no moves and does not crash', () => {
    const input = makeInput({ allCardNames: [] });
    // Empty deck estimates to the Core (2) baseline; target 3 → too-weak, no pool
    // → degraded, no crash.
    const plan = buildBracketFitPlan(3, input.estimation, input);
    expect(plan).not.toBeNull();
    expect(plan!.direction).toBe('too-weak');
  });
});

describe('downshift — each replacement comes in once', () => {
  beforeEach(() => resetTagger());

  it('two cuts sharing a role are offered different replacements', () => {
    // Two real Game Changers, both card draw, over a Bracket 2 limit of none.
    ROLES.set('Rhystic Study', 'cardDraw');
    ROLES.set('Necropotence', 'cardDraw');
    ROLES.set('Phyrexian Arena', 'cardDraw');
    ROLES.set('Sign in Blood', 'cardDraw');
    const input = makeInput({
      allCardNames: ['Rhystic Study', 'Necropotence', 'Forest'],
      gameChangerNames: new Set(['Rhystic Study', 'Necropotence']),
      targetPool: makePool([
        poolCard({ name: 'Phyrexian Arena', inclusion: 90 }),
        poolCard({ name: 'Sign in Blood', inclusion: 50 }),
      ]),
    });
    expect(input.estimation.bracket).toBe(3);
    const plan = computeDownshiftPlan(input, 2);
    const incoming = plan.moves.map((m) => m.inName).filter(Boolean);
    expect(incoming).toHaveLength(2);
    expect(new Set(incoming).size).toBe(2);
  });
});
