import { describe, it, expect, vi } from 'vitest';
import type { CoherenceRepair, EDHRECCard, ScryfallCard } from '@/deck-builder/types';

// Tagger reads bundled JSON keyed by card name; keep roles and floors silent so
// every signal under test comes from gameChangerNames.
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardDrawSubtype: () => null,
  hasTag: vi.fn(() => false),
  isMassLandDenial: vi.fn(() => false),
  isExtraTurn: vi.fn(() => false),
  getCardRole: vi.fn(() => null),
  validateCardRole: vi.fn(() => null),
  readsAsProtection: vi.fn(() => false),
  isFreeInteraction: vi.fn(() => false),
}));
vi.mock('../categorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../categorize')>();
  return { ...actual, stampRoleSubtypes: () => {} };
});

import { finishesCombo, revertBrokenComboAdds, revertPriceAllows } from './comboAddRevert';
import type { GenerationState } from './state';

function card(name: string, usd = 1, overrides: Partial<ScryfallCard> = {}): ScryfallCard {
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
    prices: { usd: String(usd) },
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

const pooled = (name: string, inclusion: number): EDHRECCard => ({
  name,
  sanitized: name,
  primary_type: 'Artifact',
  inclusion,
  num_decks: 1000,
});

/** A deck holding the combo add "Piece", which the combo audit swapped in for "Original". */
function makeState(overrides: Partial<GenerationState['cfg']> = {}): GenerationState {
  const piece = card('Piece', 17);
  return {
    context: {
      commander: card('Test Commander'),
      partnerCommander: null,
      colorIdentity: [],
      customization: {} as GenerationState['context']['customization'],
    },
    cfg: {
      format: 99,
      maxCardPrice: null,
      targetBracket: undefined,
      maxRarity: null,
      maxCmc: null,
      arenaOnly: false,
      scryfallQuery: '',
      maxGameChangers: Infinity,
      deckBudget: null,
      currency: 'USD',
      ignoreOwnedBudget: false,
      ignoreOwnedRarity: false,
      collectionStrategy: 'full',
      collectionOwnedPercent: 75,
      comboCountSetting: 1,
      selectedThemesWithSlugs: [],
      ...overrides,
    } as GenerationState['cfg'],
    usedNames: new Set(['Piece', 'Spell A']),
    bannedCards: new Set(['Original']),
    categories: {
      lands: [card('Island', 0, { type_line: 'Basic Land — Island' })],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [piece, card('Spell A')],
      utility: [],
    },
    currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
    comboCardNames: new Set(['Piece', 'Partner']),
    gameChangerCount: { value: 0 },
    gameChangerNames: new Set(['Power Filler']),
    combos: [
      { cards: [{ name: 'Piece' }, { name: 'Partner' }], deckCount: 10 },
    ] as unknown as GenerationState['combos'],
    edhrecData: {
      cardlists: {
        allNonLand: [pooled('Power Filler', 90), pooled('Plain Filler', 40), pooled('Pricey', 80)],
      },
    } as unknown as GenerationState['edhrecData'],
  } as unknown as GenerationState;
}

const cardMap = (...extra: ScryfallCard[]) =>
  new Map(
    [
      card('Original', 2),
      card('Power Filler', 1),
      card('Plain Filler', 1),
      card('Pricey', 40),
      ...extra,
    ].map((c) => [c.name, c])
  );

const comboAdd = (): CoherenceRepair => ({
  cut: 'Original',
  added: 'Piece',
  kind: 'comboAdd',
  reason: 'Swapped Original for Piece: completes 1 more combo.',
});

const names = (state: GenerationState) =>
  Object.values(state.categories)
    .flat()
    .map((c) => c.name);

describe('revertPriceAllows (E1145)', () => {
  it('under a deck budget, takes a card no dearer than the one leaving', () => {
    const state = makeState({ deckBudget: 100 });
    expect(revertPriceAllows(state, card('Cheap', 2), card('Leaving', 2))).toBe(true);
    expect(revertPriceAllows(state, card('Dear', 3), card('Leaving', 2))).toBe(false);
  });

  it('with no deck budget, any price under the ceiling passes', () => {
    expect(revertPriceAllows(makeState(), card('Dear', 30), card('Leaving', 2))).toBe(true);
    const capped = makeState({ maxCardPrice: 5 });
    expect(revertPriceAllows(capped, card('Dear', 30), card('Leaving', 2))).toBe(false);
  });

  it('an owned card the budget exempts passes both', () => {
    const state = makeState({ deckBudget: 100, maxCardPrice: 5, ignoreOwnedBudget: true });
    state.context.collectionNames = new Set(['Owned']);
    expect(revertPriceAllows(state, card('Owned', 30), card('Leaving', 2))).toBe(true);
  });
});

describe('finishesCombo (E1145)', () => {
  it('never blocks with no bracket target', () => {
    expect(finishesCombo(makeState(), 'Partner', new Set(['Piece']))).toBe(false);
  });

  it('under a target, blocks the card whose combo the deck holds the rest of', () => {
    const state = makeState({ targetBracket: 2 });
    expect(finishesCombo(state, 'Partner', new Set(['Piece']))).toBe(true);
    expect(finishesCombo(state, 'Partner', new Set())).toBe(false);
    expect(finishesCombo(state, 'Unrelated', new Set(['Piece']))).toBe(false);
  });
});

describe('revertBrokenComboAdds (E1145)', () => {
  it('puts the replaced card back and records it as kept, not as a swap', () => {
    const state = makeState();
    const repairs = [comboAdd()];
    const out = revertBrokenComboAdds(state, {
      repairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
    });
    expect(out).toEqual(['Piece']);
    expect(names(state)).toContain('Original');
    expect(names(state)).not.toContain('Piece');
    expect(repairs[0]).toMatchObject({ cut: 'Piece', added: 'Original', kind: 'comboKept' });
    expect(repairs[0].reason).toMatch(/^Kept Original: Piece came in for Original as a combo/);
  });

  it('records the net swap when a filler takes the slot, and skips a power-signal filler under a target', () => {
    // Under Bracket 2 the replaced card would finish nothing, but it is a Game
    // Changer here, so it can't come back; the most-played filler is a Game
    // Changer too, so the next one takes the slot.
    const state = makeState({ targetBracket: 2, deckBudget: 100 });
    state.gameChangerNames.add('Original');
    const repairs = [comboAdd()];
    revertBrokenComboAdds(state, {
      repairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
    });
    expect(names(state)).toContain('Plain Filler');
    expect(names(state)).not.toContain('Power Filler');
    expect(repairs[0]).toMatchObject({
      cut: 'Original',
      added: 'Plain Filler',
      kind: 'comboDropped',
    });
    expect(repairs[0].reason).toBe(
      'Swapped Original for Plain Filler: Piece came in for Original as a combo piece, and later steps left it no combo to finish, so Plain Filler took its slot.'
    );
  });

  it('takes no filler cardAllowed refuses', () => {
    const state = makeState({ deckBudget: 100 });
    const repairs = [comboAdd()];
    revertBrokenComboAdds(state, {
      repairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
      cardAllowed: (c) => c.name !== 'Original' && c.name !== 'Power Filler',
    });
    expect(repairs[0]).toMatchObject({ added: 'Plain Filler', kind: 'comboDropped' });
  });

  it('keeps the piece and discloses it when no card fits the slot', () => {
    const state = makeState({ deckBudget: 100 });
    const repairs = [comboAdd()];
    revertBrokenComboAdds(state, {
      repairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
      cardAllowed: () => false,
    });
    expect(names(state)).toContain('Piece');
    expect(repairs[0]).toMatchObject({ cut: 'Original', added: 'Piece', kind: 'comboResidual' });
    expect(repairs[0].reason).toMatch(/no card that fits could take its slot\.$/);
  });

  it('never touches a must-include, and leaves a piece in a whole combo', () => {
    const locked = makeState();
    locked.categories.synergy[0].isMustInclude = true;
    const lockedRepairs = [comboAdd()];
    revertBrokenComboAdds(locked, {
      repairs: lockedRepairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
    });
    expect(lockedRepairs[0].kind).toBe('comboAdd');

    const whole = makeState();
    whole.categories.creatures.push(card('Partner'));
    const wholeRepairs = [comboAdd()];
    revertBrokenComboAdds(whole, {
      repairs: wholeRepairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
    });
    expect(wholeRepairs[0].kind).toBe('comboAdd');
  });

  it('a piece routed into the lands takes only a land back, else it is disclosed', () => {
    const state = makeState();
    const piece = state.categories.synergy.shift()!;
    state.categories.lands.push(piece);
    const repairs = [comboAdd()];
    revertBrokenComboAdds(state, {
      repairs,
      detectedCombos: undefined,
      scryfallCardMap: cardMap(),
      budgetTracker: null,
    });
    expect(state.categories.lands.map((c) => c.name)).toContain('Piece');
    expect(repairs[0].kind).toBe('comboResidual');
  });
});
