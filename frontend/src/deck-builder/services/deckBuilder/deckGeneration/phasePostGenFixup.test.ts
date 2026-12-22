import { describe, it, expect, vi } from 'vitest';
import type { ScryfallCard, TargetBracket } from '@/deck-builder/types';
import { BracketGuard, bracketCeilings } from '../bracketGuard';

const roleMap: Record<string, string | null> = {};

vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  getCardDrawSubtype: () => null,
  getCardRole: (name: string) => roleMap[name] ?? null,
  readsAsProtection: vi.fn(() => false),
  isFreeInteraction: vi.fn(() => false),
}));

vi.mock('../commanderDeckAnalysis', () => ({
  countedRoleOf: (card: { name: string }) => roleMap[card.name] ?? null,
}));

vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return {
    ...actual,
    stampRoleSubtypes: () => {},
  };
});

import { postGenFixupPhase, type PostGenFixupContext } from './phasePostGenFixup';
import { createState, type GenerationContext, type GenerationState } from './state';
import { readsAsProtection, isFreeInteraction } from '@/deck-builder/services/tagger/client';

function scryfallCard(name: string, overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Creature — Human',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Commander');
  return {
    context: {
      commander,
      partnerCommander: null,
      colorIdentity: [],
      customization: {
        balancedRoles: true,
        mustIncludeCards: [],
        tempMustIncludeCards: [],
        tinyLeaders: false,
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

describe('postGenFixupPhase', () => {
  it('no-ops when there is no EDHREC data', () => {
    const state = makeState();
    state.edhrecData = null;
    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 4, removal: 0, boardwipe: 0, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map(),
      repairAddedNames: new Set(),
    });
    expect(result.fixupSwaps).toBe(0);
    expect(result.fixupRepairs).toEqual([]);
  });

  it('no-ops when balancedRoles is off', () => {
    const state = makeState();
    state.context.customization.balancedRoles = false;
    state.edhrecData = {
      cardlists: { allNonLand: [] },
    } as unknown as GenerationState['edhrecData'];
    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 4, removal: 0, boardwipe: 0, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map(),
      repairAddedNames: new Set(),
    });
    expect(result.fixupSwaps).toBe(0);
    expect(result.fixupRepairs).toEqual([]);
  });

  it('swaps in a ramp candidate when ramp is at <=50% of target, evicting the weakest filler', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const rampCard = scryfallCard('Rampant Growth', { cmc: 2 });
    roleMap['Rampant Growth'] = 'ramp';
    state.categories.creatures = [filler];
    state.usedNames = new Set(['Filler']);
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: { allNonLand: [{ name: 'Rampant Growth', inclusion: 60 }] },
    } as unknown as GenerationState['edhrecData'];
    const swapCandidates: Record<string, ScryfallCard[]> = {};

    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 4, removal: 0, boardwipe: 0, cardDraw: 0 },
      swapCandidates,
      scryfallCardMap: new Map([['Rampant Growth', rampCard]]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupSwaps).toBe(1);
    expect(state.usedNames.has('Filler')).toBe(false);
    expect(state.usedNames.has('Rampant Growth')).toBe(true);
    expect(state.currentRoleCounts.ramp).toBe(1);
    expect(swapCandidates['type:creature']).toEqual([filler]);
  });

  // E1141 weekly: EDHREC names a double-faced card by its front face, the
  // seated card is "Front // Back", and this pass marked only the full name.
  // The next scan read "Fell the Profane" as unseated and seated it again: the
  // live Meren row got three copies, and the budget pass cut all three for one
  // card, leaving the deck two short. The real state's name set is used here.
  it('seats a double-faced card once when EDHREC names it by its front face', () => {
    const state = makeState();
    state.usedNames = createState({
      commander: scryfallCard('Commander'),
      partnerCommander: null,
      colorIdentity: [],
      customization: { deckFormat: 99 },
    } as unknown as GenerationContext).usedNames;
    const fillers = ['Filler A', 'Filler B', 'Filler C'].map((n) => scryfallCard(n));
    for (const f of fillers) state.usedNames.add(f.name);
    state.categories.creatures = [...fillers];
    // A creature front face, so routing needs no role tagger (mocked here).
    const mdfc = scryfallCard('Kazandu Mammoth // Kazandu Valley', {
      cmc: 3,
      type_line: 'Creature — Elephant // Land',
      card_faces: [
        { name: 'Kazandu Mammoth', type_line: 'Creature — Elephant' },
        { name: 'Kazandu Valley', type_line: 'Land' },
      ],
    } as Partial<ScryfallCard>);
    roleMap['Kazandu Mammoth // Kazandu Valley'] = 'removal';
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: { allNonLand: [{ name: 'Kazandu Mammoth', inclusion: 60 }] },
    } as unknown as GenerationState['edhrecData'];

    postGenFixupPhase(state, {
      roleTargets: { ramp: 0, removal: 8, boardwipe: 0, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map([['Kazandu Mammoth', mdfc]]),
      repairAddedNames: new Set(),
    });

    const seated = Object.values(state.categories)
      .flat()
      .filter((c) => c.name === mdfc.name);
    expect(seated).toHaveLength(1);
    expect(Object.values(state.categories).flat()).toHaveLength(3);
  });

  // E-arena-leak: the role-deficit backfill (5a) had NO price/rarity/CMC/
  // Arena/legality gate at all — LIVE-CONFIRMED shipping Massacre Wurm past
  // an explicit maxCardPrice and Ninja of the Deep Hours (cmc 4) past
  // tinyLeaders' CMC cap. The top-priority candidate must be skipped when it
  // violates a user cap, falling through to a clean one.
  it('skips a role-deficit candidate that violates the user caps, falling through to a clean one', () => {
    const state = makeState();
    state.cfg.maxCardPrice = 1;
    const filler = scryfallCard('Filler');
    const overpriced = scryfallCard('Massacre Wurm', { cmc: 6, prices: { usd: '1.70' } });
    const cheap = scryfallCard('Cheap Wipe', { cmc: 4, prices: { usd: '0.50' } });
    roleMap['Massacre Wurm'] = 'boardwipe';
    roleMap['Cheap Wipe'] = 'boardwipe';
    state.categories.creatures = [filler];
    state.usedNames = new Set(['Filler']);
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          { name: 'Massacre Wurm', inclusion: 90 },
          { name: 'Cheap Wipe', inclusion: 60 },
        ],
      },
    } as unknown as GenerationState['edhrecData'];

    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 0, removal: 0, boardwipe: 4, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map([
        ['Massacre Wurm', overpriced],
        ['Cheap Wipe', cheap],
      ]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupSwaps).toBe(1);
    expect(state.usedNames.has('Massacre Wurm')).toBe(false);
    expect(state.usedNames.has('Cheap Wipe')).toBe(true);
  });

  it('never fires a role-deficit swap when every candidate violates the user caps', () => {
    const state = makeState();
    state.cfg.maxCmc = 3; // tinyLeaders-style cap
    const filler = scryfallCard('Filler');
    const overCmc = scryfallCard('Ninja of the Deep Hours', { cmc: 4 });
    roleMap['Ninja of the Deep Hours'] = 'cardDraw';
    state.categories.creatures = [filler];
    state.usedNames = new Set(['Filler']);
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: { allNonLand: [{ name: 'Ninja of the Deep Hours', inclusion: 90 }] },
    } as unknown as GenerationState['edhrecData'];

    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 4 },
      swapCandidates: undefined,
      scryfallCardMap: new Map([['Ninja of the Deep Hours', overCmc]]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupSwaps).toBe(0);
    expect(state.usedNames.has('Ninja of the Deep Hours')).toBe(false);
    expect(state.usedNames.has('Filler')).toBe(true);
  });

  // Contract B: 5a's disclosure — was logger.debug-only (invisible to the
  // build report / cardProvenance) before E167.
  it('discloses a 5a swap with the role-gap reason (Contract B)', () => {
    const state = makeState();
    const filler = scryfallCard('Filler');
    const rampCard = scryfallCard('Rampant Growth', { cmc: 2 });
    roleMap['Rampant Growth'] = 'ramp';
    state.categories.creatures = [filler];
    state.usedNames = new Set(['Filler']);
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: { allNonLand: [{ name: 'Rampant Growth', inclusion: 60 }] },
    } as unknown as GenerationState['edhrecData'];

    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 4, removal: 0, boardwipe: 0, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map([['Rampant Growth', rampCard]]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupRepairs).toEqual([
      {
        cut: 'Filler',
        added: 'Rampant Growth',
        reason: 'Swapped Filler for Rampant Growth to close a ramp gap.',
      },
    ]);
    expect(state.categories.creatures.some((c) => c.name === 'Filler')).toBe(false);
  });

  // Contract C: the flat `Math.min(2, ...)` fired 2 swaps for a 1-card
  // deficit even when the pool had 2+ candidates to support it —
  // phaseRoleSurplusRebalance then had to trim the resulting overage back
  // down (the live-instrumented overshoot this ticket exists to close).
  it('bounds 5a swaps to the actual deficit, not a flat 2 (Contract C)', () => {
    const state = makeState();
    const fillerA = scryfallCard('Filler A');
    const fillerB = scryfallCard('Filler B');
    const rampA = scryfallCard('Rampant Growth', { cmc: 2 });
    const rampB = scryfallCard('Cultivate', { cmc: 3 });
    roleMap['Rampant Growth'] = 'ramp';
    roleMap['Cultivate'] = 'ramp';
    state.categories.creatures = [fillerA, fillerB];
    state.usedNames = new Set(['Filler A', 'Filler B']);
    state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
    state.edhrecData = {
      cardlists: {
        allNonLand: [
          { name: 'Rampant Growth', inclusion: 60 },
          { name: 'Cultivate', inclusion: 55 },
        ],
      },
    } as unknown as GenerationState['edhrecData'];

    // target 1 / current 0 -> deficit is exactly 1, even though both a
    // second filler and a second EDHREC candidate exist to support 2.
    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 1, removal: 0, boardwipe: 0, cardDraw: 0 },
      swapCandidates: undefined,
      scryfallCardMap: new Map([
        ['Rampant Growth', rampA],
        ['Cultivate', rampB],
      ]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupSwaps).toBe(1);
    expect(result.fixupRepairs).toHaveLength(1);
  });

  // Contract B: 5b's disclosure.
  it('discloses a 5b swap with the curve-slot reason (Contract B)', () => {
    const state = makeState();
    const filler = scryfallCard('Overfull Filler', { cmc: 2 });
    const cmc1Replacement = scryfallCard('Swords to Plowshares', { cmc: 1 });
    state.categories.creatures = [filler];
    state.usedNames = new Set(['Overfull Filler']);
    state.edhrecData = {
      cardlists: { allNonLand: [{ name: 'Swords to Plowshares', inclusion: 70 }] },
    } as unknown as GenerationState['edhrecData'];

    const result = postGenFixupPhase(state, {
      roleTargets: null,
      swapCandidates: undefined,
      scryfallCardMap: new Map([['Swords to Plowshares', cmc1Replacement]]),
      repairAddedNames: new Set(),
    });

    expect(result.fixupSwaps).toBe(1);
    expect(result.fixupRepairs).toContainEqual({
      cut: 'Overfull Filler',
      added: 'Swords to Plowshares',
      reason: 'Swapped Overfull Filler for Swords to Plowshares to fill your 1-mana curve.',
    });
  });

  // Contract A: findWeakestCard's protection set. Each case places the
  // protected card LAST in its category array — position-based weakness
  // means that's the card that would normally be picked (priority 1, the
  // lowest) — and asserts the next-weakest unprotected card is cut instead.
  describe('findWeakestCard protection set (Contract A)', () => {
    function makeProtectionState(protectedName: string, unprotectedName: string) {
      const state = makeState();
      const rampReplacement = scryfallCard('Rampant Growth', { cmc: 2 });
      roleMap['Rampant Growth'] = 'ramp';
      const unprotected = scryfallCard(unprotectedName);
      const protectedCard = scryfallCard(protectedName);
      // protectedCard is LAST -> priority 1 -> would be weakest.
      state.categories.creatures = [unprotected, protectedCard];
      state.usedNames = new Set([unprotectedName, protectedName]);
      state.currentRoleCounts = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
      state.edhrecData = {
        cardlists: { allNonLand: [{ name: 'Rampant Growth', inclusion: 60 }] },
      } as unknown as GenerationState['edhrecData'];
      return { state, rampReplacement, protectedCard, unprotected };
    }

    function expectProtectedCardSurvives(
      state: GenerationState,
      rampReplacement: ScryfallCard,
      protectedName: string,
      unprotectedName: string,
      ctxOverrides: Partial<PostGenFixupContext> = {}
    ) {
      const result = postGenFixupPhase(state, {
        roleTargets: { ramp: 4, removal: 0, boardwipe: 0, cardDraw: 0 },
        swapCandidates: undefined,
        scryfallCardMap: new Map([['Rampant Growth', rampReplacement]]),
        repairAddedNames: new Set(),
        ...ctxOverrides,
      });
      expect(result.fixupSwaps).toBe(1);
      expect(state.usedNames.has(protectedName)).toBe(true);
      expect(state.usedNames.has(unprotectedName)).toBe(false);
    }

    /** Sets the page pool: [name, inclusion] pairs. */
    function pagePool(state: GenerationState, rows: Array<[string, number]>) {
      state.edhrecData = {
        cardlists: { allNonLand: rows.map(([name, inclusion]) => ({ name, inclusion })) },
      } as unknown as GenerationState['edhrecData'];
    }

    it('protects a repairAddedNames member (Contract D wiring)', () => {
      const { state, rampReplacement } = makeProtectionState('Repair Added Card', 'Unprotected A');
      expectProtectedCardSurvives(state, rampReplacement, 'Repair Added Card', 'Unprotected A', {
        repairAddedNames: new Set(['Repair Added Card']),
      });
    });

    it('protects a staple by NAME even with no isStapleRock flag', () => {
      const { state, rampReplacement } = makeProtectionState('Arcane Signet', 'Unprotected B');
      expectProtectedCardSurvives(state, rampReplacement, 'Arcane Signet', 'Unprotected B');
    });

    it('protects a card flagged isStapleRock', () => {
      const { state, rampReplacement, protectedCard } = makeProtectionState(
        'Some Other Rock',
        'Unprotected C'
      );
      protectedCard.isStapleRock = true;
      expectProtectedCardSurvives(state, rampReplacement, 'Some Other Rock', 'Unprotected C');
    });

    it('protects a card flagged readsAsProtection', () => {
      const { state, rampReplacement } = makeProtectionState('Protected Piece', 'Unprotected D');
      vi.mocked(readsAsProtection).mockImplementation((c) => c.name === 'Protected Piece');
      try {
        expectProtectedCardSurvives(state, rampReplacement, 'Protected Piece', 'Unprotected D');
      } finally {
        vi.mocked(readsAsProtection).mockReturnValue(false);
      }
    });

    it('protects a card flagged isFreeInteraction', () => {
      const { state, rampReplacement } = makeProtectionState(
        'Free Interaction Piece',
        'Unprotected E'
      );
      vi.mocked(isFreeInteraction).mockImplementation((c) => c.name === 'Free Interaction Piece');
      try {
        expectProtectedCardSurvives(
          state,
          rampReplacement,
          'Free Interaction Piece',
          'Unprotected E'
        );
      } finally {
        vi.mocked(isFreeInteraction).mockReturnValue(false);
      }
    });

    it('protects a comboCardNames member', () => {
      const { state, rampReplacement } = makeProtectionState('Combo Piece', 'Unprotected F');
      state.comboCardNames = new Set(['Combo Piece']);
      expectProtectedCardSurvives(state, rampReplacement, 'Combo Piece', 'Unprotected F');
    });

    // E563: Lathril coll-prefer. The coherence repair seated Umbral Mantle, so
    // Leyline of Abundance, the engine of the deck's one infinite line (with
    // Llanowar Tribe and Umbral Mantle), was a combo piece only now; the fixup
    // cut it "to close a board wipe gap".
    it('protects a piece of a combo line the deck can now assemble', () => {
      const { state, rampReplacement } = makeProtectionState(
        'Leyline of Abundance',
        'Unprotected H'
      );
      const tribe = scryfallCard('Llanowar Tribe');
      const mantle = scryfallCard('Umbral Mantle');
      state.categories.synergy = [tribe, mantle];
      state.usedNames.add('Llanowar Tribe');
      state.usedNames.add('Umbral Mantle');
      state.combos = [
        {
          comboId: 'leyline-line',
          cards: [
            { name: 'Leyline of Abundance', id: 'a' },
            { name: 'Llanowar Tribe', id: 'b' },
            { name: 'Umbral Mantle', id: 'c' },
          ],
        },
      ] as unknown as GenerationState['combos'];
      // The incoming Rampant Growth is played less (10%) than Leyline (30%): a downgrade.
      pagePool(state, [
        ['Rampant Growth', 10],
        ['Leyline of Abundance', 30],
        ['Llanowar Tribe', 30],
        ['Umbral Mantle', 30],
      ]);
      expectProtectedCardSurvives(state, rampReplacement, 'Leyline of Abundance', 'Unprotected H');
    });

    // E563: Atraxa partial50. Counterspell (37.7%) is the deck's only stack answer.
    it('protects the last answer of a class the deck holds', () => {
      const { state, rampReplacement } = makeProtectionState('Counterspell', 'Unprotected I');
      state.categories.creatures = state.categories.creatures.map((c) =>
        c.name === 'Counterspell' ? { ...c, oracle_text: 'Counter target spell.' } : c
      );
      pagePool(state, [
        ['Rampant Growth', 10],
        ['Counterspell', 30],
      ]);
      expectProtectedCardSurvives(state, rampReplacement, 'Counterspell', 'Unprotected I');
    });

    // E563 (Lathril coll-partial50): an unkept 0% card stays the first victim while
    // kept staples are skipped, exactly as before the keeper existed.
    it('cuts the unkept 0% card for a removal gap, never the kept staple beside it', () => {
      const state = makeState();
      const staple = scryfallCard('Poison-Tip Archer');
      const glacial = scryfallCard('Glacial Revelation');
      const beastWithin = scryfallCard('Beast Within', { cmc: 3 });
      roleMap['Beast Within'] = 'removal';
      // the staple is LAST in its category, so position alone would cut it
      state.categories.creatures = [glacial, staple];
      state.usedNames = new Set(['Glacial Revelation', 'Poison-Tip Archer']);
      state.currentRoleCounts = { ramp: 0, removal: 3, boardwipe: 0, cardDraw: 0 };
      pagePool(state, [
        ['Poison-Tip Archer', 49.8],
        ['Glacial Revelation', 0],
        ['Beast Within', 38.3],
      ]);
      const result = postGenFixupPhase(state, {
        roleTargets: { ramp: 0, removal: 8, boardwipe: 0, cardDraw: 0 },
        swapCandidates: undefined,
        scryfallCardMap: new Map([['Beast Within', beastWithin]]),
        repairAddedNames: new Set(),
      });
      expect(result.fixupRepairs[0]).toMatchObject({
        cut: 'Glacial Revelation',
        added: 'Beast Within',
      });
      expect(state.usedNames.has('Poison-Tip Archer')).toBe(true);
    });

    it('protects a must-include card', () => {
      const { state, rampReplacement } = makeProtectionState('Must Include Card', 'Unprotected G');
      state.context.customization.mustIncludeCards = ['Must Include Card'];
      expectProtectedCardSurvives(state, rampReplacement, 'Must Include Card', 'Unprotected G');
    });
  });

  // E563: a role below target takes a filler's slot (5a2), whatever the deficit.
  describe('filler upgrade for a role below target (5a2)', () => {
    function lathril(opts: { filler?: number; cardDraw?: number; beast?: number } = {}) {
      const state = makeState();
      const archer = scryfallCard('Poison-Tip Archer');
      const glacial = scryfallCard('Glacial Revelation');
      const beastWithin = scryfallCard('Beast Within', { cmc: 3 });
      roleMap['Beast Within'] = 'removal';
      roleMap['Glacial Revelation'] = 'cardDraw';
      roleMap['Poison-Tip Archer'] = null;
      state.categories.creatures = [archer];
      state.categories.cardDraw = [glacial];
      state.usedNames = new Set(['Glacial Revelation', 'Poison-Tip Archer']);
      state.currentRoleCounts = {
        ramp: 0,
        removal: 5,
        boardwipe: 0,
        cardDraw: opts.cardDraw ?? 12,
      };
      state.edhrecData = {
        cardlists: {
          allNonLand: [
            { name: 'Poison-Tip Archer', inclusion: 49.8 },
            { name: 'Glacial Revelation', inclusion: opts.filler ?? 0 },
            { name: 'Beast Within', inclusion: opts.beast ?? 38.3 },
          ],
        },
      } as unknown as GenerationState['edhrecData'];
      const result = postGenFixupPhase(state, {
        roleTargets: { ramp: 0, removal: 8, boardwipe: 0, cardDraw: 12 },
        swapCandidates: undefined,
        scryfallCardMap: new Map([['Beast Within', beastWithin]]),
        repairAddedNames: new Set(),
      });
      return { result, state };
    }

    it('swaps a 0% filler for the best missing removal at 5 of 8 (Lathril coll-partial50)', () => {
      const { result, state } = lathril();
      expect(result.fixupRepairs).toEqual([
        {
          cut: 'Glacial Revelation',
          added: 'Beast Within',
          reason: 'Swapped Glacial Revelation for Beast Within to close a removal gap.',
        },
      ]);
      expect(state.usedNames.has('Poison-Tip Archer')).toBe(true);
    });

    it('makes no swap when no card is on 5% or less (every card a real pick)', () => {
      expect(lathril({ filler: 30 }).result.fixupSwaps).toBe(0);
    });

    it('makes no swap when the incoming card is not played 20 points more', () => {
      expect(lathril({ beast: 15 }).result.fixupSwaps).toBe(0);
    });

    it('does not take a filler that is the last card of its own role at target', () => {
      expect(lathril({ cardDraw: 1 }).result.fixupSwaps).toBe(0);
    });
  });
  // E571: Lathril partial50 left the owned-share repair at 28 owned of 65, then
  // this pass cut three owned fillers (Glacial Revelation among them) for
  // unowned cards and the deck shipped at 25 of 65 (38.5%), under its 45%
  // floor. The user's price bar (2026-09-29): an unowned card takes an owned
  // card's slot only when clearly better, the bar rising with its price; at
  // 100% only a must-include breaks the share.
  describe('owned share in a partial build (E571)', () => {
    const PAGE: Array<[string, number]> = [
      ['Imperious Perfect', 79.5],
      ['Glacial Revelation', 0],
      ['Timberwatch Elf', 1],
      ['Beast Within', 38.3],
      ['Natural Order', 12.4],
      ["Assassin's Trophy", 48.4],
    ];
    const PRICE: Record<string, string> = {
      'Beast Within': '0.62',
      'Natural Order': '35.50',
      "Assassin's Trophy": '1.22',
    };
    const ROLE: Record<string, string | null> = {
      'Beast Within': 'removal',
      'Natural Order': 'removal',
      "Assassin's Trophy": 'removal',
      'Glacial Revelation': 'cardDraw',
    };

    function partial(opts: {
      percent?: number;
      removal?: number;
      owned: string[];
      deck: string[];
      pool: string[];
    }) {
      const state = makeState();
      state.cfg.collectionStrategy = 'partial';
      state.cfg.collectionOwnedPercent = opts.percent ?? 50;
      state.context.collectionNames = new Set(opts.owned);
      for (const [n, r] of Object.entries(ROLE)) roleMap[n] = r;
      roleMap['Imperious Perfect'] = null;
      roleMap['Timberwatch Elf'] = null;
      state.categories.creatures = opts.deck
        .filter((n) => n !== 'Glacial Revelation')
        .map((n) => scryfallCard(n));
      state.categories.cardDraw = opts.deck.includes('Glacial Revelation')
        ? [scryfallCard('Glacial Revelation')]
        : [];
      state.usedNames = new Set(opts.deck);
      state.currentRoleCounts = { ramp: 0, removal: opts.removal ?? 7, boardwipe: 0, cardDraw: 12 };
      state.edhrecData = {
        cardlists: { allNonLand: PAGE.map(([name, inclusion]) => ({ name, inclusion })) },
      } as unknown as GenerationState['edhrecData'];
      const run = () =>
        postGenFixupPhase(state, {
          roleTargets: { ramp: 0, removal: 8, boardwipe: 0, cardDraw: 12 },
          swapCandidates: undefined,
          scryfallCardMap: new Map(
            opts.pool.map((n) => [n, scryfallCard(n, { cmc: 3, prices: { usd: PRICE[n] } })])
          ),
          repairAddedNames: new Set(),
        });
      return { state, run };
    }

    it('lets a much more played, cheap unowned card take an owned filler (Beast Within, $0.62)', () => {
      const { state, run } = partial({
        owned: ['Glacial Revelation'],
        deck: ['Glacial Revelation', 'Imperious Perfect'],
        pool: ['Beast Within'],
      });
      expect(run().fixupRepairs).toMatchObject([
        { cut: 'Glacial Revelation', added: 'Beast Within', overOwned: 'better' },
      ]);
      expect(state.usedNames.has('Beast Within')).toBe(true);
    });

    it('refuses an expensive card that is not that much better (Natural Order, 12.4%, $35.50)', () => {
      const { state, run } = partial({
        owned: ['Glacial Revelation'],
        removal: 3,
        deck: ['Glacial Revelation', 'Imperious Perfect'],
        pool: ['Natural Order'],
      });
      expect(run().fixupSwaps).toBe(0);
      expect(state.usedNames.has('Glacial Revelation')).toBe(true);
    });

    it('cuts an unowned filler instead when the bar refuses the owned one', () => {
      const { state, run } = partial({
        owned: ['Glacial Revelation'],
        removal: 3,
        deck: ['Glacial Revelation', 'Imperious Perfect', 'Timberwatch Elf'],
        pool: ['Natural Order'],
      });
      expect(run().fixupRepairs).toMatchObject([
        { cut: 'Timberwatch Elf', added: 'Natural Order' },
      ]);
      expect(state.usedNames.has('Glacial Revelation')).toBe(true);
    });

    it('at 100% never gives an owned card up for an unowned one, however much better', () => {
      const { state, run } = partial({
        percent: 100,
        owned: ['Glacial Revelation', 'Imperious Perfect'],
        deck: ['Glacial Revelation', 'Imperious Perfect'],
        pool: ['Beast Within'],
      });
      expect(run().fixupSwaps).toBe(0);
      expect(state.usedNames.has('Glacial Revelation')).toBe(true);
    });

    it('takes an owned candidate of the role when the unowned one is not clearly better', () => {
      // Assassin's Trophy (48.4%) leads the owned Beast Within (38.3%) by 10, under its $1.22 bar of 2.
      // It is clearly better, so it wins; with Beast Within at 47% it would not be.
      const { state, run } = partial({
        owned: ['Glacial Revelation', 'Beast Within'],
        deck: ['Glacial Revelation', 'Imperious Perfect', 'Timberwatch Elf'],
        pool: ['Beast Within', "Assassin's Trophy"],
      });
      state.edhrecData!.cardlists.allNonLand.find((c) => c.name === 'Beast Within')!.inclusion = 47;
      expect(run().fixupRepairs).toMatchObject([{ added: 'Beast Within' }]);
    });

    it('takes the unowned candidate when it is clearly better than the owned one', () => {
      const { run } = partial({
        owned: ['Glacial Revelation', 'Beast Within'],
        deck: ['Glacial Revelation', 'Imperious Perfect', 'Timberwatch Elf'],
        pool: ['Beast Within', "Assassin's Trophy"],
      });
      expect(run().fixupRepairs).toMatchObject([{ added: "Assassin's Trophy" }]);
    });

    // Sythis partial50: Farewell (15.3%, $6.16) trails the price bar over the owned
    // Far Wanderings (0%) by a point, but Far Wanderings is ramp 17 of 13, surplus.
    // Refusing it left the deck over its ramp cap and the surplus phase then cut
    // Exploration (42%).
    it('trades an owned card of a role past its target for a needed role, bar or not', () => {
      const { state, run } = partial({
        owned: ['Far Wanderings'],
        deck: ['Far Wanderings', 'Imperious Perfect', 'Timberwatch Elf'],
        pool: ['Farewell'],
      });
      PAGE.push(['Far Wanderings', 0], ['Farewell', 15.3]);
      PRICE['Farewell'] = '6.16';
      roleMap['Farewell'] = 'boardwipe';
      roleMap['Far Wanderings'] = 'ramp';
      state.categories.ramp = [scryfallCard('Far Wanderings')];
      state.categories.creatures = state.categories.creatures.filter(
        (c) => c.name !== 'Far Wanderings'
      );
      state.currentRoleCounts = { ramp: 17, removal: 8, boardwipe: 1, cardDraw: 12 };
      state.edhrecData = {
        cardlists: { allNonLand: PAGE.map(([name, inclusion]) => ({ name, inclusion })) },
      } as unknown as GenerationState['edhrecData'];
      const result = postGenFixupPhase(state, {
        roleTargets: { ramp: 13, removal: 8, boardwipe: 2, cardDraw: 12 },
        swapCandidates: undefined,
        scryfallCardMap: new Map([
          ['Farewell', scryfallCard('Farewell', { prices: { usd: '6.16' } })],
        ]),
        repairAddedNames: new Set(),
      });
      void run;
      expect(result.fixupRepairs).toMatchObject([
        { cut: 'Far Wanderings', added: 'Farewell', overOwned: 'surplus' },
      ]);
    });

    // Lathril partial100: Mox Diamond is ramp 18 of 15, surplus, but at 100% only a
    // must-include breaks the share, so Beast Whisperer (72.5%, $9.03) does not take it.
    it('at 100% keeps an owned surplus card over an unowned one', () => {
      const { state, run } = partial({
        percent: 100,
        owned: ['Mox Diamond', 'Imperious Perfect'],
        deck: ['Mox Diamond', 'Imperious Perfect'],
        pool: ['Beast Within'],
      });
      roleMap['Mox Diamond'] = 'ramp';
      state.categories.ramp = [scryfallCard('Mox Diamond')];
      state.categories.creatures = state.categories.creatures.filter(
        (c) => c.name !== 'Mox Diamond'
      );
      state.currentRoleCounts = { ramp: 18, removal: 7, boardwipe: 0, cardDraw: 12 };
      expect(run().fixupSwaps).toBe(0);
      expect(state.usedNames.has('Mox Diamond')).toBe(true);
    });
  });
});

