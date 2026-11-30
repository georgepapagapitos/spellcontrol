import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DetectedCombo, EDHRECCard, ScryfallCard } from '@/deck-builder/types';

// Roles by name, set per test.
const ROLE = new Map<string, string>();
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardDrawSubtype: () => null,
  getCardRole: (name: string) => ROLE.get(name) ?? null,
  validateCardRole: (card: { name: string }) => ROLE.get(card.name) ?? null,
  readsAsProtection: () => false,
  isFreeInteraction: () => false,
}));
vi.mock('../commanderDeckAnalysis', () => ({
  countedRoleOf: (card: { name: string; type_line?: string }) =>
    card.type_line?.includes('Land') ? null : (ROLE.get(card.name) ?? null),
}));
vi.mock('../categorize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../categorize')>()),
  stampRoleSubtypes: () => {},
}));

import { seedCompletionPhase } from './phaseSeedCompletion';
import type { GenerationState } from './state';

function card(name: string, overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Sorcery',
    oracle_text: '',
    color_identity: ['U'],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

const row = (name: string, inclusion: number) => ({ name, inclusion }) as unknown as EDHRECCard;

function nearMiss(id: string, cards: string[], missing: string[]): DetectedCombo {
  return {
    comboId: id,
    cards,
    results: ['Infinite mana'],
    isComplete: false,
    missingCards: missing,
    deckCount: 500,
    bracket: 3,
    bracketTag: null,
    cardCount: cards.length,
  };
}

/** A deck of `held` (all in `synergy`) with these page rates and role targets. */
function makeState(
  held: ScryfallCard[],
  rates: Record<string, number>,
  roleTargets: Record<string, number> | null = null,
  cfg: Partial<GenerationState['cfg']> = {}
): GenerationState {
  const gameChangerNames = new Set<string>();
  const state = {
    context: {
      commander: card('Commander', { type_line: 'Legendary Creature' }),
      partnerCommander: null,
      colorIdentity: ['U'],
      customization: { mustIncludeCards: [], tempMustIncludeCards: [] },
    },
    cfg: {
      maxCardPrice: null,
      targetBracket: undefined,
      maxRarity: null,
      maxCmc: null,
      arenaOnly: false,
      maxGameChangers: Infinity,
      deckBudget: null,
      currency: 'USD',
      ignoreOwnedBudget: false,
      ignoreOwnedRarity: false,
      collectionStrategy: 'full',
      comboCountSetting: 1,
      isGameChanger: (n: string) => gameChangerNames.has(n),
      ...cfg,
    },
    usedNames: new Set(held.map((c) => c.name)),
    bannedCards: new Set<string>(),
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [...held],
      utility: [],
    },
    currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
    mustIncludeNames: [],
    mustIncludeSources: new Map(),
    gameChangerNames,
    combos: [],
    edhrecData: {
      cardlists: { allNonLand: Object.entries(rates).map(([n, i]) => row(n, i)) },
    },
    roleTargets,
  } as unknown as GenerationState;
  const limit = state.cfg.maxGameChangers;
  state.cfg.gameChangerLimitReached = () =>
    limit !== Infinity &&
    Object.values(state.categories)
      .flat()
      .filter((c) => gameChangerNames.has(c.name)).length >= limit;
  return state;
}

const names = (state: GenerationState) =>
  Object.values(state.categories)
    .flat()
    .map((c) => c.name)
    .sort();

function complete(state: GenerationState, seeds: DetectedCombo[], pieces: ScryfallCard[]) {
  return seedCompletionPhase(state, {
    seedComboIds: seeds.map((s) => s.comboId),
    detectedCombos: seeds,
    seedCards: new Map(pieces.map((c) => [c.name, c])),
    budgetTracker: null,
    bracketGuard: undefined,
  });
}

