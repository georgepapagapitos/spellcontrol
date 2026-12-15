import { describe, it, expect, vi } from 'vitest';
import type { ScryfallCard, EDHRECCombo } from '@/deck-builder/types';

// Stub tagger — tests don't need real role lookups
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardDrawSubtype: () => null,
  getCardRole: () => null,
  isExtraTurn: () => false,
}));

// Stub categorize — stampRoleSubtypes is a no-op in tests; routeCardByType
// keeps its real land-then-role-then-synergy routing.
vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return {
    ...actual,
    stampRoleSubtypes: () => {},
  };
});

import { applyComboFloor, bracketAllowsCombos } from './phaseApplyComboFloor';
import { BudgetTracker } from '../budgetTracker';
import type { GenerationState } from './state';

// ── helpers ──────────────────────────────────────────────────────────────────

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

function edhrec2CardCombo(id: string, cardNames: [string, string], deckCount = 500): EDHRECCombo {
  return {
    comboId: id,
    cards: [
      { name: cardNames[0], id: cardNames[0] },
      { name: cardNames[1], id: cardNames[1] },
    ],
    results: ['Win the game'],
    deckCount,
    rank: 1,
    bracket: 3,
    bracketTag: 'S',
    prereqCount: 0,
    cardCount: 2,
    href: null,
  };
}

