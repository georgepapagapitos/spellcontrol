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
  hasTag: () => false,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
}));
vi.mock('../commanderDeckAnalysis', () => ({
  countedRoleOf: (card: { name: string; type_line?: string }) =>
    card.type_line?.includes('Land') ? null : (ROLE.get(card.name) ?? null),
}));
vi.mock('../categorize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../categorize')>()),
  stampRoleSubtypes: () => {},
}));

import { chooseSeeds, seedCompletionPhase } from './phaseSeedCompletion';
import type { EDHRECCombo } from '@/deck-builder/types';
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
    keeperBlocked: new Set<string>(),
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

describe('seedCompletionPhase: what is missing is read from the deck', () => {
  beforeEach(() => ROLE.clear());

  it('a piece the build cut (still in usedNames, not in the deck) refuses the seed', () => {
    // Smart Trim and the land squeeze leave a cut card's name in usedNames.
    // Reading it as present seated Piece B alone and called the combo complete.
    const held = ['Flex 1', 'Flex 2'].map((n) => card(n));
    const state = makeState(held, { 'Flex 1': 5, 'Flex 2': 6, 'Piece A': 30, 'Piece B': 30 });
    state.usedNames.add('Piece A'); // picked, then trimmed
    const seed = nearMiss('s1', ['Piece A', 'Piece B'], ['Piece A', 'Piece B']);
    const result = complete(state, [seed], [card('Piece A'), card('Piece B')]);
    expect(result.repairs).toEqual([]);
    expect(names(state)).toEqual(['Flex 1', 'Flex 2']);
  });

  it('a double-faced piece two seeds share is seated once', () => {
    const dfc = card('Shared // Back');
    const held = ['Piece A', 'Piece C', 'Flex 1', 'Flex 2', 'Flex 3'].map((n) => card(n));
    const rates = {
      'Piece A': 30,
      'Piece C': 30,
      'Flex 1': 5,
      'Flex 2': 6,
      'Flex 3': 7,
      Shared: 30,
    };
    const state = makeState(held, rates);
    const seeds = [
      nearMiss('s1', ['Piece A', 'Shared'], ['Shared']),
      nearMiss('s2', ['Piece C', 'Shared'], ['Shared']),
    ];
    // Pieces are keyed by the name the combo uses (the front face).
    const result = seedCompletionPhase(state, {
      seedComboIds: ['s1', 's2'],
      detectedCombos: seeds,
      seedCards: new Map([['Shared', dfc]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(result.repairs.map((r) => r.added)).toEqual(['Shared // Back']);
    expect(names(state).filter((n) => n === 'Shared // Back')).toHaveLength(1);
    expect(result.detectedCombos?.every((d) => d.isComplete)).toBe(true);
  });

  it('a cut double-faced card leaves no name behind', () => {
    const held = ['Piece A', 'Cut Me // Land Side'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Cut Me // Land Side': 1, 'Piece B': 30 });
    state.usedNames.add('Cut Me');
    complete(state, [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])], [card('Piece B')]);
    expect(state.usedNames.has('Cut Me // Land Side')).toBe(false);
    expect(state.usedNames.has('Cut Me')).toBe(false);
  });
});

describe('seedCompletionPhase: protections and refusals', () => {
  beforeEach(() => ROLE.clear());

  it('never cuts a must-include, however unplayed', () => {
    const held = ['Piece A', 'Pet Card', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Pet Card': 0, Flex: 20, 'Piece B': 30 });
    state.context.customization.mustIncludeCards = ['Pet Card'];
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Flex']);
  });

  it('at a bracket target, a piece that also completes a Ruthless pair is refused', () => {
    // The seed alone (three cards, untagged) stays at 3; Piece P also completes
    // Held + P, a Ruthless two-card combo that floors at 4.
    const held = ['Piece A', 'Piece Q', 'Held', 'Flex'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Piece Q': 30, Held: 30, Flex: 1, P: 30 };
    const run = (withPair: boolean) => {
      const state = makeState(held, rates, null, { targetBracket: 3 });
      const seed = { ...nearMiss('s1', ['Piece A', 'Piece Q', 'P'], ['P']) };
      const pair = { ...nearMiss('r', ['Held', 'P'], ['P']), bracketTag: 'R' };
      return seedCompletionPhase(state, {
        seedComboIds: ['s1'],
        detectedCombos: withPair ? [seed, pair] : [seed],
        seedCards: new Map([['P', card('P')]]),
        budgetTracker: null,
        bracketGuard: undefined,
      });
    };
    expect(run(false).repairs.map((r) => r.added)).toEqual(['P']);
    const refused = run(true);
    expect(refused.repairs).toEqual([]);
    expect(refused.bracketBlocked).toBe(1);
  });

  it('a refused plan leaves no blocked add behind for the report', () => {
    ROLE.set('Only Wipe', 'boardwipe');
    const held = ['Piece A', 'Only Wipe'].map((n) => card(n));
    const state = makeState(
      held,
      { 'Piece A': 30, 'Only Wipe': 50, 'Piece B': 1 },
      {
        boardwipe: 1,
        cardDraw: 0,
        ramp: 0,
        removal: 0,
      }
    );
    complete(state, [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])], [card('Piece B')]);
    expect([...state.keeperBlocked]).toEqual([]);
  });
});

describe('chooseSeeds: fetches only what the choice can need', () => {
  const combo = (i: number): EDHRECCombo =>
    ({
      comboId: `c${i}`,
      cards: [
        { name: `A${i}`, id: `a${i}` },
        { name: `B${i}`, id: `b${i}` },
      ],
      results: [],
      rank: i,
      deckCount: 100,
      bracket: 3,
      bracketTag: null,
      cardCount: 2,
    }) as unknown as EDHRECCombo;
  const combos = Array.from({ length: 40 }, (_, i) => combo(i));
  const rates = Object.fromEntries(combos.flatMap((c) => c.cards.map((p) => [p.name, 30])));
  const input = (state: GenerationState) => ({
    combos,
    edhrecData: {
      cardlists: {
        allNonLand: Object.entries(rates).map(([name, inclusion]) => ({ name, inclusion })),
        lands: [],
      },
    } as unknown as GenerationState['edhrecData'],
    dataSource: 'base' as const,
    commanderNames: ['Commander'],
    seatedNames: new Set<string>(),
    comboCount: 1,
    targetBracket: undefined,
    deckSize: 99,
    bannedCards: new Set<string>(),
    gameChangerNames: state.gameChangerNames,
  });

  it('fetches the best-ranked block and stops once the slots fill', async () => {
    const state = makeState([card('Flex')], {});
    const asked: string[][] = [];
    const fetch = async (n: string[]) => {
      asked.push(n);
      return new Map(n.map((x) => [x, card(x)]));
    };
    const { seeds } = await chooseSeeds(state, input(state), new Map(), fetch);
    expect(seeds.map((s) => s.combo.comboId)).toEqual(['c0', 'c1']);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(2 * (2 + 8)); // two pieces each, 2 slots + 8 fallbacks
  });

  it('fetches another block when every fetched combo is ruled out, and chooses as a full fetch would', async () => {
    const state = makeState([card('Flex')], {});
    // The first block's pieces never load (an Arena-only build, say).
    const fetch = async (n: string[]) =>
      new Map(n.filter((x) => Number(x.slice(1)) >= 10).map((x) => [x, card(x)]));
    const { seeds } = await chooseSeeds(state, input(state), new Map(), fetch);
    expect(seeds.map((s) => s.combo.comboId)).toEqual(['c10', 'c11']);
  });
});