describe('seedCompletionPhase: which card a seed piece replaces', () => {
  beforeEach(() => ROLE.clear());

  it("never takes a role's last card below its target; a role over target gives first", () => {
    // Yuriko on the 2026-11-30 gate: the completion cut Cyclonic Rift, the only
    // board wipe, while card draw sat three over target.
    ROLE.set('Only Wipe', 'boardwipe');
    for (const n of ['Draw A', 'Draw B', 'Draw C', 'Draw D']) ROLE.set(n, 'cardDraw');
    const held = ['Piece A', 'Only Wipe', 'Draw A', 'Draw B', 'Draw C', 'Draw D', 'Flex'].map((n) =>
      card(n)
    );
    const rates = {
      'Piece A': 30,
      'Only Wipe': 5,
      Flex: 8,
      'Draw A': 12,
      'Draw B': 14,
      'Draw C': 16,
      'Draw D': 18,
      'Piece B': 30,
    };
    const state = makeState(held, rates, { boardwipe: 1, cardDraw: 1, ramp: 0, removal: 0 });
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Draw A']);
    expect(names(state)).toContain('Only Wipe');
    expect(names(state)).toContain('Piece B');
  });

  it('plans each cut on the deck the earlier cuts left: two cuts never take a role below target', () => {
    ROLE.set('Draw A', 'cardDraw');
    ROLE.set('Draw B', 'cardDraw');
    const held = ['Piece A', 'Draw A', 'Draw B', 'Flex'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Draw A': 5, 'Draw B': 6, Flex: 20, P: 30, Q: 30 };
    const state = makeState(held, rates, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'P', 'Q'], ['P', 'Q'])],
      [card('P'), card('Q')]
    );
    // Draw is one over target: one draw card may go, the second cut is Flex.
    expect(result.repairs.map((r) => r.cut).sort()).toEqual(['Draw A', 'Flex']);
    expect(names(state).filter((n) => n.startsWith('Draw'))).toEqual(['Draw B']);
  });

  it('refuses the seed whole when no cut is legal', () => {
    ROLE.set('Only Wipe', 'boardwipe');
    const held = ['Piece A', 'Only Wipe'].map((n) => card(n));
    const state = makeState(
      held,
      { 'Piece A': 30, 'Only Wipe': 5, 'Piece B': 30 },
      {
        boardwipe: 1,
        cardDraw: 0,
        ramp: 0,
        removal: 0,
      }
    );
    const before = names(state);
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs).toEqual([]);
    expect(names(state)).toEqual(before);
  });

  it("never cuts another seed's piece", () => {
    const held = ['Piece A', 'Other Seed Piece', 'Flex'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Other Seed Piece': 1, Flex: 20, 'Piece B': 30, Z: 30 };
    const state = makeState(held, rates);
    const seeds = [
      nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']),
      nearMiss('s2', ['Other Seed Piece', 'Z'], ['Z']),
    ];
    const result = complete(state, seeds, [card('Piece B')]);
    expect(result.repairs.map((r) => r.cut)).toEqual(['Flex']);
  });
});

describe('seedCompletionPhase: a whole combo keeps its pieces', () => {
  beforeEach(() => ROLE.clear());

  it('never cuts a double-faced piece of a combo the deck holds whole', () => {
    // Talrand on the gate-5 panel: Primal Amulet // Primal Wellspring (6.9%) was cut
    // for Hullbreaker Horror, breaking two whole Amulet loops. The combo names the
    // front face only.
    const held = ['Piece A', 'Primal Amulet // Primal Wellspring', 'Loop Partner', 'Flex'].map(
      (n) => card(n)
    );
    const rates = {
      'Piece A': 30,
      'Primal Amulet // Primal Wellspring': 2,
      'Loop Partner': 3,
      Flex: 20,
      'Piece B': 30,
    };
    const state = makeState(held, rates);
    state.combos = [
      {
        comboId: 'amulet-loop',
        cards: [
          { name: 'Primal Amulet', id: 'a' },
          { name: 'Loop Partner', id: 'b' },
        ],
      },
    ] as unknown as GenerationState['combos'];
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Flex']);
  });
});

describe('seedCompletionPhase: limits count the whole plan', () => {
  beforeEach(() => ROLE.clear());

  it('two Game Changer pieces need two free slots under the limit, not one', () => {
    const held = ['Piece A', 'Held Changer', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Held Changer': 50, 'Flex 1': 5, 'Flex 2': 6, P: 30, Q: 30 };
    const run = (maxGameChangers: number) => {
      const state = makeState(held, rates, null, { maxGameChangers });
      for (const n of ['Held Changer', 'P', 'Q']) state.gameChangerNames.add(n);
      const seed = nearMiss('s1', ['Piece A', 'P', 'Q'], ['P', 'Q']);
      return complete(state, [seed], [card('P'), card('Q')]).repairs.length;
    };
    // One held, two incoming: a limit of 2 has room for one more only.
    expect(run(2)).toBe(0);
    expect(run(3)).toBe(2);
  });

  it('a land piece is refused: the land pass seats lands', () => {
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Combo Land': 30 });
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Combo Land'], ['Combo Land'])],
      [card('Combo Land', { type_line: 'Land' })]
    );
    expect(result.repairs).toEqual([]);
  });

  it('refreshes the combo list after a completion', () => {
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Piece B': 30 });
    const seed = nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']);
    const other = nearMiss('x', ['Flex', 'Elsewhere'], ['Elsewhere']);
    const { detectedCombos } = seedCompletionPhase(state, {
      seedComboIds: ['s1'],
      detectedCombos: [seed, other],
      seedCards: new Map([['Piece B', card('Piece B')]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(detectedCombos?.find((d) => d.comboId === 's1')?.isComplete).toBe(true);
    // Flex was cut: its near-miss now misses both pieces.
    expect(detectedCombos?.find((d) => d.comboId === 'x')?.missingCards).toEqual([
      'Flex',
      'Elsewhere',
    ]);
  });
});