// E1141: a swap-in answers to the target bracket's ceilings like a pick does.
// The weekly run's Lotho bracket 1 deck got Opposition Agent here, for a card
// draw gap, with no Game Changer limit set. Card data is from that run's dump
// (Cyclonic Rift from invariant-cards.fixture.json).
describe('postGenFixupPhase and the target bracket', () => {
  const agent = scryfallCard('Opposition Agent', {
    cmc: 3,
    type_line: 'Creature — Human Rogue',
    color_identity: ['B'],
  });
  const plumb = scryfallCard('Plumb the Forbidden', {
    cmc: 2,
    type_line: 'Instant',
    color_identity: ['B'],
  });
  const rift = scryfallCard('Cyclonic Rift', { cmc: 2, type_line: 'Instant' });
  const flanker = scryfallCard("Kutzil's Flanker", { cmc: 3, type_line: 'Creature — Cat Warrior' });
  const gameChangers = ['Opposition Agent', 'Cyclonic Rift', 'Rhystic Study', 'Smothering Tithe'];

  function run(
    target: TargetBracket,
    pool: ScryfallCard[],
    { draw = 10, seated = [flanker], tinyLeaders = true } = {}
  ) {
    const state = makeState({ gameChangerNames: new Set(gameChangers) });
    state.context.customization.tinyLeaders = tinyLeaders;
    state.categories.creatures = [...seated];
    state.usedNames = new Set(seated.map((c) => c.name));
    roleMap['Opposition Agent'] = 'cardDraw';
    roleMap['Plumb the Forbidden'] = 'cardDraw';
    // Page order is priority order: the Game Changer outranks the other draw.
    state.edhrecData = {
      cardlists: { allNonLand: pool.map((c, i) => ({ name: c.name, inclusion: 90 - i * 30 })) },
    } as unknown as GenerationState['edhrecData'];
    const bracketGuard = new BracketGuard(bracketCeilings(target), state.gameChangerNames);
    const result = postGenFixupPhase(state, {
      roleTargets: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: draw },
      swapCandidates: undefined,
      scryfallCardMap: new Map(pool.map((c) => [c.name, { ...c }])),
      repairAddedNames: new Set(),
      bracketGuard,
    });
    return { state, bracketGuard, added: result.fixupRepairs.map((r) => r.added) };
  }

  it('closes a deep role gap with the next card when the best is over the ceiling', () => {
    expect(run(1, [agent, plumb], { draw: 2 }).added).toEqual(['Plumb the Forbidden']);
  });

  it('leaves a one-card role gap open rather than cross the ceiling', () => {
    roleMap['Sign in Blood'] = 'cardDraw';
    const seated = [flanker, scryfallCard('Sign in Blood', { type_line: 'Sorcery' })];
    const { state, added } = run(1, [agent], { draw: 2, seated });
    expect(added).toEqual([]);
    expect(state.usedNames.has('Opposition Agent')).toBe(false);
  });

  it('holds for the dead-curve-slot swap too', () => {
    expect(run(2, [rift], { draw: 0, tinyLeaders: false }).added).toEqual([]);
  });

  it('refuses a fourth Game Changer at bracket 3', () => {
    const seated = [flanker, ...gameChangers.slice(1).map((n) => scryfallCard(n))];
    expect(run(3, [agent], { draw: 1, seated }).added).toEqual([]);
  });

  it('counts a Game Changer it may seat, so later phases see it', () => {
    const { state, bracketGuard, added } = run(3, [agent], { draw: 1 });
    expect(added).toEqual(['Opposition Agent']);
    expect(state.gameChangerCount.value).toBe(1);
    expect(state.categories.creatures.find((c) => c.name === agent.name)?.isGameChanger).toBe(true);
    bracketGuard.record('Rhystic Study');
    bracketGuard.record('Smothering Tithe');
    expect(bracketGuard.exceedsCeiling('Cyclonic Rift')).toBe(true);
  });
});
