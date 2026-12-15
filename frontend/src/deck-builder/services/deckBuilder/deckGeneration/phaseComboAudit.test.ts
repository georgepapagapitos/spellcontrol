import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScryfallCard, DetectedCombo, EDHRECCard } from '@/deck-builder/types';

vi.mock('@/deck-builder/services/tagger/client', () => ({
  // The bracket estimator's tag lookups (the combo bracket rule reads it).
  hasTag: () => false,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
  getCardDrawSubtype: () => null,
  getCardRole: vi.fn(() => null),
  validateCardRole: () => null,
  readsAsProtection: () => false,
  isFreeInteraction: () => false,
}));

vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return {
    ...actual,
    stampRoleSubtypes: () => {},
  };
});

import { comboIntegrityAuditPhase } from './phaseComboAudit';
import { BudgetTracker } from '../budgetTracker';
import type { GenerationState } from './state';
import { getCardRole } from '@/deck-builder/services/tagger/client';

const mockGetCardRole = vi.mocked(getCardRole);

function scryfallCard(name: string, overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Creature — Human',
    color_identity: ['U'],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

function edhrecCard(name: string, inclusion: number): EDHRECCard {
  return { name, id: name, inclusion } as unknown as EDHRECCard;
}

function combo(id: string, cards: string[], missingCards: string[]): DetectedCombo {
  return {
    comboId: id,
    cards,
    results: [],
    isComplete: missingCards.length === 0,
    missingCards,
    deckCount: 500,
    bracket: 3,
    bracketTag: null,
    cardCount: cards.length,
  };
}

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Commander');
  return {
    context: {
      commander,
      partnerCommander: null,
      colorIdentity: ['U'],
      customization: {
        mustIncludeCards: [],
        tempMustIncludeCards: [],
      } as unknown as GenerationState['context']['customization'],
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
      comboCountSetting: 1,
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

describe('comboIntegrityAuditPhase', () => {
  beforeEach(() => {
    mockGetCardRole.mockReset();
    mockGetCardRole.mockReturnValue(null);
  });

  it('never replaces an orphaned combo piece with a land (E485)', () => {
    // allNonLand carries utility lands; atraxa-bracket2 swapped its orphaned
    // Ajani for Karn's Bastion here and shipped a land over its tuned count.
    const state = makeState();
    const orphan = scryfallCard('Orphan A');
    state.categories.synergy.push(orphan);
    state.usedNames.add(orphan.name);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Orphan A', 1),
          edhrecCard('Utility Land', 99),
          edhrecCard('Spell Fill', 50),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const scryfallCardMap = new Map<string, ScryfallCard>([
      ['Orphan A', orphan],
      ['Utility Land', scryfallCard('Utility Land', { type_line: 'Land', color_identity: [] })],
      ['Spell Fill', scryfallCard('Spell Fill')],
    ]);
    const { repairs, completed } = comboIntegrityAuditPhase(state, {
      // Missing X isn't resolvable, so the combo can't complete and the
      // orphaned low-inclusion piece is evicted.
      detectedCombos: [combo('c1', ['Orphan A', 'Missing X'], ['Missing X'])],
      scryfallCardMap,
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(repairs).toEqual([expect.objectContaining({ cut: 'Orphan A', added: 'Spell Fill' })]);
    // A plain replacement for an orphan is no combo piece (E1116: a take's line
    // names only what came in for a combo).
    expect(completed).toEqual([]);
  });

  it('no-ops when combos were never requested (comboCountSetting <= 0)', () => {
    const state = makeState();
    state.cfg.comboCountSetting = 0;
    state.edhrecData = {
      cardlists: { allNonLand: [] },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [combo('c1', ['A', 'B'], ['B'])];
    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map(),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(result).toEqual({
      detectedCombos,
      repairs: [],
      completed: [],
      budgetSkipped: 0,
      bracketBlocked: 0,
    });
  });

  it('swaps in a multi-combo enabler, evicting the weakest filler, and completes both near-misses', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const pieceA = scryfallCard('PieceA');
    const pieceB = scryfallCard('PieceB');
    const enabler = scryfallCard('Enabler');
    state.categories.creatures = [pieceA, pieceB, filler];
    state.usedNames = new Set(['PieceA', 'PieceB', 'Filler']);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard('PieceA', 50),
          edhrecCard('PieceB', 50),
          edhrecCard('Enabler', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('c1', ['PieceA', 'Enabler'], ['Enabler']),
      combo('c2', ['PieceB', 'Enabler'], ['Enabler']),
    ];

    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Enabler', enabler]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(state.categories.creatures.map((c) => c.name).sort()).toEqual([
      'Enabler',
      'PieceA',
      'PieceB',
    ]);
    expect(state.usedNames.has('Filler')).toBe(false);
    expect(state.usedNames.has('Enabler')).toBe(true);
    expect(state.bannedCards.has('Filler')).toBe(true);
    expect(result.repairs).toEqual([expect.objectContaining({ cut: 'Filler', added: 'Enabler' })]);
    expect(result.completed).toEqual(['Enabler']);
    expect(result.detectedCombos?.every((dc) => dc.isComplete)).toBe(true);
    expect(result.budgetSkipped).toBe(0);
    expect(result.bracketBlocked).toBe(0);
  });

  // E1005: the audit protected only the typed must-include list, so a card the
  // player put on an include list (or a build-from-deck pick) was the weakest
  // card it could cut, and nothing in the report said so.
  it('never cuts an include-list or build-from-deck card for an enabler', () => {
    const state = makeState();
    const pieceA = scryfallCard('Dockside Extortionist');
    const pieceB = scryfallCard('Pili-Pala');
    const listed = scryfallCard("Sensei's Divining Top", { isMustInclude: true });
    const enabler = scryfallCard('Grand Architect');
    state.categories.creatures = [pieceA, pieceB];
    state.categories.utility = [listed];
    state.usedNames = new Set([pieceA.name, pieceB.name, listed.name]);
    state.mustIncludeSources.set(listed.name, 'user');
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard(listed.name, 1),
          edhrecCard(pieceA.name, 50),
          edhrecCard(pieceB.name, 50),
          edhrecCard('Grand Architect', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('c1', [pieceA.name, 'Grand Architect'], ['Grand Architect']),
      combo('c2', [pieceB.name, 'Grand Architect'], ['Grand Architect']),
    ];

    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Grand Architect', enabler]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    // The only evictable weakest card is the listed one: it stays, no swap.
    expect(state.usedNames.has(listed.name)).toBe(true);
    expect(result.repairs).toEqual([]);
  });

  it('refuses a combo piece over the salt cap like every other add path', () => {
    const state = makeState();
    const pieceA = scryfallCard('Dockside Extortionist');
    const pieceB = scryfallCard('Pili-Pala');
    const filler = scryfallCard('Filler');
    state.categories.creatures = [pieceA, pieceB, filler];
    state.usedNames = new Set([pieceA.name, pieceB.name, filler.name]);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard(pieceA.name, 50),
          edhrecCard(pieceB.name, 50),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = comboIntegrityAuditPhase(state, {
      detectedCombos: [
        combo('c1', [pieceA.name, 'Grand Architect'], ['Grand Architect']),
        combo('c2', [pieceB.name, 'Grand Architect'], ['Grand Architect']),
      ],
      scryfallCardMap: new Map([['Grand Architect', scryfallCard('Grand Architect')]]),
      budgetTracker: null,
      bracketGuard: undefined,
      isSaltBlocked: (name) => name === 'Grand Architect',
    });
    expect(state.usedNames.has('Grand Architect')).toBe(false);
    expect(result.repairs).toEqual([]);
  });

  it('skips an enabler that exceeds the budget cap and applies no swap', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const pieceA = scryfallCard('PieceA');
    const pieceB = scryfallCard('PieceB');
    const enabler = scryfallCard('Enabler', { prices: { usd: '40.00' } });
    state.categories.creatures = [pieceA, pieceB, filler];
    state.usedNames = new Set(['PieceA', 'PieceB', 'Filler']);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard('PieceA', 50),
          edhrecCard('PieceB', 50),
          edhrecCard('Enabler', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('c1', ['PieceA', 'Enabler'], ['Enabler']),
      combo('c2', ['PieceB', 'Enabler'], ['Enabler']),
    ];
    const tracker = new BudgetTracker(6, 3, 'USD'); // near-exhausted effective cap

    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Enabler', enabler]]),
      budgetTracker: tracker,
      bracketGuard: undefined,
    });

    expect(state.categories.creatures.map((c) => c.name).sort()).toEqual([
      'Filler',
      'PieceA',
      'PieceB',
    ]);
    expect(result.repairs).toEqual([]);
    expect(result.budgetSkipped).toBeGreaterThan(0);
    // No swap applied, so the returned list is the same reference (no rebuild).
    expect(result.detectedCombos).toBe(detectedCombos);
  });

  // E-arena-leak: combo candidates come from the EDHREC combo dataset, not
  // cardPicking.ts's pre-filtered pool — the user's rarity/CMC/Arena caps
  // need an explicit gate here too, or a capped build can swap in an
  // over-cap piece. Tiny Leaders' CMC cap is a FORMAT rule, not a soft
  // preference — a combo piece gets no exemption from it.
  it('skips an enabler that exceeds the user rarity/CMC/Arena caps and applies no swap', () => {
    const cases: [keyof GenerationState['cfg'], unknown, Partial<ScryfallCard>][] = [
      ['maxRarity', 'common', { rarity: 'rare' }],
      ['maxCmc', 3, { cmc: 4 }],
      ['arenaOnly', true, { games: ['paper'] }],
    ];
    for (const [capKey, capValue, cardOverrides] of cases) {
      const state = makeState();
      (state.cfg as unknown as Record<string, unknown>)[capKey] = capValue;
      const filler = scryfallCard('Filler');
      const pieceA = scryfallCard('PieceA');
      const pieceB = scryfallCard('PieceB');
      const enabler = scryfallCard('Enabler', cardOverrides);
      state.categories.creatures = [pieceA, pieceB, filler];
      state.usedNames = new Set(['PieceA', 'PieceB', 'Filler']);
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            edhrecCard('Filler', 1),
            edhrecCard('PieceA', 50),
            edhrecCard('PieceB', 50),
            edhrecCard('Enabler', 80),
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const detectedCombos = [
        combo('c1', ['PieceA', 'Enabler'], ['Enabler']),
        combo('c2', ['PieceB', 'Enabler'], ['Enabler']),
      ];

      const result = comboIntegrityAuditPhase(state, {
        detectedCombos,
        scryfallCardMap: new Map([['Enabler', enabler]]),
        budgetTracker: null,
        bracketGuard: undefined,
      });

      expect(state.categories.creatures.map((c) => c.name).sort()).toEqual([
        'Filler',
        'PieceA',
        'PieceB',
      ]);
      expect(result.repairs).toEqual([]);
    }
  });

  it('E119: keeps currentRoleCounts in sync on audit swaps (increment on add, decrement on remove)', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const pieceA = scryfallCard('PieceA');
    const pieceB = scryfallCard('PieceB');
    const enabler = scryfallCard('Enabler');
    state.categories.creatures = [pieceA, pieceB, filler];
    state.usedNames = new Set(['PieceA', 'PieceB', 'Filler']);
    // Filler (evicted) reads as 'removal'; Enabler (added) reads as 'ramp' —
    // distinct roles so increment/decrement aren't just canceling each other.
    mockGetCardRole.mockImplementation((name: string) =>
      name === 'Filler' ? 'removal' : name === 'Enabler' ? 'ramp' : null
    );
    state.currentRoleCounts = { ramp: 0, removal: 1, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard('PieceA', 50),
          edhrecCard('PieceB', 50),
          edhrecCard('Enabler', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('c1', ['PieceA', 'Enabler'], ['Enabler']),
      combo('c2', ['PieceB', 'Enabler'], ['Enabler']),
    ];

    comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Enabler', enabler]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    // Filler evicted (removal: 1 -> 0), Enabler added (ramp: 0 -> 1).
    expect(state.currentRoleCounts.removal).toBe(0);
    expect(state.currentRoleCounts.ramp).toBe(1);
  });

  it('E119: auditRemove floors currentRoleCounts at 0 rather than going negative', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const pieceA = scryfallCard('PieceA');
    const pieceB = scryfallCard('PieceB');
    const enabler = scryfallCard('Enabler');
    state.categories.creatures = [pieceA, pieceB, filler];
    state.usedNames = new Set(['PieceA', 'PieceB', 'Filler']);
    mockGetCardRole.mockImplementation((name: string) => (name === 'Filler' ? 'removal' : null));
    // Already-stale-zero count (e.g. from an earlier unbookkept phase) — the
    // guard must not decrement past 0.
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard('PieceA', 50),
          edhrecCard('PieceB', 50),
          edhrecCard('Enabler', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('c1', ['PieceA', 'Enabler'], ['Enabler']),
      combo('c2', ['PieceB', 'Enabler'], ['Enabler']),
    ];

    comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Enabler', enabler]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(state.currentRoleCounts.removal).toBe(0);
  });
});