function makeState(overrides: Partial<GenerationState> = {}): GenerationState {
  const commander = scryfallCard('Ur-Dragon');
  return {
    context: {
      commander,
      partnerCommander: null,
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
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
      collectionStrategy: 'partial',
      collectionOwnedPercent: 75,
      comboCountSetting: 0,
      selectedThemesWithSlugs: [],
    },
    usedNames: new Set<string>(['Ur-Dragon']),
    bannedCards: new Set<string>(),
    categories: {
      lands: [],
      ramp: [scryfallCard('Sol Ring'), scryfallCard('Arcane Signet')],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [scryfallCard('Filler Creature A'), scryfallCard('Filler Creature B')],
      synergy: [],
      utility: [],
    },
    currentCurveCounts: {},
    currentRoleCounts: { ramp: 2, removal: 0, boardwipe: 0, cardDraw: 0 },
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
    gameChangerNames: new Set(),
    combos: [],
    edhrecData: null,
    dataSource: 'scryfall',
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

// ── bracketAllowsCombos ───────────────────────────────────────────────────────

describe('bracketAllowsCombos', () => {
  it('allows combos when no bracket is set', () => {
    expect(bracketAllowsCombos(undefined)).toBe(true);
    expect(bracketAllowsCombos('all')).toBe(true);
  });

  // E1153: Brackets 1 to 3 allow no two-card combos (was 1 and 2), so the
  // two-card floor seeds nothing below Bracket 4.
  it('blocks two-card combos at brackets 1 to 3', () => {
    expect(bracketAllowsCombos(1)).toBe(false);
    expect(bracketAllowsCombos(2)).toBe(false);
    expect(bracketAllowsCombos(3)).toBe(false);
  });

  it('allows combos at bracket 4 and above', () => {
    expect(bracketAllowsCombos(4)).toBe(true);
    expect(bracketAllowsCombos(5)).toBe(true);
  });
});

// ── applyComboFloor ───────────────────────────────────────────────────────────

describe('applyComboFloor', () => {
  it('does nothing when comboCountSetting > 0 (user requested combos — audit handles it)', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.cfg.comboCountSetting = 1;
    const missingCard = scryfallCard('Gravecrawler');
    // Phyrexian Altar is already "in deck" via usedNames
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', missingCard]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
  });

  it("seeds no combo when the player picked 'None' (comboCount 0), however empty the deck is of them", () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ["Thassa's Oracle", 'Demonic Consultation'], 900)],
    });
    state.usedNames.add('Demonic Consultation');
    state.categories.creatures.push(scryfallCard('Demonic Consultation'));
    const run = () =>
      applyComboFloor(state, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([["Thassa's Oracle", scryfallCard("Thassa's Oracle")]]),
        mustIncludeNames: new Set(),
        targetBracket: undefined,
      });

    state.context.customization = { comboCount: 0 } as typeof state.context.customization;
    expect(run().seeded).toBe(false);
    expect(state.usedNames.has("Thassa's Oracle")).toBe(false);

    // The same deck with the setting never set still seeds (the floor's own contract).
    state.context.customization = {} as typeof state.context.customization;
    expect(run().seeded).toBe(true);
  });

  it('seeds no combo whose missing piece is over the salt cap', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ["Thassa's Oracle", 'Demonic Consultation'], 900)],
    });
    state.usedNames.add('Demonic Consultation');
    state.categories.creatures.push(scryfallCard('Demonic Consultation'));
    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([["Thassa's Oracle", scryfallCard("Thassa's Oracle")]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
      isSaltBlocked: (name) => name === "Thassa's Oracle",
    });
    expect(result.seeded).toBe(false);
  });

  // E1153: Bracket 3 too, since it allows no two-card combo.
  it('does nothing when target bracket is 1, 2 or 3', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    for (const bracket of [1, 2, 3] as const) {
      const result = applyComboFloor(state, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([['Gravecrawler', scryfallCard('Gravecrawler')]]),
        mustIncludeNames: new Set(),
        targetBracket: bracket,
      });
      expect(result.seeded).toBe(false);
    }
  });

  it('does nothing when the deck already has a complete 2-card combo', () => {
    const state = makeState();
    const alreadyComplete = {
      comboId: 'existing',
      cards: ['Ur-Dragon', 'Sol Ring'],
      results: ['Win'],
      isComplete: true,
      missingCards: [],
      deckCount: 100,
      bracket: 3,
      bracketTag: 'S',
      cardCount: 2,
    };

    const result = applyComboFloor(state, {
      detectedCombos: [alreadyComplete],
      scryfallCardMap: new Map(),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
    expect(result.detectedCombos).toEqual([alreadyComplete]);
  });

  it('seeds the missing piece of the best available 2-card combo', () => {
    const missingCard = scryfallCard('Gravecrawler');
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
    });
    // One piece is already in the deck
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    const totalCardsBefore = Object.values(state.categories).flat().length;

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', missingCard]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(true);
    // Missing piece was added
    expect(state.usedNames.has('Gravecrawler')).toBe(true);
    // One filler was evicted — total card count stays the same (1-for-1 swap)
    expect(Object.values(state.categories).flat().length).toBe(totalCardsBefore);
    // The combo's EXISTING partner piece must never be the card we evict —
    // doing so would defeat the very combo we're seeding.
    expect(state.usedNames.has('Phyrexian Altar')).toBe(true);
    expect(state.categories.creatures.some((c) => c.name === 'Phyrexian Altar')).toBe(true);
    // A filler creature was the one evicted, not the combo piece.
    expect(state.categories.creatures.some((c) => c.name === 'Filler Creature B')).toBe(false);
    // Detected combos updated with the seeded entry
    const seeded = result.detectedCombos?.find((dc) => dc.comboId === 'c1');
    expect(seeded?.isComplete).toBe(true);
    expect(seeded?.missingCards).toHaveLength(0);
    // S2: the swap is disclosed in the same {cut, added, reason} shape every
    // sibling swap phase uses, so it can render next to coherenceRepairs and
    // drive per-card provenance — nothing moves silently.
    expect(result.repair).toEqual({
      cut: 'Filler Creature B',
      added: 'Gravecrawler',
      reason: expect.stringContaining('Gravecrawler'),
      kind: 'comboAdd',
    });
  });

  it('returns repair: null when nothing was seeded', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.bannedCards.add('Gravecrawler');

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', scryfallCard('Gravecrawler')]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
    expect(result.repair).toBeNull();
  });

  it('prefers the combo with the highest deckCount when multiple qualify', () => {
    const popularCombo = edhrec2CardCombo('popular', ['Altar', 'Gravecrawler'], 1000);
    const rareCombo = edhrec2CardCombo('rare', ['Niche Card', 'Gravecrawler'], 50);
    const state = makeState({ combos: [rareCombo, popularCombo] }); // rare listed first
    // Gravecrawler in deck; both combos need their other piece
    state.usedNames.add('Gravecrawler');
    state.categories.creatures.push(scryfallCard('Gravecrawler'));

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([
        ['Altar', scryfallCard('Altar')],
        ['Niche Card', scryfallCard('Niche Card')],
      ]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(true);
    // The popular combo's missing piece (Altar) should be added
    expect(state.usedNames.has('Altar')).toBe(true);
    expect(state.usedNames.has('Niche Card')).toBe(false);
  });

  it('seeds a combo whose missing piece another take demoted only after every other (E1116)', () => {
    const popularCombo = edhrec2CardCombo('popular', ['Altar', 'Gravecrawler'], 1000);
    const rareCombo = edhrec2CardCombo('rare', ['Niche Card', 'Gravecrawler'], 50);
    const state = makeState({ combos: [popularCombo, rareCombo] });
    state.usedNames.add('Gravecrawler');
    state.categories.creatures.push(scryfallCard('Gravecrawler'));
    state.takeDemoted = new Set(['Altar']);
    const cardMap = new Map([
      ['Altar', scryfallCard('Altar')],
      ['Niche Card', scryfallCard('Niche Card')],
    ]);
    const ctx = {
      detectedCombos: undefined,
      scryfallCardMap: cardMap,
      mustIncludeNames: new Set<string>(),
      targetBracket: undefined,
    };

    const result = applyComboFloor(state, ctx);
    expect(state.usedNames.has('Niche Card')).toBe(true);
    expect(state.usedNames.has('Altar')).toBe(false);
    // The line names the combo it completes, never a setting or a ban.
    expect(result.repair?.reason).toBe(
      'Completes the Niche Card + Gravecrawler combo: Win the game'
    );

    // With only the demoted piece's combo left, it is still a last resort, not a ban.
    const alone = makeState({ combos: [popularCombo] });
    alone.usedNames.add('Gravecrawler');
    alone.categories.creatures.push(scryfallCard('Gravecrawler'));
    alone.takeDemoted = new Set(['Altar']);
    expect(applyComboFloor(alone, ctx).repair?.added).toBe('Altar');
  });

  it('does nothing when the missing card is not in scryfallCardMap', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map(), // Gravecrawler not in map
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
  });

  it('skips combos where the missing card is banned', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));
    state.bannedCards.add('Gravecrawler');

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', scryfallCard('Gravecrawler')]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
  });

  // Defect A1 sibling fix (iter-6 Slice B follow-up): same shape as the Combo
  // Integrity Audit's fitsColorIdentity gap — a combo's missing piece must
  // never be added just because it's the sole missing card, if it's outside
  // the commander's color identity.
  it('never seeds a color-identity-illegal combo piece, even as the sole missing card', () => {
    const offColor = scryfallCard('Off-Color Bomb', { color_identity: ['U'] });
    const state = makeState({
      context: {
        commander: scryfallCard('Mono-G Commander'),
        partnerCommander: null,
        colorIdentity: ['G'], // mono-green — 'U' is illegal
        customization: {} as GenerationState['context']['customization'],
      },
      combos: [edhrec2CardCombo('c1', ['Off-Color Bomb', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Off-Color Bomb', offColor]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
    expect(state.usedNames.has('Off-Color Bomb')).toBe(false);
  });

  // E-arena-leak: combo pieces come from state.combos (EDHREC data), not
  // cardPicking.ts's pre-filtered pool — the user's rarity/Arena/legality
  // caps need an explicit gate here or a capped build can seed an over-cap
  // combo piece. CMC is deliberately NOT gated here — combo completion is
  // CMC-unconstrained even under Tiny Leaders (mirrors the Combo Integrity
  // Audit's golden-test-proven exemption).
  it('skips a combo piece that exceeds the user rarity/Arena caps', () => {
    const rarityCase = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
    });
    rarityCase.cfg.maxRarity = 'common';
    rarityCase.usedNames.add('Phyrexian Altar');
    rarityCase.categories.creatures.push(scryfallCard('Phyrexian Altar'));
    const rareMissing = scryfallCard('Gravecrawler', { rarity: 'rare' });
    expect(
      applyComboFloor(rarityCase, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([['Gravecrawler', rareMissing]]),
        mustIncludeNames: new Set(),
        targetBracket: undefined,
      }).seeded
    ).toBe(false);

    const arenaCase = makeState({
      combos: [edhrec2CardCombo('c2', ['Gravecrawler', 'Phyrexian Altar'], 900)],
    });
    arenaCase.cfg.arenaOnly = true;
    arenaCase.usedNames.add('Phyrexian Altar');
    arenaCase.categories.creatures.push(scryfallCard('Phyrexian Altar'));
    const offArenaMissing = scryfallCard('Gravecrawler', { games: ['paper'] });
    expect(
      applyComboFloor(arenaCase, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([['Gravecrawler', offArenaMissing]]),
        mustIncludeNames: new Set(),
        targetBracket: undefined,
      }).seeded
    ).toBe(false);
  });

  // Tiny Leaders is a FORMAT rule (every nonland card must be cmc <= 3), not
  // a soft preference — a combo piece gets no CMC exemption.
  it('gates combo completion on CMC under Tiny Leaders (a combo piece is not exempt)', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
    });
    state.cfg.maxCmc = 1;
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));
    const highCmcMissing = scryfallCard('Gravecrawler', { cmc: 4 });
    expect(
      applyComboFloor(state, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([['Gravecrawler', highCmcMissing]]),
        mustIncludeNames: new Set(),
        targetBracket: undefined,
      }).seeded
    ).toBe(false);
  });

  it('does nothing when there are no evictable cards', () => {
    const missingCard = scryfallCard('Gravecrawler');
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));
    // Protect everything
    state.categories.ramp = [];
    state.categories.creatures = state.categories.creatures.map((c) => {
      state.comboCardNames.add(c.name);
      return c;
    });
    const mustIncludeNames = new Set(['filler creature a', 'filler creature b', 'phyrexian altar']);

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', missingCard]]),
      mustIncludeNames,
      targetBracket: undefined,
    });

    expect(result.seeded).toBe(false);
  });

  it('never evicts a staple rock to seed a combo piece (E537, Sythis lost Arcane Signet)', () => {
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'])],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures = [scryfallCard('Phyrexian Altar')];
    state.comboCardNames.add('Phyrexian Altar');
    // Sol Ring and Arcane Signet are the only other nonland cards.
    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', scryfallCard('Gravecrawler')]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });
    expect(result.seeded).toBe(false);
    expect(state.categories.ramp.map((c) => c.name)).toEqual(['Sol Ring', 'Arcane Signet']);
  });

  // ── budget gate (Cluster D) ──────────────────────────────────────────────
  it('does not exceed the budget: no-budget run stays unchanged', () => {
    const missingCard = scryfallCard('Gravecrawler', { prices: { usd: '9999.00' } });
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
    });
    state.usedNames.add('Phyrexian Altar');
    state.categories.creatures.push(scryfallCard('Phyrexian Altar'));

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Gravecrawler', missingCard]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
      // no budgetTracker / maxCardPrice passed — same as every test above
    });

    expect(result.seeded).toBe(true);
    expect(result.budgetSkipped).toBe(0);
  });

  it('skips a combo piece that would exceed the budget cap and seeds the cheaper alternative instead', () => {
    const expensivePiece = scryfallCard('Phyrexian Altar', { prices: { usd: '50.00' } });
    const cheapPiece = scryfallCard('Niche Card', { prices: { usd: '1.00' } });
    // Higher deckCount (more popular) but unaffordable — must be skipped in favor
    // of the lower-deckCount but affordable combo.
    const expensiveCombo = edhrec2CardCombo('expensive', ['Gravecrawler', 'Phyrexian Altar'], 900);
    const cheapCombo = edhrec2CardCombo('cheap', ['Gravecrawler', 'Niche Card'], 50);
    const state = makeState({ combos: [expensiveCombo, cheapCombo] });
    state.usedNames.add('Gravecrawler');
    state.categories.creatures.push(scryfallCard('Gravecrawler'));

    // avg = 100/100 = 1, avg*8 = 8, 15% of 100 = 15 -> effective cap = 8
    const budgetTracker = new BudgetTracker(100, 100);

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([
        ['Phyrexian Altar', expensivePiece],
        ['Niche Card', cheapPiece],
      ]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
      budgetTracker,
      maxCardPrice: null,
      currency: 'USD',
      ignoreOwnedBudget: false,
    });

    expect(result.seeded).toBe(true);
    expect(result.budgetSkipped).toBe(1);
    expect(state.usedNames.has('Niche Card')).toBe(true);
    expect(state.usedNames.has('Phyrexian Altar')).toBe(false);
  });

  it.each([
    [100, false],
    [20000, true],
  ])(
    'in a take under a $%i budget, seeds the piece only if the deck still fits (E1116)',
    (budget, seeds) => {
      const state = makeState({
        combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
      });
      state.context.customization = { tempDemotedCards: ['Old Pick'] } as never;
      state.cfg.deckBudget = budget;
      state.usedNames.add('Phyrexian Altar');
      state.categories.creatures.push(scryfallCard('Phyrexian Altar'));
      const result = applyComboFloor(state, {
        detectedCombos: undefined,
        scryfallCardMap: new Map([
          ['Gravecrawler', scryfallCard('Gravecrawler', { prices: { usd: '9999.00' } })],
        ]),
        mustIncludeNames: new Set(),
        targetBracket: undefined,
      });
      expect(result.seeded).toBe(seeds);
      expect(result.budgetSkipped).toBe(seeds ? 0 : 1);
      expect(state.usedNames.has('Gravecrawler')).toBe(seeds);
    }
  );

  it('in a take, a combo that does not fit the budget gives way to the next one that does (E1116)', () => {
    // The best combo's missing piece is $56 (Phyrexian Altar), past a $50 budget;
    // the next one's is $2.
    const state = makeState({
      combos: [
        edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900),
        edhrec2CardCombo('c2', ['Gravecrawler', 'Carrion Feeder'], 400),
      ],
    });
    state.context.customization = { tempDemotedCards: ['Old Pick'] } as never;
    state.cfg.deckBudget = 50;
    state.usedNames.add('Gravecrawler');
    state.categories.creatures.push(scryfallCard('Gravecrawler', { prices: { usd: '0.50' } }));
    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([
        ['Phyrexian Altar', scryfallCard('Phyrexian Altar', { prices: { usd: '56.11' } })],
        ['Carrion Feeder', scryfallCard('Carrion Feeder', { prices: { usd: '2.00' } })],
      ]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
    });
    expect(result.seeded).toBe(true);
    expect(result.budgetSkipped).toBe(1);
    expect(result.repair?.added).toBe('Carrion Feeder');
    expect(state.usedNames.has('Phyrexian Altar')).toBe(false);
  });

  it('owned cards are exempt from the budget cap even when over price', () => {
    const ownedExpensive = scryfallCard('Phyrexian Altar', { prices: { usd: '50.00' } });
    const state = makeState({
      combos: [edhrec2CardCombo('c1', ['Gravecrawler', 'Phyrexian Altar'], 900)],
      context: {
        commander: scryfallCard('Ur-Dragon'),
        partnerCommander: null,
        colorIdentity: ['W', 'U', 'B', 'R', 'G'],
        customization: {} as GenerationState['context']['customization'],
        collectionNames: new Set(['Phyrexian Altar']),
      },
    });
    state.usedNames.add('Gravecrawler');
    state.categories.creatures.push(scryfallCard('Gravecrawler'));

    const budgetTracker = new BudgetTracker(1, 1); // effective cap far below $50

    const result = applyComboFloor(state, {
      detectedCombos: undefined,
      scryfallCardMap: new Map([['Phyrexian Altar', ownedExpensive]]),
      mustIncludeNames: new Set(),
      targetBracket: undefined,
      budgetTracker,
      maxCardPrice: null,
      currency: 'USD',
      ignoreOwnedBudget: true,
    });

    expect(result.seeded).toBe(true);
    expect(result.budgetSkipped).toBe(0);
    expect(state.usedNames.has('Phyrexian Altar')).toBe(true);
  });
});