// E532 gate: the audit cut a piece of the very combo it was completing and
// reported the combo complete. Real cards; inclusion from the E532 panel's
// Atraxa, Praetors' Voice Planeswalkers and Sivitri, Dragon Master pages.
describe('comboIntegrityAuditPhase never evicts a piece of the combo it completes', () => {
  beforeEach(() => {
    mockGetCardRole.mockReset();
    mockGetCardRole.mockReturnValue(null);
  });

  it('completing a near-miss keeps the in-deck piece (Prologue to Phyresis)', () => {
    const state = makeState();
    const prologue = scryfallCard('Prologue to Phyresis', { type_line: 'Sorcery' });
    const wanderer = scryfallCard('The Wanderer', { type_line: 'Legendary Planeswalker' });
    const algorithm = scryfallCard('Expansion Algorithm', { type_line: 'Instant' });
    state.categories.synergy = [prologue, wanderer];
    state.usedNames = new Set([prologue.name, wanderer.name]);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Prologue to Phyresis', 12.9),
          edhrecCard('The Wanderer', 15.3),
          edhrecCard('Expansion Algorithm', 12.5),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('1131-7873', ['Prologue to Phyresis', 'Expansion Algorithm'], ['Expansion Algorithm']),
    ];

    const { repairs, detectedCombos: after } = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([[algorithm.name, algorithm]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(repairs).toEqual([
      expect.objectContaining({ cut: 'The Wanderer', added: 'Expansion Algorithm' }),
    ]);
    expect(state.usedNames.has('Prologue to Phyresis')).toBe(true);
    expect(after?.[0]).toEqual(expect.objectContaining({ isComplete: true, missingCards: [] }));
  });

  it('completing a near-miss never cuts a staple rock, however unplayed it reads (E537)', () => {
    const state = makeState();
    const prologue = scryfallCard('Prologue to Phyresis', { type_line: 'Sorcery' });
    const wanderer = scryfallCard('The Wanderer', { type_line: 'Legendary Planeswalker' });
    const signet = scryfallCard('Arcane Signet', { type_line: 'Artifact' });
    const algorithm = scryfallCard('Expansion Algorithm', { type_line: 'Instant' });
    state.categories.synergy = [prologue, wanderer];
    state.categories.ramp = [signet];
    state.usedNames = new Set([prologue.name, wanderer.name, signet.name]);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Prologue to Phyresis', 12.9),
          edhrecCard('The Wanderer', 15.3),
          edhrecCard('Arcane Signet', 1),
          edhrecCard('Expansion Algorithm', 12.5),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const { repairs } = comboIntegrityAuditPhase(state, {
      detectedCombos: [
        combo(
          '1131-7873',
          ['Prologue to Phyresis', 'Expansion Algorithm'],
          ['Expansion Algorithm']
        ),
      ],
      scryfallCardMap: new Map([[algorithm.name, algorithm]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(repairs).toEqual([expect.objectContaining({ cut: 'The Wanderer' })]);
    expect(state.usedNames.has('Arcane Signet')).toBe(true);
  });

  it('a multi-combo enabler keeps the partners it completes (Hullbreaker Horror + Mox Amber)', () => {
    const state = makeState();
    const moxAmber = scryfallCard('Mox Amber', { type_line: 'Legendary Artifact' });
    const solRing = scryfallCard('Sol Ring', { type_line: 'Artifact' });
    const frostkite = scryfallCard('Deceptive Frostkite');
    const hullbreaker = scryfallCard('Hullbreaker Horror');
    state.categories.ramp = [moxAmber, solRing];
    state.categories.creatures = [frostkite];
    state.usedNames = new Set([moxAmber.name, solRing.name, frostkite.name]);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Mox Amber', 5.5),
          edhrecCard('Sol Ring', 93.2),
          edhrecCard('Deceptive Frostkite', 33.3),
          edhrecCard('Hullbreaker Horror', 8.2),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = [
      combo('hb-amber', ['Hullbreaker Horror', 'Mox Amber'], ['Hullbreaker Horror']),
      combo('hb-sol', ['Hullbreaker Horror', 'Sol Ring'], ['Hullbreaker Horror']),
    ];

    const { repairs } = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([[hullbreaker.name, hullbreaker]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(repairs).toEqual([
      expect.objectContaining({ cut: 'Deceptive Frostkite', added: 'Hullbreaker Horror' }),
    ]);
    expect(state.usedNames.has('Mox Amber')).toBe(true);
  });

  it('keeps the pieces a later enabler needs (Kozilek: Karn stays for Mycosynth Lattice)', () => {
    const state = makeState();
    const art = (name: string) => scryfallCard(name, { type_line: 'Artifact' });
    const deck = [
      art('Foundry Inspector'),
      art('Echoes of Eternity'),
      art('Mystic Forge'),
      scryfallCard('Karn, the Great Creator', { type_line: 'Legendary Planeswalker' }),
      art('Darksteel Forge'),
      art("Nevinyrral's Disk"),
      art('Unwinding Clock'),
      art('Ornithopter of Paradise'),
      art('Hedron Crawler'),
    ];
    state.categories.synergy = deck;
    state.usedNames = new Set(deck.map((c) => c.name));
    // Kozilek, the Great Distortion's page.
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Foundry Inspector', 31.3),
          edhrecCard('Echoes of Eternity', 57.6),
          edhrecCard('Mystic Forge', 75.7),
          edhrecCard('Karn, the Great Creator', 18.6),
          edhrecCard('Darksteel Forge', 15.1),
          edhrecCard("Nevinyrral's Disk", 19.9),
          edhrecCard('Unwinding Clock', 34.6),
          edhrecCard('Ornithopter of Paradise', 20.1),
          edhrecCard('Hedron Crawler', 23.3),
          edhrecCard("Sensei's Divining Top", 30.9),
          edhrecCard('Mycosynth Lattice', 7.3),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const top = "Sensei's Divining Top";
    const lattice = 'Mycosynth Lattice';
    const detectedCombos = [
      combo('top-echoes', ['Echoes of Eternity', 'Foundry Inspector', top], [top]),
      combo('top-forge', ['Foundry Inspector', 'Mystic Forge', top], [top]),
      combo('karn-lattice', ['Karn, the Great Creator', lattice], [lattice]),
      combo(
        'disk-lock',
        ['Darksteel Forge', lattice, "Nevinyrral's Disk", 'Unwinding Clock'],
        [lattice]
      ),
    ];

    const { repairs, detectedCombos: after } = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([
        [top, art(top)],
        [lattice, art(lattice)],
      ]),
      budgetTracker: null,
      bracketGuard: undefined,
    });

    expect(repairs.map((r) => r.cut).sort()).toEqual(['Hedron Crawler', 'Ornithopter of Paradise']);
    expect(
      after
        ?.filter((dc) => dc.isComplete)
        .map((dc) => dc.comboId)
        .sort()
    ).toEqual(['disk-lock', 'karn-lattice', 'top-echoes', 'top-forge']);
  });
});

// E1116: a take under a budget brings a combo in whole within the budget, or not
// at all. Krenko $100's third take swapped Puppet Strings ($0.73) for Phyrexian
// Altar ($56.11) on a $94.66 deck; the budget pass then cut 22 kept cards.
describe('comboIntegrityAuditPhase in a take under a budget (E1116)', () => {
  const krenko = 'Krenko, Mob Boss';
  const usd = (price: string) => ({ prices: { usd: price } });
  function krenkoTake(budget: number | null, take = true) {
    const state = makeState();
    state.context.commander = scryfallCard(krenko);
    state.context.customization = {
      ...state.context.customization,
      ...(take && { tempDemotedCards: ['Puppet Strings', 'Goblin Warchief'] }),
    };
    state.cfg.deckBudget = budget;
    const kept = { isMustInclude: true, mustIncludeSource: 'take' as const };
    state.categories.creatures = [
      scryfallCard('Goblin Warchief', { ...usd('1.60'), ...kept }),
      scryfallCard('Goblin Chieftain', { ...usd('5.57'), ...kept }),
      scryfallCard('Howlsquad Heavy', { ...usd('3.01'), ...kept }),
    ];
    // The rest of the deck's $94.66, as one card the audit never reaches.
    state.categories.synergy = [scryfallCard('The Rest', { ...usd('83.75'), ...kept })];
    state.categories.utility = [scryfallCard('Puppet Strings', usd('0.73'))];
    state.usedNames = new Set(Object.values(state.categories).flatMap((l) => l.map((c) => c.name)));
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Puppet Strings', 2.1),
          edhrecCard('Phyrexian Altar', 14.6),
          ...['Goblin Warchief', 'Goblin Chieftain', 'Howlsquad Heavy', 'The Rest'].map((n) =>
            edhrecCard(n, 60)
          ),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const detectedCombos = ['Goblin Warchief', 'Goblin Chieftain', 'Howlsquad Heavy'].map((g, i) =>
      combo(`altar${i}`, ['Phyrexian Altar', g, krenko], ['Phyrexian Altar'])
    );
    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([
        ['Phyrexian Altar', scryfallCard('Phyrexian Altar', usd('56.11'))],
      ]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    return { state, result };
  }

  beforeEach(() => {
    mockGetCardRole.mockReset();
    mockGetCardRole.mockReturnValue(null);
  });

  it('skips a combo add that would take the deck past its budget', () => {
    const { state, result } = krenkoTake(100);
    expect(result.repairs).toEqual([]);
    expect(result.budgetSkipped).toBe(1);
    expect(state.usedNames.has('Phyrexian Altar')).toBe(false);
    expect(state.usedNames.has('Puppet Strings')).toBe(true);
  });

  it('makes it when the deck still fits, and a plain build makes it as before', () => {
    expect(krenkoTake(160).result.repairs).toEqual([
      expect.objectContaining({ cut: 'Puppet Strings', added: 'Phyrexian Altar' }),
    ]);
    expect(krenkoTake(100, false).result.repairs).toEqual([
      expect.objectContaining({ cut: 'Puppet Strings', added: 'Phyrexian Altar' }),
    ]);
  });

  it('completes a combo missing two pieces only when both fit together', () => {
    // Each piece alone fits the $100; the two together do not, so neither comes in.
    const state = makeState();
    state.context.customization = {
      ...state.context.customization,
      tempDemotedCards: ['Old Pick'],
    };
    state.cfg.deckBudget = 100;
    state.categories.creatures = [
      scryfallCard('In Deck Piece', usd('1')),
      scryfallCard('Filler A', usd('0.50')),
      scryfallCard('Filler B', usd('0.50')),
    ];
    state.categories.synergy = [
      scryfallCard('The Rest', { ...usd('38'), isMustInclude: true, mustIncludeSource: 'take' }),
    ];
    state.usedNames = new Set(Object.values(state.categories).flatMap((l) => l.map((c) => c.name)));
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('In Deck Piece', 5),
          edhrecCard('Filler A', 1),
          edhrecCard('Filler B', 1),
          edhrecCard('The Rest', 60),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const result = comboIntegrityAuditPhase(state, {
      detectedCombos: [
        combo('pair', ['In Deck Piece', 'Piece A', 'Piece B'], ['Piece A', 'Piece B']),
      ],
      scryfallCardMap: new Map([
        ['Piece A', scryfallCard('Piece A', usd('45'))],
        ['Piece B', scryfallCard('Piece B', usd('30'))],
      ]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(state.usedNames.has('Piece A')).toBe(false);
    expect(state.usedNames.has('Piece B')).toBe(false);
    expect(result.budgetSkipped).toBe(1);
  });
});

// E1142 suspect 9: the audit had no combo rule, so at Bracket 2 with combos
// requested it completed combos that bracket convergence then cut again. It now
// completes only what the target bracket allows (comboBracketRule.ts).
describe('comboIntegrityAuditPhase: the target bracket', () => {
  function enablerSetup(
    targetBracket: GenerationState['cfg']['targetBracket'],
    tag: string | null,
    threeCard = false,
    comboCount = 3
  ) {
    const state = makeState();
    state.cfg.comboCountSetting = comboCount;
    state.cfg.targetBracket = targetBracket;
    const seated = ['PieceA', 'PieceB', 'PieceC', 'PieceD', 'Filler'];
    state.categories.creatures = seated.map((n) => scryfallCard(n));
    state.usedNames = new Set(seated);
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          edhrecCard('Filler', 1),
          edhrecCard('PieceA', 50),
          edhrecCard('PieceB', 50),
          edhrecCard('Enabler', 80),
        ],
      },
    } as unknown as GenerationState['edhrecData'];
    const tagged = (dc: DetectedCombo) => ({ ...dc, bracketTag: tag });
    const detectedCombos = [
      tagged(combo('c1', ['PieceA', ...(threeCard ? ['PieceC'] : []), 'Enabler'], ['Enabler'])),
      tagged(combo('c2', ['PieceB', ...(threeCard ? ['PieceD'] : []), 'Enabler'], ['Enabler'])),
    ];
    const result = comboIntegrityAuditPhase(state, {
      detectedCombos,
      scryfallCardMap: new Map([['Enabler', scryfallCard('Enabler')]]),
      budgetTracker: null,
      bracketGuard: undefined,
    });
    return { state, result };
  }

  it('completes no two-card combo that counts at Bracket 1-2, and names the combos it held back', () => {
    for (const target of [1, 2] as const) {
      const { state, result } = enablerSetup(target, 'S');
      expect(state.usedNames.has('Enabler')).toBe(false);
      expect(result.completed).toEqual([]);
      expect(result.detectedCombos?.some((dc) => dc.isComplete)).toBe(false);
      expect(result.heldForBracket).toEqual(['c1', 'c2']);
    }
  });

  // E1142: the panel's Atraxa Bracket 2 at Normal. The bracket tolerates a line
  // that adds no floor; a build that didn't ask for combos doesn't go after one.
  it('at Bracket 1-2 with combos at Normal or None completes nothing and holds nothing back', () => {
    for (const target of [1, 2] as const)
      for (const count of [0, 1])
        for (const tag of ['E', 'S']) {
          const { state, result } = enablerSetup(target, tag, false, count);
          expect(state.usedNames.has('Enabler')).toBe(false);
          expect(result.completed ?? []).toEqual([]);
          expect(result.heldForBracket ?? []).toEqual([]);
        }
    // Bracket 3 keeps its rules at Normal. E1153: those rules take no counted
    // two-card combo, so the line that completes here is a three-card one.
    expect(enablerSetup(3, 'S', true, 1).result.completed).toEqual(['Enabler']);
  });

  it('at Bracket 2 completes Exhibition loops, which add no floor', () => {
    const { result } = enablerSetup(2, 'E');
    expect(result.completed).toEqual(['Enabler']);
    expect(result.heldForBracket).toEqual([]);
  });

  // E1153: two three-card lines floor at 3 only when they are independent.
  // These two both run through the Enabler, so they count as one line, which
  // sets no floor, and Bracket 2 tolerates it (was held: they floored at 3).
  it('at Bracket 2 completes an enabler whose two three-card combos share it, one line', () => {
    const { result } = enablerSetup(2, 'S', true);
    expect(result.completed).toEqual(['Enabler']);
    expect(result.heldForBracket).toEqual([]);
    expect(enablerSetup('all', 'S', true).result.completed).toEqual(['Enabler']);
  });

  // E1153: Brackets 1 to 3 allow no two-card combo, whatever Spellbook's tag,
  // except a loop it rates Exhibition or Core (which sets no floor).
  it('at Bracket 3 completes a three-card line and an Exhibition loop, never a counted two-card one', () => {
    expect(enablerSetup(3, 'S', true).result.completed).toEqual(['Enabler']);
    expect(enablerSetup(3, 'E').result.completed).toEqual(['Enabler']);
    expect(enablerSetup(3, 'S').result.completed).toEqual([]);
    expect(enablerSetup(3, 'S').result.heldForBracket).toEqual(['c1', 'c2']);
    expect(enablerSetup(3, 'R').result.completed).toEqual([]);
    expect(enablerSetup(3, null).result.completed).toEqual([]);
  });

  it('completes any combo at Bracket 4 or with no target', () => {
    expect(enablerSetup(4, 'R').result.completed).toEqual(['Enabler']);
    expect(enablerSetup(4, 'R').result.heldForBracket).toEqual([]);
    expect(enablerSetup(undefined, null).result.completed).toEqual(['Enabler']);
  });
});
