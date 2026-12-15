import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DetectedCombo, EDHRECCard, ScryfallCard } from '@/deck-builder/types';

// Roles and card-draw subtypes (a tutor, say) by name, set per test: they come from
// the tagger's data. Protection and free interaction read oracle text, so they run
// as they do in a build.
const ROLE = new Map<string, string>();
const SUBTYPE = new Map<string, string>();
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  getCardDrawSubtype: (name: string) => SUBTYPE.get(name) ?? null,
  getCardRole: (name: string) => ROLE.get(name) ?? null,
  validateCardRole: (card: { name: string }) => ROLE.get(card.name) ?? null,
  hasTag: () => false,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
}));
// The role a cut counts under is the real countedRoleOf (commanderDeckAnalysis.ts),
// which reads the front face and the tagger's role above (E1135: a stand-in for it
// read a card with no card_faces differently).
vi.mock('../categorize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../categorize')>()),
  stampRoleSubtypes: () => {},
}));

import { chooseSeeds, seedCompletionPhase } from './phaseSeedCompletion';
import { finalComboList } from './phaseDetectCombos';
import { saltedPool } from './saltPool';
import type { EDHRECCombo, EDHRECCommanderData } from '@/deck-builder/types';
import { BudgetTracker } from '../budgetTracker';
import { BracketGuard, bracketCeilings, ceilingsAreOpen } from '../bracketGuard';
import { estimateBracket } from '../bracketEstimator';
import { calculateStats } from '../deckStats';
import type { GenerationState } from './state';

/** A card as Scryfall records it (type line, mana cost, oracle text verbatim). */
const real = (
  name: string,
  mana_cost: string,
  cmc: number,
  type_line: string,
  oracle_text: string
): ScryfallCard => card(name, { mana_cost, cmc, type_line, oracle_text });
const THASSAS_ORACLE = () =>
  real(
    "Thassa's Oracle",
    '{U}{U}',
    2,
    'Creature — Merfolk Wizard',
    'When this creature enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom of your library in a random order. If X is greater than or equal to the number of cards in your library, you win the game. (Each {U} in the mana costs of permanents you control counts toward your devotion to blue.)'
  );
const DOOMSDAY = () =>
  real(
    'Doomsday',
    '{B}{B}{B}',
    3,
    'Sorcery',
    'Search your library and graveyard for five cards and exile the rest. Put the chosen cards on top of your library in any order. You lose half your life, rounded up.'
  );
const DEMONIC_TUTOR = () =>
  real(
    'Demonic Tutor',
    '{1}{B}',
    2,
    'Sorcery',
    'Search your library for a card, put that card into your hand, then shuffle.'
  );
const ROAMING_THRONE = () =>
  real(
    'Roaming Throne',
    '{4}',
    4,
    'Artifact Creature — Golem',
    'Ward {2}\nAs this creature enters, choose a creature type.\nThis creature is the chosen type in addition to its other types.\nIf a triggered ability of another creature you control of the chosen type triggers, it triggers an additional time.'
  );
const IMPERIAL_SEAL = () =>
  real(
    'Imperial Seal',
    '{B}',
    1,
    'Sorcery',
    'Search your library for a card, then shuffle and put that card on top. You lose 2 life.'
  );
const INGENIOUS_PRODIGY = () =>
  real(
    'Ingenious Prodigy',
    '{X}{U}',
    1,
    'Creature — Human Wizard',
    "Skulk (This creature can't be blocked by creatures with greater power.)\nThis creature enters with X +1/+1 counters on it.\nAt the beginning of your upkeep, if this creature has one or more +1/+1 counters on it, you may remove a +1/+1 counter from it. If you do, draw a card."
  );
// Yuriko, the Tiger's Shadow's page as the 2026-11-29 stress panel read it
// (yuriko-the-tiger-s-shadow-combo2, "A few extra"): card draw sat at 23 against a
// target of 19, and Doomsday + Thassa's Oracle was a seed. Rates and synergy are the
// page's; none of these is on its top cards, high-synergy or Game Changer lists
// (each sits only in its type list), so the page singles none of them out.
const YURIKO: Record<string, Partial<EDHRECCard>> = {
  "Thassa's Oracle": { inclusion: 27.61, synergy: 0.2062, isThemeSynergyCard: false },
  'Demonic Tutor': { inclusion: 32.41, synergy: 0.1421, isThemeSynergyCard: false },
  'Roaming Throne': { inclusion: 29.1, synergy: 0.1684, isThemeSynergyCard: false },
  Ponder: { inclusion: 45.66, synergy: 0.2936, isThemeSynergyCard: false },
  Doomsday: { inclusion: 13.47, synergy: 0.1145, isThemeSynergyCard: false },
  'Imperial Seal': { inclusion: 21.28, synergy: 0.1612, isThemeSynergyCard: false },
  'Ingenious Prodigy': { inclusion: 22.66, synergy: 0.199, isThemeSynergyCard: false },
};
const PONDER = () =>
  real(
    'Ponder',
    '{U}',
    1,
    'Sorcery',
    'Look at the top three cards of your library, then put them back in any order. You may shuffle.\nDraw a card.'
  );
// Sythis, Harvest's Hand's page as the 2026-12-05 panel read it (sythis base, "A few
// extra"): ramp sat two over target and removal one over when the completion seated
// Cleric Class (+ Walking Ballista) and Devoted Druid + Swift Reconfiguration. None
// of these is on a top-cards, high-synergy or Game Changer list.
const SYTHIS: Record<string, Partial<EDHRECCard>> = {
  'Walking Ballista': { inclusion: 22.46, synergy: 0.1652, isThemeSynergyCard: false },
  'Thought Vessel': { inclusion: 21.51, synergy: 0.1316, isThemeSynergyCard: false },
  'Birds of Paradise': { inclusion: 23.06, synergy: -0.026, isThemeSynergyCard: false },
  'Beast Within': { inclusion: 23.88, synergy: -0.125, isThemeSynergyCard: false },
  'Grasp of Fate': { inclusion: 48.32, synergy: 0.4119, isThemeSynergyCard: false },
  Replenish: { inclusion: 17.93, synergy: 0.161, isThemeSynergyCard: false },
  'Starfield of Nyx': { inclusion: 17.72, synergy: 0.152, isThemeSynergyCard: false },
  'Ondu Spiritdancer': { inclusion: 15.36, synergy: 0.116, isThemeSynergyCard: false },
  'Cleric Class': { inclusion: 14.16, synergy: 0.075, isThemeSynergyCard: false },
  'Devoted Druid': { inclusion: 10.18, synergy: 0.076, isThemeSynergyCard: false },
  'Swift Reconfiguration': { inclusion: 13.12, synergy: 0.116, isThemeSynergyCard: false },
};
const SYTHIS_CARDS = {
  'Walking Ballista': [
    '{X}{X}',
    0,
    'Artifact Creature — Construct',
    'This creature enters with X +1/+1 counters on it.\n{4}: Put a +1/+1 counter on this creature.\nRemove a +1/+1 counter from this creature: It deals 1 damage to any target.',
  ],
  'Thought Vessel': ['{2}', 2, 'Artifact', 'You have no maximum hand size.\n{T}: Add {C}.'],
  'Birds of Paradise': ['{G}', 1, 'Creature — Bird', 'Flying\n{T}: Add one mana of any color.'],
  'Beast Within': [
    '{2}{G}',
    3,
    'Instant',
    'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
  ],
  'Grasp of Fate': [
    '{1}{W}{W}',
    3,
    'Enchantment',
    "When this enchantment enters, for each opponent, exile up to one target nonland permanent that player controls until this enchantment leaves the battlefield. (Those permanents return under their owners' control.)",
  ],
  Replenish: [
    '{3}{W}',
    4,
    'Sorcery',
    'Return all enchantment cards from your graveyard to the battlefield. (Auras with nothing to enchant remain in your graveyard.)',
  ],
  'Starfield of Nyx': [
    '{4}{W}',
    5,
    'Enchantment',
    'At the beginning of your upkeep, you may return target enchantment card from your graveyard to the battlefield.\nAs long as you control five or more enchantments, each other non-Aura enchantment you control is a creature in addition to its other types and has base power and base toughness each equal to its mana value.',
  ],
  'Ondu Spiritdancer': [
    '{4}{W}',
    5,
    'Creature — Kor Cleric',
    "Whenever an enchantment you control enters, you may create a token that's a copy of it. Do this only once each turn.",
  ],
  'Cleric Class': [
    '{W}',
    1,
    'Enchantment — Class',
    "(Gain the next level as a sorcery to add its ability.)\nIf you would gain life, you gain that much life plus 1 instead.\n{3}{W}: Level 2\nWhenever you gain life, put a +1/+1 counter on target creature you control.\n{4}{W}: Level 3\nWhen this Class becomes level 3, return target creature card from your graveyard to the battlefield. You gain life equal to that creature's toughness.",
  ],
  'Devoted Druid': [
    '{1}{G}',
    2,
    'Creature — Elf Druid',
    '{T}: Add {G}.\nPut a -1/-1 counter on this creature: Untap this creature.',
  ],
  'Swift Reconfiguration': [
    '{W}',
    1,
    'Enchantment — Aura',
    "Flash\nEnchant creature or Vehicle\nEnchanted permanent is a Vehicle artifact with crew 5 and it loses all other card types. (It's not a creature unless it's crewed.)",
  ],
} as const;
const sythis = (name: keyof typeof SYTHIS_CARDS) => {
  const [manaCost, cmc, typeLine, oracleText] = SYTHIS_CARDS[name];
  return real(name, manaCost, cmc, typeLine, oracleText);
};
// Yuriko's Optimized page (the bracket 4 build) on the same panel.
const YURIKO_OPTIMIZED: Record<string, Partial<EDHRECCard>> = {
  "Thassa's Oracle": { inclusion: 34.41, synergy: 0.2742, isThemeSynergyCard: false },
  'Demonic Consultation': { inclusion: 30.43, synergy: 0.2477, isThemeSynergyCard: false },
  'Tainted Pact': { inclusion: 15.4, synergy: 0.1132, isThemeSynergyCard: false },
  'Roaming Throne': { inclusion: 35.62, synergy: 0.2335, isThemeSynergyCard: false },
  "Agadeem's Awakening": { inclusion: 27.78, synergy: 0.2304, isThemeSynergyCard: false },
};
const DEMONIC_CONSULTATION = () =>
  real(
    'Demonic Consultation',
    '{B}',
    1,
    'Instant',
    'Choose a card name. Exile the top six cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand and exile all other cards revealed this way.'
  );
const TAINTED_PACT = () =>
  real(
    'Tainted Pact',
    '{1}{B}',
    2,
    'Instant',
    'Exile the top card of your library. You may put that card into your hand unless it has the same name as another card exiled this way. Repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first.'
  );
const AGADEEMS_AWAKENING = () =>
  card("Agadeem's Awakening // Agadeem, the Undercrypt", {
    cmc: 3,
    layout: 'modal_dfc',
    type_line: 'Sorcery // Land',
    oracle_text: undefined,
    card_faces: [
      {
        name: "Agadeem's Awakening",
        mana_cost: '{X}{B}{B}{B}',
        type_line: 'Sorcery',
        oracle_text:
          'Return from your graveyard to the battlefield any number of target creature cards that each have a different mana value X or less.',
      },
      {
        name: 'Agadeem, the Undercrypt',
        mana_cost: '',
        type_line: 'Land',
        oracle_text:
          "As this land enters, you may pay 3 life. If you don't, it enters tapped.\n{T}: Add {B}.",
      },
    ],
  } as Partial<ScryfallCard>);
/** Thassa's Oracle's salt score on EDHREC's Top 100 Saltiest Cards page. */
const ORACLE_SALT = 2.5042;
const DOOMSDAY_SEED = () => nearMiss('yuriko', ["Thassa's Oracle", 'Doomsday'], ['Doomsday']);
/** Yuriko's tagging: all four count as card draw, and the tutors are tutors. */
function tagYuriko() {
  for (const n of ["Thassa's Oracle", 'Demonic Tutor', 'Doomsday', 'Ponder'])
    ROLE.set(n, 'cardDraw');
  for (const n of ['Demonic Tutor', 'Doomsday', 'Imperial Seal']) SUBTYPE.set(n, 'tutor');
}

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

const row = (name: string, rate: number | Partial<EDHRECCard>) =>
  (typeof rate === 'number' ? { name, inclusion: rate } : { name, ...rate }) as EDHRECCard;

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
  rates: Record<string, number | Partial<EDHRECCard>>,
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
    liftSeedPools: new Map(),
    seedAdmitInclusion: new Map<string, number>(),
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

/** The page's combo a detected combo was read from. */
const asCombo = (d: DetectedCombo): EDHRECCombo =>
  ({
    comboId: d.comboId,
    cards: d.cards.map((name) => ({ name, id: name })),
    results: d.results,
    deckCount: d.deckCount,
    rank: 1,
    bracket: d.bracket,
    bracketTag: d.bracketTag,
    prereqCount: 0,
    cardCount: d.cardCount,
    href: null,
  }) as EDHRECCombo;

/** Completes `seeds` (all of them slots), with `detected` as the detection listed them. */
function completeSeeds(
  state: GenerationState,
  seeds: DetectedCombo[],
  pieces: ScryfallCard[],
  opts: {
    detected?: DetectedCombo[];
    fallbacks?: DetectedCombo[];
    unsaltedPage?: EDHRECCommanderData;
    budgetTracker?: BudgetTracker;
  } = {}
) {
  return seedCompletionPhase(state, {
    candidates: [...seeds, ...(opts.fallbacks ?? [])].map(asCombo),
    slots: seeds.length,
    detectedCombos: opts.detected ?? [...seeds, ...(opts.fallbacks ?? [])],
    seedCards: new Map(pieces.map((c) => [c.name, c])),
    budgetTracker: opts.budgetTracker ?? null,
    bracketGuard: undefined,
    unsaltedPage: opts.unsaltedPage,
  });
}

function complete(state: GenerationState, seeds: DetectedCombo[], pieces: ScryfallCard[]) {
  return completeSeeds(state, seeds, pieces, { detected: seeds });
}

describe('seedCompletionPhase: which card a seed piece replaces', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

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

  it('passes over an over-target tutor played more than a tutor piece', () => {
    // Yuriko at "A few extra" on the 2026-11-29 stress panel: card draw sat over
    // target, so Demonic Tutor (32.41%) went for Doomsday (13.47%) while Roaming
    // Throne (29.1%, no counted role) sat in the deck.
    tagYuriko();
    const held = [THASSAS_ORACLE(), DEMONIC_TUTOR(), ROAMING_THRONE()];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const result = complete(state, [DOOMSDAY_SEED()], [DOOMSDAY()]);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Roaming Throne', 'Doomsday']]);
    expect(names(state)).toContain('Demonic Tutor');
  });

  it('refuses the seed when the only cut is a tutor the keeper lets go for a lesser tutor', () => {
    // Doomsday is tagged a tutor, so the keeper reads it as strong enough to take
    // Demonic Tutor's place. Played in 13.47% of Yuriko decks against 32.41%, it is not.
    tagYuriko();
    const held = [THASSAS_ORACLE(), DEMONIC_TUTOR()];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const before = names(state);
    const result = complete(state, [DOOMSDAY_SEED()], [DOOMSDAY()]);
    expect(names(state)).toEqual(before);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the Thassa's Oracle + Doomsday combo: it would replace Demonic Tutor, which more of this commander's decks play.",
    ]);
  });

  it('refuses the seed when the only cut is a staple played more than the piece', () => {
    tagYuriko();
    const held = [
      THASSAS_ORACLE(),
      real(
        'Ponder',
        '{U}',
        1,
        'Sorcery',
        'Look at the top three cards of your library, then put them back in any order. You may shuffle.\nDraw a card.'
      ),
    ];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const result = complete(state, [DOOMSDAY_SEED()], [DOOMSDAY()]);
    expect(result.repairs).toEqual([]);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the Thassa's Oracle + Doomsday combo: it would replace Ponder, which more of this commander's decks play.",
    ]);
  });

  it("cuts a role's surplus before the search's roleless picks, however little the pieces are played", () => {
    // Sythis at "A few extra" on the 2026-12-05 panel: with the pieces at 10-14%, a
    // rule that let an over-target card go first only when played less than the piece
    // cut Ondu Spiritdancer, Starfield of Nyx and Replenish and left ramp three over.
    for (const n of ['Thought Vessel', 'Birds of Paradise', 'Devoted Druid']) ROLE.set(n, 'ramp');
    for (const n of ['Walking Ballista', 'Beast Within', 'Grasp of Fate']) ROLE.set(n, 'removal');
    const held = (
      [
        'Walking Ballista',
        'Thought Vessel',
        'Birds of Paradise',
        'Beast Within',
        'Grasp of Fate',
        'Replenish',
        'Starfield of Nyx',
        'Ondu Spiritdancer',
      ] as const
    ).map(sythis);
    // Ramp two over target and removal one over, as on the panel (15/13, 8/7).
    const state = makeState(held, SYTHIS, { ramp: 0, removal: 2, boardwipe: 0, cardDraw: 0 });
    const result = complete(
      state,
      [
        nearMiss('cleric', ['Cleric Class', 'Walking Ballista'], ['Cleric Class']),
        nearMiss(
          'druid',
          ['Devoted Druid', 'Swift Reconfiguration'],
          ['Devoted Druid', 'Swift Reconfiguration']
        ),
      ],
      [sythis('Cleric Class'), sythis('Devoted Druid'), sythis('Swift Reconfiguration')]
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Thought Vessel', 'Cleric Class'],
      ['Birds of Paradise', 'Devoted Druid'],
      ['Beast Within', 'Swift Reconfiguration'],
    ]);
    expect(names(state)).toEqual(
      expect.arrayContaining(['Replenish', 'Starfield of Nyx', 'Ondu Spiritdancer'])
    );
  });

  it("keeps Demonic Tutor when seating Thassa's Oracle: the keeper holds it", () => {
    // The Oracle (27.61%) is not a tutor and is played less than Demonic Tutor
    // (32.41%), which sits in card draw over target; Roaming Throne goes.
    tagYuriko();
    const held = [DOOMSDAY(), DEMONIC_TUTOR(), ROAMING_THRONE()];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const seed = nearMiss('yuriko', ["Thassa's Oracle", 'Doomsday'], ["Thassa's Oracle"]);
    const result = complete(state, [seed], [THASSAS_ORACLE()]);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Roaming Throne', "Thassa's Oracle"],
    ]);
    expect(names(state)).toContain('Demonic Tutor');
  });

  it('passes over a staple played more than the piece and cuts the next card', () => {
    // Ponder (45.66%) is the role surplus, and the keeper lets it go for Doomsday, a
    // tutor; a staple is no cut for a piece played a third as often.
    tagYuriko();
    const held = [THASSAS_ORACLE(), PONDER(), ROAMING_THRONE()];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const result = complete(state, [DOOMSDAY_SEED()], [DOOMSDAY()]);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Roaming Throne', 'Doomsday']]);
    expect(names(state)).toContain('Ponder');
  });

  it('a land-side card played less than the alternative makes room first', () => {
    // Yuriko at bracket 4 on the 2026-12-06 panel: sparing Agadeem's Awakening
    // (27.78%) for its land side cost Roaming Throne (35.62%). Agadeem goes for
    // Demonic Consultation; Roaming Throne then makes room for Tainted Pact.
    const held = [THASSAS_ORACLE(), ROAMING_THRONE(), AGADEEMS_AWAKENING()];
    const state = makeState(held, YURIKO_OPTIMIZED);
    const result = complete(
      state,
      [
        nearMiss(
          'consultation',
          ['Demonic Consultation', "Thassa's Oracle"],
          ['Demonic Consultation']
        ),
        nearMiss('pact', ['Tainted Pact', "Thassa's Oracle"], ['Tainted Pact']),
      ],
      [DEMONIC_CONSULTATION(), TAINTED_PACT()]
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ["Agadeem's Awakening // Agadeem, the Undercrypt", 'Demonic Consultation'],
      ['Roaming Throne', 'Tainted Pact'],
    ]);
    expect(result.leftOut).toEqual([]);
  });

  it('a spell // land card counts in its role by its spell face', () => {
    // The real countedRoleOf reads the front face of Agadeem's Awakening (a sorcery),
    // so card draw sits one over its target and Draw, the least-played, may go. Read
    // as a land, Agadeem would count for nothing: Draw would be the role's last card
    // and Agadeem would go instead.
    const agadeem = AGADEEMS_AWAKENING();
    ROLE.set(agadeem.name, 'cardDraw');
    ROLE.set('Draw', 'cardDraw');
    const state = makeState(
      [card('Piece A'), card('Draw'), agadeem],
      { 'Piece A': 30, Draw: 3, "Agadeem's Awakening": 5, 'Piece B': 30 },
      { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 }
    );
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Draw']);
  });

  it('compares play rates before the salt view: a salty piece reads at its real rate', () => {
    // At salt tolerance 3 the page adds up to 60 points to a salty card, which put
    // Doomsday "over" Demonic Tutor and gave the over-target tutor up first again.
    tagYuriko();
    const held = [THASSAS_ORACLE(), DEMONIC_TUTOR(), ROAMING_THRONE()];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const page = state.edhrecData!;
    const salt = new Map([['Doomsday', 3]]); // a stand-in score: 3 adds the full 60
    state.edhrecData = saltedPool(page, 3, (n) => salt.get(n), undefined).page;
    expect(
      state.edhrecData.cardlists.allNonLand.find((c) => c.name === 'Doomsday')?.inclusion
    ).toBeCloseTo(73.47);
    const result = completeSeeds(state, [DOOMSDAY_SEED()], [DOOMSDAY()], {
      detected: [DOOMSDAY_SEED()],
      unsaltedPage: page,
    });
    expect(result.repairs.map((r) => r.cut)).toEqual(['Roaming Throne']);
  });

  it("the keeper reads the page before the salt view: a salty piece doesn't release a tutor", () => {
    // At salt tolerance 3 Thassa's Oracle (27.61%, salt 2.50) reads about 78 on the
    // salted page, which let the keeper release Demonic Tutor (32.41%) and Ponder for
    // it. The Oracle is not a tutor, so only its real rate can free either.
    tagYuriko();
    const held = [
      DOOMSDAY(),
      DEMONIC_TUTOR(),
      real(
        'Ponder',
        '{U}',
        1,
        'Sorcery',
        'Look at the top three cards of your library, then put them back in any order. You may shuffle.\nDraw a card.'
      ),
    ];
    const state = makeState(held, YURIKO, { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 });
    const page = state.edhrecData!;
    const salt = new Map([["Thassa's Oracle", ORACLE_SALT]]);
    state.edhrecData = saltedPool(page, 3, (n) => salt.get(n), undefined).page;
    const seed = nearMiss('yuriko', ["Thassa's Oracle", 'Doomsday'], ["Thassa's Oracle"]);
    const result = completeSeeds(state, [seed], [THASSAS_ORACLE()], {
      detected: [seed],
      unsaltedPage: page,
    });
    expect(result.repairs).toEqual([]);
    expect(names(state)).toContain('Demonic Tutor');
    // The keeper holds both; the refusal names the one the build would have cut.
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the Thassa's Oracle + Doomsday combo: it would replace Demonic Tutor, which more of this commander's decks play.",
    ]);
  });

  it('a card the keeper holds reads as a card passed over: the same deck, one sentence for either piece', () => {
    // E1135: Demonic Tutor (32.41%) is the only cut. For Doomsday, a tutor, the keeper
    // lets it go and the completion passes over it; for Thassa's Oracle the keeper
    // holds it. Either way the combo is out because Demonic Tutor is played more.
    tagYuriko();
    const targets = { cardDraw: 1, boardwipe: 0, ramp: 0, removal: 0 };
    const refusal = (held: ScryfallCard, missing: ScryfallCard) => {
      const state = makeState([held, DEMONIC_TUTOR()], YURIKO, targets);
      const seed = nearMiss('yuriko', ["Thassa's Oracle", 'Doomsday'], [missing.name]);
      const result = complete(state, [seed], [missing]);
      expect(result.repairs).toEqual([]);
      return result.leftOut.map((f) => f.message);
    };
    const said = [
      "Left out the Thassa's Oracle + Doomsday combo: it would replace Demonic Tutor, which more of this commander's decks play.",
    ];
    expect(refusal(THASSAS_ORACLE(), DOOMSDAY())).toEqual(said);
    expect(refusal(DOOMSDAY(), THASSAS_ORACLE())).toEqual(said);
  });

  it('passes over a tutor played more than a tutor piece and cuts the next card', () => {
    // Imperial Seal (21.28%) is the least-played card, but Doomsday (13.47%) is no
    // reason to lose a tutor; Ingenious Prodigy (22.66%) goes instead.
    tagYuriko();
    const held = [THASSAS_ORACLE(), IMPERIAL_SEAL(), INGENIOUS_PRODIGY()];
    const state = makeState(held, YURIKO);
    const result = complete(state, [DOOMSDAY_SEED()], [DOOMSDAY()]);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Ingenious Prodigy', 'Doomsday'],
    ]);
    expect(names(state)).toContain('Imperial Seal');
  });

  it('values a build-around pick at the rate it was admitted at, as the keeper does', () => {
    const held = ['Piece A', 'Pick', 'Page Card'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Page Card': 10, 'Piece B': 30 });
    state.seedAdmitInclusion.set('Pick', 25); // off the page, admitted at 25
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Page Card']);
  });

  // E1135: a refusal names the card the build would replace and says where its rate
  // comes from. Only a page row the page itself lists is a share of this commander's
  // decks: an admit rate is half a seed's co-play share, and a blended row carries a
  // tag page's or similar commanders' rate.
  describe('a refusal says what the named card is played by', () => {
    const refuse = (
      seedAdmits: Record<string, number>,
      rates: Record<string, Partial<EDHRECCard>>
    ) => {
      const held = ['Piece A', 'Held'].map((n) => card(n));
      const state = makeState(held, { 'Piece A': 30, 'Piece B': 10, ...rates });
      for (const [n, i] of Object.entries(seedAdmits)) state.seedAdmitInclusion.set(n, i);
      const result = complete(
        state,
        [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
        [card('Piece B')]
      );
      expect(result.repairs).toEqual([]);
      return result.leftOut.map((f) => f.message.split(': ')[1]);
    };

    it('a build-around pick off the page, held by the keeper', () => {
      expect(refuse({ Held: 25 }, {})).toEqual([
        'it would replace Held, which plays with the cards you built around.',
      ]);
    });

    it('a build-around pick off the page, passed over as a tutor for a tutor piece', () => {
      SUBTYPE.set('Held', 'tutor');
      SUBTYPE.set('Piece B', 'tutor');
      expect(refuse({ Held: 25 }, {})).toEqual([
        'it would replace Held, which plays with the cards you built around.',
      ]);
    });

    it("a page staple blended in from similar commanders' decks", () => {
      expect(refuse({}, { Held: { inclusion: 45, blendSource: 'similar-commanders' } })).toEqual([
        'it would replace Held, which the build rates higher.',
      ]);
    });

    it("a card on the commander's own page", () => {
      expect(refuse({}, { Held: { inclusion: 45 } })).toEqual([
        "it would replace Held, which more of this commander's decks play.",
      ]);
    });
  });

  it('in an owned-only build an owned card off the page reads 0 and goes first', () => {
    const held = ['Piece A', 'Owned Off Page', 'Page Card'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Page Card': 10, 'Piece B': 30 }, null, {
      collectionStrategy: 'full',
    });
    state.context.collectionNames = new Set([...held.map((c) => c.name), 'Piece B']);
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Owned Off Page']);
  });

  it('the least-played over-target card goes, a staple in the role passed over', () => {
    ROLE.set('Draw A', 'cardDraw');
    ROLE.set('Draw B', 'cardDraw');
    ROLE.set('Only Wipe', 'boardwipe');
    const held = ['Piece A', 'Draw A', 'Draw B', 'Only Wipe'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Draw A': 32, 'Draw B': 40, 'Only Wipe': 5, 'Piece B': 13 };
    const state = makeState(held, rates, { cardDraw: 1, boardwipe: 1, ramp: 0, removal: 0 });
    const result = complete(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B')]
    );
    expect(result.repairs.map((r) => r.cut)).toEqual(['Draw A']);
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

// The rule for a card the page or the seeds single out, on rates and flags alone.
// Each case carries the 2026-12-06 panel's numbers; the names say what a card is.
describe('seedCompletionPhase: a singled-out card is spared only when that costs nothing', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  /** A spell with a land back face: singledOutBy counts it as singled out. */
  const landSide = (name: string) =>
    card(name, {
      layout: 'modal_dfc',
      type_line: 'Sorcery // Land',
      card_faces: [
        { name, mana_cost: '{3}', type_line: 'Sorcery', oracle_text: '' },
        { name: `${name} Land`, mana_cost: '', type_line: 'Land', oracle_text: '{T}: Add {U}.' },
      ],
    } as Partial<ScryfallCard>);
  /** Singled out by its land side, or by the page's synergy score (over 0.3). */
  const FLAGS = {
    'land-side': (n: string, rate: number) => ({ held: landSide(n), row: rate }),
    'high-synergy': (n: string, rate: number) => ({
      held: card(n),
      row: { inclusion: rate, synergy: 0.5 },
    }),
  } as const;
  const seed = (missing: string) => nearMiss(missing, ['Piece', missing], [missing]);
  const cuts = (r: ReturnType<typeof complete>) => r.repairs.map((x) => x.cut);

  it.each(Object.keys(FLAGS) as (keyof typeof FLAGS)[])(
    'goes instead of a card played more (%s): sparing it would cost the more-played card',
    (flag) => {
      // Yuriko at bracket 4: a roleless card at 35.62% went to spare a roleless
      // singled-out card at 27.78%, for a piece at 30.43%.
      const singled = FLAGS[flag]('Singled Out', 27.78);
      const state = makeState([card('Piece'), card('Played More'), singled.held], {
        Piece: 34.41,
        'Played More': 35.62,
        'Singled Out': singled.row,
        Added: 30.43,
      });
      const result = complete(state, [seed('Added')], [card('Added')]);
      expect(cuts(result)).toEqual(['Singled Out']);
      expect(names(state)).toContain('Played More');
    }
  );

  it("goes instead of a role's surplus played more, while a roleless card played less stays", () => {
    // Talrand: ramp one over target and card draw two over. The ramp surplus at
    // 16.7% went to spare a land-side card-draw card at 9.0%; a roleless card at 5.8%
    // was never in question, since a role's surplus goes before any other card.
    ROLE.set('Ramp Surplus', 'ramp');
    ROLE.set('Ramp Kept', 'ramp');
    for (const n of ['Land-Side Draw', 'Draw Kept', 'Draw Kept Too']) ROLE.set(n, 'cardDraw');
    const held = [
      card('Piece'),
      card('Ramp Surplus'),
      card('Ramp Kept'),
      landSide('Land-Side Draw'),
      card('Draw Kept'),
      card('Draw Kept Too'),
      card('Roleless Low'),
    ];
    const rates = {
      Piece: 21,
      'Ramp Surplus': 16.7,
      'Ramp Kept': 35,
      'Land-Side Draw': 9.0,
      'Draw Kept': 19.6,
      'Draw Kept Too': 25,
      'Roleless Low': 5.8,
      Added: 15.2,
    };
    const state = makeState(held, rates, { ramp: 1, cardDraw: 1, boardwipe: 0, removal: 0 });
    const result = complete(state, [seed('Added')], [card('Added')]);
    expect(cuts(result)).toEqual(['Land-Side Draw']);
    expect(names(state)).toEqual(expect.arrayContaining(['Ramp Surplus', 'Roleless Low']));
  });

  it("stays when every other cut is played less, though it sits in a role's surplus", () => {
    // Yuriko at "A few extra": a land-side card-draw card at 34.0% with card draw
    // over target stays; the roleless cards at 29.1% and 30.8% go. The tutor at
    // 32.4% is held by the keeper for the first piece and passed over for the
    // second, a tutor played less than it.
    ROLE.set('Land-Side Draw', 'cardDraw');
    ROLE.set('Tutor', 'cardDraw');
    ROLE.set('Draw Filler', 'cardDraw');
    SUBTYPE.set('Tutor', 'tutor');
    SUBTYPE.set('Tutor Piece', 'tutor');
    const held = [
      card('Piece'),
      landSide('Land-Side Draw'),
      card('Tutor'),
      card('Draw Filler'),
      card('Roleless A'),
      card('Roleless B'),
    ];
    const rates = {
      Piece: 27.6,
      'Land-Side Draw': 34.0,
      Tutor: 32.4,
      'Draw Filler': 45,
      'Roleless A': 29.1,
      'Roleless B': 30.8,
      'Plain Piece': 17.6,
      'Tutor Piece': 13.5,
    };
    const state = makeState(held, rates, { cardDraw: 1, ramp: 0, removal: 0, boardwipe: 0 });
    const result = complete(
      state,
      [seed('Plain Piece'), seed('Tutor Piece')],
      [card('Plain Piece'), card('Tutor Piece')]
    );
    expect(cuts(result)).toEqual(['Roleless A', 'Roleless B']);
    expect(names(state)).toEqual(expect.arrayContaining(['Land-Side Draw', 'Tutor']));
  });

  it('on a tie the card nothing singles out goes', () => {
    // Krenko on a budget: the removal surplus read 0% (off the page); a singled-out
    // card at the same rate is not the cut.
    ROLE.set('Removal Surplus', 'removal');
    ROLE.set('Removal Kept', 'removal');
    const held = [card('Piece'), card('Removal Surplus'), card('Removal Kept'), landSide('Tie')];
    const rates = { Piece: 20, 'Removal Kept': 30, Tie: 0, Added: 25.3 };
    const state = makeState(held, rates, { removal: 1, ramp: 0, cardDraw: 0, boardwipe: 0 });
    const result = complete(state, [seed('Added')], [card('Added')]);
    expect(cuts(result)).toEqual(['Removal Surplus']);
  });

  it('still makes room when nothing else is left, rather than refusing the seed', () => {
    const state = makeState([card('Piece'), landSide('Only Cut')], {
      Piece: 27.6,
      'Only Cut': 37,
      Added: 25.1,
    });
    const result = complete(state, [seed('Added')], [card('Added')]);
    expect(cuts(result)).toEqual(['Only Cut']);
    expect(result.leftOut).toEqual([]);
  });

  it('a singled-out staple is passed over before the rule weighs it', () => {
    // At 45% against a piece at 20% it is a staple, so it is no cut, and the card
    // nothing singles out goes even though it is played more than the piece.
    const state = makeState([card('Piece'), landSide('Staple'), card('Generic')], {
      Piece: 30,
      Staple: 45,
      Generic: 25,
      Added: 20,
    });
    const result = complete(state, [seed('Added')], [card('Added')]);
    expect(cuts(result)).toEqual(['Generic']);
  });
});

describe('seedCompletionPhase: a whole combo keeps its pieces', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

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
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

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
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Piece A + Combo Land combo: Combo Land is a land, and the build picks its lands in a step of their own.',
    ]);
  });

  it('a combo left without adds says the cap went to other combos', () => {
    const held = ['A1', 'B1', 'C1', ...['F1', 'F2', 'F3', 'F4', 'F5']].map((n) => card(n));
    const rates = { A1: 30, B1: 30, C1: 30, F1: 1, F2: 2, F3: 3, F4: 4, F5: 5 };
    const state = makeState(held, { ...rates, P: 30, Q: 30, R: 30, S: 30, T: 30 });
    const seeds = [
      nearMiss('s1', ['A1', 'P', 'Q'], ['P', 'Q']),
      nearMiss('s2', ['B1', 'R', 'S'], ['R', 'S']),
      nearMiss('s3', ['C1', 'T'], ['T']),
    ];
    const pieces = ['P', 'Q', 'R', 'S', 'T'].map((n) => card(n));
    const result = completeSeeds(state, seeds, pieces, { detected: [] });
    expect(result.repairs.map((r) => r.added)).toEqual(['P', 'Q', 'R', 'S']);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the C1 + T combo: the build adds at most 4 cards to finish combos, 4 went to other combos, and this one needed 1.',
    ]);
  });

  it('refreshes the combo list after a completion', () => {
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Piece B': 30 });
    const seed = nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']);
    const other = nearMiss('x', ['Flex', 'Elsewhere'], ['Elsewhere']);
    const { detectedCombos } = completeSeeds(state, [seed], [card('Piece B')], {
      detected: [seed, other],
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
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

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
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Piece A + Piece B combo: Piece A was cut earlier in the build.',
    ]);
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
      candidates: seeds.map(asCombo),
      slots: 2,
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
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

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
      return completeSeeds(state, [seed], [card('P')], {
        detected: withPair ? [seed, pair] : [seed],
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

describe('seedCompletionPhase: a refused seed gives its slot to the next combo', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  it('refuses a seed three pieces short and gives its slot to the next combo', () => {
    // The detection lists a near-miss only one or two pieces short; the completion
    // finishes no combo further away than that.
    const held = ['Piece C', 'Flex 1', 'Flex 2', 'Flex 3'].map((n) => card(n));
    const rates = { 'Piece C': 30, 'Flex 1': 1, 'Flex 2': 2, 'Flex 3': 3, P: 30, Q: 30, R: 30 };
    const state = makeState(held, { ...rates, Z: 30 });
    const seed = nearMiss('s1', ['P', 'Q', 'R'], ['P', 'Q', 'R']);
    const fallback = nearMiss('f1', ['Piece C', 'Z'], ['Z']);
    const pieces = [card('P'), card('Q'), card('R'), card('Z')];
    const result = completeSeeds(state, [seed], pieces, { detected: [], fallbacks: [fallback] });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Flex 1', 'Z']]);
    expect(result.leftOut).toEqual([]);
  });

  it('discloses a seed three pieces short when nothing fills its slot', () => {
    const held = ['Flex 1', 'Flex 2', 'Flex 3'].map((n) => card(n));
    const state = makeState(held, { 'Flex 1': 1, 'Flex 2': 2, 'Flex 3': 3, P: 30, Q: 30, R: 30 });
    const seed = nearMiss('s1', ['P', 'Q', 'R'], ['P', 'Q', 'R']);
    const result = completeSeeds(state, [seed], [card('P'), card('Q'), card('R')], {
      detected: [],
    });
    expect(result.repairs).toEqual([]);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the P + Q + R combo: it needs 3 cards the deck doesn't have, and the build only finishes a combo one or two cards short.",
    ]);
  });

  it('completes a seed listed under another id with the same cards, and lists it once', () => {
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Piece B': 30 });
    const seed = nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']);
    const dup = { ...nearMiss('dup', ['Piece B', 'Piece A'], ['Piece B']), deckCount: 900 };
    const result = completeSeeds(state, [seed], [card('Piece B')], { detected: [dup] });
    expect(result.repairs.map((r) => r.added)).toEqual(['Piece B']);
    expect(result.detectedCombos?.map((d) => [d.comboId, d.isComplete])).toEqual([['dup', true]]);
  });

  it('tries the next combo when a seed runs into the Game Changer limit', () => {
    const held = ['Piece A', 'Held Changer', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Held Changer': 50, 'Flex 1': 5, 'Flex 2': 6, P: 30, Q: 30 };
    const state = makeState(held, { ...rates, 'Piece C': 30, R: 30 }, null, {
      maxGameChangers: 2,
    });
    for (const n of ['Held Changer', 'P', 'Q']) state.gameChangerNames.add(n);
    state.categories.synergy.push(card('Piece C'));
    state.usedNames.add('Piece C');
    const seed = nearMiss('s1', ['Piece A', 'P', 'Q'], ['P', 'Q']);
    const fallback = nearMiss('f1', ['Piece C', 'R'], ['R']);
    const result = completeSeeds(state, [seed], [card('P'), card('Q'), card('R')], {
      fallbacks: [fallback],
    });
    expect(result.repairs.map((r) => r.added)).toEqual(['R']);
    expect(result.leftOut).toEqual([]);
  });

  it('tries the next combo when a seed has no legal cut', () => {
    ROLE.set('Only Wipe', 'boardwipe');
    ROLE.set('Draw A', 'cardDraw');
    ROLE.set('Draw B', 'cardDraw');
    const held = ['Piece A', 'Piece C', 'Only Wipe', 'Draw A', 'Draw B'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Piece C': 30, 'Only Wipe': 5, 'Draw A': 4, 'Draw B': 6 };
    const state = makeState(
      held,
      { ...rates, P: 30, Q: 30, R: 30 },
      { boardwipe: 1, cardDraw: 1, ramp: 0, removal: 0 }
    );
    state.context.customization.mustIncludeCards = ['Piece C'];
    // Two cuts needed, one card over target: the seed has no second cut.
    const seed = nearMiss('s1', ['Piece A', 'P', 'Q'], ['P', 'Q']);
    const fallback = nearMiss('f1', ['Piece C', 'R'], ['R']);
    const result = completeSeeds(state, [seed], [card('P'), card('Q'), card('R')], {
      fallbacks: [fallback],
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Draw A', 'R']]);
  });

  it('leaves the fallbacks alone while the seeds hold', () => {
    const held = ['Piece A', 'Piece C', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Piece C': 30, 'Flex 1': 5, 'Flex 2': 6, 'Piece B': 30, R: 30 };
    const state = makeState(held, rates);
    const seed = nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']);
    const fallback = nearMiss('f1', ['Piece C', 'R'], ['R']);
    const result = completeSeeds(state, [seed], [card('Piece B'), card('R')], {
      fallbacks: [fallback],
    });
    expect(result.repairs.map((r) => r.added)).toEqual(['Piece B']);
  });

  it('discloses a slot no combo filled, naming the best-ranked refusal and why', () => {
    ROLE.set('Only Wipe', 'boardwipe');
    const held = ['Piece A', 'Piece C', 'Only Wipe'].map((n) => card(n));
    const state = makeState(
      held,
      { 'Piece A': 30, 'Piece C': 30, 'Only Wipe': 5, 'Piece B': 30, R: 30 },
      { boardwipe: 1, cardDraw: 0, ramp: 0, removal: 0 }
    );
    // Both pieces are must-includes: a refused seed's piece is no longer held for it
    // (E1135), so only this keeps Piece A from making room for the fallback.
    state.context.customization.mustIncludeCards = ['Piece A', 'Piece C'];
    const before = names(state);
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B'), card('R')],
      { fallbacks: [nearMiss('f1', ['Piece C', 'R'], ['R'])] }
    );
    expect(names(state)).toEqual(before);
    expect(result.leftOut).toEqual([
      {
        kind: 'combo-left-out',
        severity: 'info',
        message:
          'Left out the Piece A + Piece B combo: no card in the deck could make room for it.',
      },
    ]);
  });

  it('a fallback listing a completed seed again under another id fills no second slot', () => {
    const held = ['Piece A', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Flex 1': 5, 'Flex 2': 6, 'Piece B': 30 });
    // s2's piece Q was never fetched: s2 is refused, and its slot stays open.
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']), nearMiss('s2', ['Flex 2', 'Q'], ['Q'])],
      [card('Piece B')],
      { fallbacks: [nearMiss('dup', ['Piece B', 'Piece A'], [])] }
    );
    expect(result.repairs.map((r) => r.added)).toEqual(['Piece B']);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the Flex 2 + Q combo: Q couldn't be loaded.",
    ]);
  });

  it('a fallback made whole by an earlier completion fills its slot and joins the combo list', () => {
    const held = ['A1', 'A2', 'B1', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const state = makeState(held, { A1: 30, A2: 30, B1: 30, 'Flex 1': 1, 'Flex 2': 2, P1: 30 });
    const result = completeSeeds(
      state,
      // s2's piece Q was never fetched; f1 needs only P1, which s1 seats.
      [nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']), nearMiss('s2', ['Flex 2', 'Q'], ['Q'])],
      [card('P1')],
      { detected: [], fallbacks: [nearMiss('f1', ['B1', 'P1', 'A2'], ['P1'])] }
    );
    expect(result.repairs.map((r) => r.added)).toEqual(['P1']);
    expect(result.leftOut).toEqual([]);
    expect(result.detectedCombos?.map((d) => [d.comboId, d.isComplete])).toEqual([
      ['s1', true],
      ['f1', true],
    ]);
  });

  it('counts a budget refusal only for a slot left empty', () => {
    const held = ['Piece A', 'Piece C', 'Piece D', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const rates = { 'Piece A': 30, 'Piece C': 30, 'Piece D': 30, 'Flex 1': 5, 'Flex 2': 6 };
    const run = (cheapFallback: boolean) => {
      // The deck costs $5 and the budget is $10: a $50 piece can't come in.
      const state = makeState(held, { ...rates, P: 30, Q: 30, R: 30 }, null, { deckBudget: 10 });
      const dear = (n: string) => card(n, { prices: { usd: '50.00' } });
      return completeSeeds(
        state,
        [nearMiss('s1', ['Piece A', 'P'], ['P'])],
        [dear('P'), dear('Q'), cheapFallback ? card('R') : dear('R')],
        {
          fallbacks: [
            nearMiss('f1', ['Piece C', 'Q'], ['Q']),
            nearMiss('f2', ['Piece D', 'R'], ['R']),
          ],
        }
      );
    };
    // Two refusals on the way to a slot a fallback filled: nothing was skipped.
    const filled = run(true);
    expect(filled.repairs.map((r) => r.added)).toEqual(['R']);
    expect([filled.budgetSkipped, filled.leftOut.length]).toEqual([0, 0]);
    // Three refusals and one empty slot: one combo skipped for the budget.
    const empty = run(false);
    expect(empty.budgetSkipped).toBe(1);
    expect(empty.leftOut.map((f) => f.message)).toEqual([
      'Left out the Piece A + P combo: it would go past your budget.',
    ]);
  });

  it("judges the budget by the whole plan, not the tracker's pacing cap", () => {
    // $20 left for 2 picks paces each pick at $3 (15% of what is left), but this is
    // the last pick: a $5 piece for a $1 card leaves the deck at $6 of $22.
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Piece B': 30 }, null, {
      deckBudget: 22,
    });
    const tracker = new BudgetTracker(20, 2);
    expect(tracker.getEffectiveCap(null)).toBe(3);
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B', { prices: { usd: '5.00' } })],
      { budgetTracker: tracker }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Flex', 'Piece B']]);
    expect(result.budgetSkipped).toBe(0);
  });

  it('names the piece over the price limit per card', () => {
    const held = ['Piece A', 'Flex'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, Flex: 5, 'Piece B': 30 }, null, {
      maxCardPrice: 10,
    });
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B'])],
      [card('Piece B', { prices: { usd: '12.00' } })]
    );
    expect(result.repairs).toEqual([]);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Piece A + Piece B combo: Piece B costs more than your price limit per card.',
    ]);
  });

  it('discloses nothing for a seed the deck already holds whole', () => {
    const held = ['Piece A', 'Piece B'].map((n) => card(n));
    const state = makeState(held, { 'Piece A': 30, 'Piece B': 30 });
    const seed = { ...nearMiss('s1', ['Piece A', 'Piece B'], []), isComplete: true };
    expect(complete(state, [seed], []).leftOut).toEqual([]);
  });
});

// A seed refused early can be disclosed after a fallback changed the deck. Two seed
// slots, the second seed three pieces short, so one slot stays empty and the first
// seed's refusal is the one disclosed.
describe('seedCompletionPhase: a left-out reason is true of the final deck', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const tooFar = () => nearMiss('far', ['X1', 'X2', 'X3'], ['X1', 'X2', 'X3']);
  const messages = (r: ReturnType<typeof complete>) => r.leftOut.map((f) => f.message);

  it('does not name a card a later completion cut as the reason', () => {
    // The seed's tutor piece (13.5%) can only replace the tutor (32.4%), which is
    // passed over. The fallback's piece is played more than the tutor, so the keeper
    // lets the tutor go for it: the tutor is cut, and naming it would be untrue.
    SUBTYPE.set('Tutor', 'tutor');
    SUBTYPE.set('Tutor Piece', 'tutor');
    const state = makeState([card('Line'), card('Tutor')], {
      Line: 27,
      Tutor: 32.4,
      'Tutor Piece': 13.5,
      'Strong Piece': 35,
    });
    const fallback = nearMiss('f1', ['Line', 'Strong Piece'], ['Strong Piece']);
    // The page lists the fallback, so once it is whole its pieces are no cut.
    state.combos = [asCombo(fallback)];
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'Tutor Piece'], ['Tutor Piece']), tooFar()],
      [card('Tutor Piece'), card('Strong Piece')],
      { fallbacks: [fallback] }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Tutor', 'Strong Piece']]);
    expect(messages(result)).toEqual([
      'Left out the Line + Tutor Piece combo: no card in the deck could make room for it.',
    ]);
  });

  it('does not blame the budget when a later completion brought the deck under it', () => {
    // $25 of a $26 budget. The seed's $15 piece for the $12 card it would cut ends at
    // $28. The fallback swaps that $12 card for a $1 piece, and the deck is at $14:
    // the seed's plan now fits, so the budget is not why it is out.
    const priced = (n: string, usd: string) => card(n, { prices: { usd } });
    const state = makeState(
      [priced('Line', '1.00'), priced('Dear Low', '12.00'), priced('Dear Spare', '12.00')],
      { Line: 30, 'Dear Low': 5, 'Dear Spare': 20, 'Dear Piece': 30, 'Cheap Piece': 30 },
      null,
      { deckBudget: 26 }
    );
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'Dear Piece'], ['Dear Piece']), tooFar()],
      [priced('Dear Piece', '15.00'), priced('Cheap Piece', '1.00')],
      { fallbacks: [nearMiss('f1', ['Line', 'Cheap Piece'], ['Cheap Piece'])] }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Dear Low', 'Cheap Piece']]);
    expect(result.budgetSkipped).toBe(0);
    expect(messages(result)).toEqual([
      "Left out the Line + Dear Piece combo: it didn't fit until another combo was finished, and finishing a combo doesn't send the build back to one it left out.",
    ]);
  });

  it('discloses a reason a later completion left true as it was given', () => {
    // The fallback cuts a removal card the seed could not take (removal sat at its
    // target and the seed's piece is no removal); the tutor the seed would replace is
    // still in the deck, so the reason stands.
    SUBTYPE.set('Tutor', 'tutor');
    SUBTYPE.set('Tutor Piece', 'tutor');
    ROLE.set('Removal', 'removal');
    ROLE.set('Removal Piece', 'removal');
    const state = makeState(
      [card('Line'), card('Tutor'), card('Removal')],
      { Line: 27, Tutor: 32.4, Removal: 10, 'Tutor Piece': 13.5, 'Removal Piece': 20 },
      { removal: 1, ramp: 0, cardDraw: 0, boardwipe: 0 }
    );
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'Tutor Piece'], ['Tutor Piece']), tooFar()],
      [card('Tutor Piece'), card('Removal Piece')],
      { fallbacks: [nearMiss('f1', ['Line', 'Removal Piece'], ['Removal Piece'])] }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Removal', 'Removal Piece']]);
    expect(names(state)).toContain('Tutor');
    expect(messages(result)).toEqual([
      "Left out the Line + Tutor Piece combo: it would replace Tutor, which more of this commander's decks play.",
    ]);
  });
});

describe('seedCompletionPhase: the bracket estimate reads the deck as the grade does', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  // Five fast mana pieces score 40 of the 66 points that lift a deck a bracket. A
  // curve under 2 adds 20 more, and a complete loop (a Core-tagged combo, no floor)
  // adds 10: 70 in a fast deck, 50 in a slow one.
  const FAST_MANA: Array<[string, number]> = [
    ['Mana Vault', 1],
    ['Grim Monolith', 2],
    ['Chrome Mox', 0],
    ['Mox Diamond', 0],
    ['Lotus Petal', 0],
  ];
  const run = (fast: boolean) => {
    const mv = (cmc: number) => (fast ? cmc : 6);
    const held = [
      ...FAST_MANA.map(([n, cmc]) => card(n, { cmc: mv(cmc) })),
      card('Piece A', { cmc: mv(1) }),
      card('Flex', { cmc: mv(1) }),
    ];
    const rates = Object.fromEntries([
      ...FAST_MANA.map(([n]) => [n, 30]),
      ['Piece A', 30],
      ['Flex', 1],
      ['Piece B', 30],
    ]);
    const state = makeState(held, rates, null, { targetBracket: 2 });
    const loop = { ...nearMiss('loop', ['Piece A', 'Piece B'], ['Piece B']), bracketTag: 'C' };
    return complete(state, [loop], [card('Piece B', { cmc: mv(1) })]);
  };

  it('reads the average mana value: the loop lifts a fast deck past its target, not a slow one', () => {
    const fastDeck = run(true);
    expect(fastDeck.repairs).toEqual([]);
    expect(fastDeck.bracketBlocked).toBe(1);
    expect(fastDeck.leftOut.map((f) => f.message)).toEqual([
      'Left out the Piece A + Piece B combo: it would lift the deck past your target bracket.',
    ]);
    expect(run(false).repairs.map((r) => r.added)).toEqual(['Piece B']);
  });

  it('counts a combo this step completed that the detection never listed', () => {
    // One three-card combo counts half toward the combo floor; two of them fire it
    // (Bracket 3). Each passes alone; the second must see the first.
    const held = ['A1', 'A2', 'B1', 'B2', 'Flex 1', 'Flex 2'].map((n) => card(n));
    const rates = { A1: 30, A2: 30, B1: 30, B2: 30, 'Flex 1': 1, 'Flex 2': 2, P1: 30, P2: 30 };
    const state = makeState(held, rates, null, { targetBracket: 2 });
    const seeds = [
      nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']),
      nearMiss('s2', ['B1', 'B2', 'P2'], ['P2']),
    ];
    const result = completeSeeds(state, seeds, [card('P1'), card('P2')], { detected: [] });
    expect(result.repairs.map((r) => r.added)).toEqual(['P1']);
    expect(result.bracketBlocked).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the B1 + B2 + P2 combo: it would lift the deck past your target bracket.',
    ]);
  });

  it('counts a page combo the piece completes on the side, listed or not', () => {
    // P1 finishes the seed and, with B1 held, the page's B1 + P1 too: a two-card
    // combo floors the deck at Bracket 4. (E1153: a side three-card line through P1
    // would share P1 with the seed, one line, and set no floor.)
    const held = ['A1', 'A2', 'B1', 'Flex 1'].map((n) => card(n));
    const rates = { A1: 30, A2: 30, B1: 30, 'Flex 1': 1, P1: 30 };
    const state = makeState(held, rates, null, { targetBracket: 2 });
    state.combos = [asCombo(nearMiss('side', ['B1', 'P1'], ['P1']))];
    const seed = nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']);
    const result = completeSeeds(state, [seed], [card('P1')], { detected: [] });
    expect(result.repairs).toEqual([]);
    expect(result.bracketBlocked).toBe(1);
  });
});

// E1135: the bracket guard's per-card ceilings, with the guard the generator builds
// for the target (bracketCeilings: Bracket 3 allows three Game Changers). They are
// counted on the planned deck and its commanders, never on the guard's running
// count, which keeps every card the build picked, including ones a later pass cut.
describe('seedCompletionPhase: the bracket guard', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const gcState = (held: string[], gcs: string[]) => {
    const rates: Record<string, number> = { A1: 30, A2: 30, B1: 30, B2: 30, Flex: 1, 'Flex 2': 2 };
    for (const n of held) rates[n] ??= 30;
    const deck = [...held, 'A1', 'A2', 'Flex', 'Flex 2'].map((n) => card(n));
    const state = makeState(deck, rates, null, { targetBracket: 3 });
    for (const n of gcs) state.gameChangerNames.add(n);
    return state;
  };
  // E1153: Bracket 3 refuses a counted two-card combo, so the seeds are Core-tagged
  // loops (no floor) and only the Game Changer ceiling decides.
  const seeds = [
    { ...nearMiss('s1', ['A1', 'B1'], ['B1']), bracketTag: 'C' },
    { ...nearMiss('s2', ['A2', 'B2'], ['B2']), bracketTag: 'C' },
  ];
  const run = (state: GenerationState, guard: BracketGuard) =>
    seedCompletionPhase(state, {
      candidates: seeds.map(asCombo),
      slots: 2,
      detectedCombos: seeds,
      seedCards: new Map([card('B1'), card('B2')].map((c) => [c.name, c])),
      budgetTracker: null,
      bracketGuard: guard,
    });

  it('a Game Changer the build picked and a later pass cut no longer counts', () => {
    // The deck holds one Game Changer; the guard also counted one a later pass cut.
    // B1 and B2 bring the deck to three, the most Bracket 3 allows: both go in.
    const state = gcState(['GC Held'], ['GC Held', 'GC Cut', 'B1', 'B2']);
    const guard = new BracketGuard(bracketCeilings(3), state.gameChangerNames);
    guard.record('GC Held');
    guard.record('GC Cut');
    const result = run(state, guard);
    expect(result.repairs.map((r) => r.added)).toEqual(['B1', 'B2']);
    expect(result.leftOut).toEqual([]);
    expect(result.bracketBlocked).toBe(0);
  });

  it('refuses a piece only when the deck itself would hold more than the ceiling', () => {
    // The deck already holds four Game Changers (a build past its target), so the
    // estimate reads Bracket 4 before and after and lets B1 in. The guard, counted on
    // the deck, refuses it. B2 is no Game Changer and goes in.
    const four = ['GC 1', 'GC 2', 'GC 3', 'GC 4'];
    const state = gcState(four, [...four, 'B1']);
    const result = run(state, new BracketGuard(bracketCeilings(3), state.gameChangerNames));
    expect(result.repairs.map((r) => r.added)).toEqual(['B2']);
    expect(result.bracketBlocked).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the A1 + B1 combo: with B1, the deck would hold more Game Changers than your target bracket allows.',
    ]);
  });

  it('counts the planned deck: a Game Changer cut for a Game Changer piece holds the count', () => {
    // Three Game Changers, the ceiling, and the only legal cut is one of them: the
    // planned deck still holds three, so B1 goes in. The running count plus the add
    // would have read four.
    const three = ['GC 1', 'GC 2', 'GC 3'];
    const rates: Record<string, number> = { A1: 30, B1: 30, 'GC 1': 5, 'GC 2': 30, 'GC 3': 30 };
    const state = makeState(
      [...three, 'A1'].map((n) => card(n)),
      rates,
      null,
      { targetBracket: 3 }
    );
    for (const n of [...three, 'B1']) state.gameChangerNames.add(n);
    const guard = new BracketGuard(bracketCeilings(3), state.gameChangerNames);
    for (const n of three) guard.record(n);
    const result = seedCompletionPhase(state, {
      candidates: [asCombo(seeds[0])],
      slots: 1,
      detectedCombos: [seeds[0]],
      seedCards: new Map([['B1', card('B1')]]),
      budgetTracker: null,
      bracketGuard: guard,
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['GC 1', 'B1']]);
  });

  it('counts a commander that is a Game Changer, as the estimate does', () => {
    // A Ruthless two-card combo the deck holds already floors it at Bracket 4, so the
    // estimate lets B1 in. Two Game Changers in the deck, one in the command zone: B1
    // makes four, past the ceiling. Counted without the commander it would be three.
    const deck = ['GC 1', 'GC 2', 'R1', 'R2', 'A1', 'Flex'].map((n) => card(n));
    const state = makeState(
      deck,
      { 'GC 1': 30, 'GC 2': 30, R1: 30, R2: 30, A1: 30, Flex: 1, B1: 30 },
      null,
      { targetBracket: 3 }
    );
    state.combos = [asCombo({ ...nearMiss('ruthless', ['R1', 'R2'], []), bracketTag: 'R' })];
    for (const n of ['GC 1', 'GC 2', 'Commander', 'B1']) state.gameChangerNames.add(n);
    const result = seedCompletionPhase(state, {
      candidates: [asCombo(seeds[0])],
      slots: 1,
      detectedCombos: [seeds[0]],
      seedCards: new Map([['B1', card('B1')]]),
      budgetTracker: null,
      bracketGuard: new BracketGuard(bracketCeilings(3), state.gameChangerNames),
    });
    expect(result.repairs).toEqual([]);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the A1 + B1 combo: with B1, the deck would hold more Game Changers than your target bracket allows.',
    ]);
  });
});

describe('seedCompletionPhase: a card this step cut', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  it('a fallback that needs it says it made room for another combo', () => {
    // The page lists the seed twice under two ids: the second fills no slot, so the
    // fallback is the one tried for it. The seed's cut, X, is a fallback piece.
    const held = ['A', 'X', 'Flex'].map((n) => card(n));
    const state = makeState(held, { A: 30, X: 1, Flex: 20, B: 30, Y: 30 });
    const seed = nearMiss('s1', ['A', 'B'], ['B']);
    const result = completeSeeds(
      state,
      [seed, { ...seed, comboId: 's1-again' }],
      [card('B'), card('Y')],
      { fallbacks: [nearMiss('f1', ['X', 'Y'], ['Y'])] }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['X', 'B']]);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the X + Y combo: X made room for another combo.',
    ]);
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
    const { seeds, fallbacks } = await chooseSeeds(state, input(state), new Map(), fetch);
    expect(seeds.map((s) => s.combo.comboId)).toEqual(['c0', 'c1']);
    // The rest of the fetched block, in rank order, is what a refused seed falls to.
    expect(fallbacks.map((s) => s.combo.comboId)).toEqual(
      Array.from({ length: 8 }, (_, i) => `c${i + 2}`)
    );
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

  it('passes over combos three pieces short of the deck and reaches one a card short', async () => {
    // The scoring reads the cards seated before the build (none here), so every
    // combo looks three short to it; the deck now holds H1 and H2.
    const three = (i: number, names: string[]): EDHRECCombo =>
      ({
        ...combo(i),
        comboId: `t${i}`,
        cards: names.map((name) => ({ name, id: name })),
        cardCount: 3,
      }) as EDHRECCombo;
    const far = Array.from({ length: 12 }, (_, i) => three(i, [`X${i}`, `Y${i}`, `Z${i}`]));
    const near = three(12, ['H1', 'H2', 'P']);
    const all = [...far, near];
    const pageRates = Object.fromEntries(
      all.flatMap((c) => c.cards.map((p) => [p.name, { name: p.name, inclusion: 30 }]))
    );
    const state = makeState([card('H1'), card('H2'), card('Flex')], {
      H1: 30,
      H2: 30,
      Flex: 1,
      P: 30,
    });
    const fetch = async (n: string[]) => new Map(n.map((x) => [x, card(x)]));
    const chosen = await chooseSeeds(
      state,
      {
        ...input(state),
        combos: all,
        edhrecData: {
          cardlists: { allNonLand: Object.values(pageRates), lands: [] },
        } as unknown as GenerationState['edhrecData'],
      },
      new Map(),
      fetch
    );
    expect(chosen.seeds.map((s) => s.combo.comboId)).toEqual(['t12']);
    const result = seedCompletionPhase(state, {
      candidates: chosen.seeds.map((s) => s.combo),
      slots: chosen.seeds.length,
      detectedCombos: [],
      seedCards: chosen.seedCards,
      budgetTracker: null,
      bracketGuard: undefined,
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Flex', 'P']]);
  });
});

// E1135: a tie at the same tier and rate goes by name, not by deck position.
describe('seedCompletionPhase: a tie goes by name, whatever the deck order', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });
  const seed = () => nearMiss('s1', ['Piece A', 'Piece B'], ['Piece B']);

  it('two off-page cards, both at 0%: the same card goes in either order', () => {
    const run = (order: string[]) => {
      const state = makeState(
        ['Piece A', ...order].map((n) => card(n)),
        { 'Piece A': 30, 'Piece B': 30 }
      );
      return complete(state, [seed()], [card('Piece B')]).repairs.map((r) => r.cut);
    };
    expect(run(['Zulaport Off Page', 'Arcane Off Page'])).toEqual(['Arcane Off Page']);
    expect(run(['Arcane Off Page', 'Zulaport Off Page'])).toEqual(['Arcane Off Page']);
  });

  it('two singled-out cards at the same rate: the same card goes in either order', () => {
    const run = (order: string[]) => {
      const rates: Record<string, number | Partial<EDHRECCard>> = { 'Piece A': 30, 'Piece B': 30 };
      for (const n of order) rates[n] = { inclusion: 12, isThemeSynergyCard: false };
      const state = makeState(
        ['Piece A', ...order].map((n) => card(n, { isThemeSynergyCard: true })),
        rates
      );
      return complete(state, [seed()], [card('Piece B')]).repairs.map((r) => r.cut);
    };
    expect(run(['Theme Z', 'Theme A'])).toEqual(['Theme A']);
    expect(run(['Theme A', 'Theme Z'])).toEqual(['Theme A']);
  });

  it('the name is the last key: a lower rate still goes first', () => {
    const state = makeState(
      ['Piece A', 'Aaa Played More', 'Zzz Played Less'].map((n) => card(n)),
      {
        'Piece A': 30,
        'Piece B': 30,
        'Aaa Played More': 9,
        'Zzz Played Less': 8,
      }
    );
    expect(complete(state, [seed()], [card('Piece B')]).repairs.map((r) => r.cut)).toEqual([
      'Zzz Played Less',
    ]);
  });

  it('names compare by code unit, not by locale', () => {
    // An uppercase letter sorts before every lowercase one by code unit; a locale
    // compare puts "a" first.
    const state = makeState(
      ['Piece A', 'b card', 'Z card'].map((n) => card(n)),
      {
        'Piece A': 30,
        'Piece B': 30,
      }
    );
    expect(complete(state, [seed()], [card('Piece B')]).repairs.map((r) => r.cut)).toEqual([
      'Z card',
    ]);
  });
});

// E1135: a refused seed waits for nothing, so its pieces are no longer held for it.
describe("seedCompletionPhase: a refused seed's pieces", () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  it('are cut before a card played more, once the seed is refused', () => {
    // S1 is refused (its piece never loaded). Its held piece Weak (2%) is a piece of
    // a combo the deck will not hold, so it makes room for the fallback, not Strong.
    const state = makeState(
      ['Weak', 'Strong', 'F1'].map((n) => card(n)),
      {
        Weak: 2,
        Strong: 25,
        F1: 30,
        'S1 Piece': 30,
        F2: 30,
      }
    );
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Weak', 'S1 Piece'], ['S1 Piece'])],
      [card('F2')],
      { fallbacks: [nearMiss('f', ['F1', 'F2'], ['F2'])] }
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Weak', 'F2']]);
    expect(names(state)).toContain('Strong');
    // The refusal still reads true of the final deck: S1 is out for its piece.
    expect(result.leftOut).toEqual([]);
  });

  it('stay held while another seed that shares them still waits its turn', () => {
    // S1 is refused; S3 shares its piece Shared and has not been tried when S2 makes
    // room, so Shared stays and Mid goes. S3 then makes room with Hi.
    const state = makeState(
      ['Shared', 'A', 'Mid', 'Hi'].map((n) => card(n)),
      {
        Shared: 1,
        A: 30,
        Mid: 10,
        Hi: 20,
        P1: 30,
        P2: 30,
        P3: 30,
      }
    );
    const result = completeSeeds(
      state,
      [
        nearMiss('s1', ['Shared', 'P1'], ['P1']),
        nearMiss('s2', ['A', 'P2'], ['P2']),
        nearMiss('s3', ['Shared', 'P3'], ['P3']),
      ],
      [card('P2'), card('P3')] // P1 never loaded
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Mid', 'P2'],
      ['Hi', 'P3'],
    ]);
    expect(names(state)).toContain('Shared');
  });

  it('are released with a repeat listing of the refused seed', () => {
    // The page lists S1 twice; the repeat is never tried, so it holds nothing either.
    const state = makeState(
      ['Weak', 'Strong', 'F1'].map((n) => card(n)),
      {
        Weak: 2,
        Strong: 25,
        F1: 30,
        'S1 Piece': 30,
        F2: 30,
      }
    );
    const s1 = nearMiss('s1', ['Weak', 'S1 Piece'], ['S1 Piece']);
    const result = completeSeeds(state, [s1, { ...s1, comboId: 's1-again' }], [card('F2')], {
      fallbacks: [nearMiss('f', ['F1', 'F2'], ['F2'])],
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Weak', 'F2']]);
  });
});

// E1135: only the seeds share the cumulative bracket check. A fallback stands in for
// a refused seed and is judged by the completion on the real deck.
describe('chooseSeeds + seedCompletionPhase: fallbacks at every target', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const tri = (id: string, names: string[], rank: number): EDHRECCombo =>
    ({
      comboId: id,
      cards: names.map((name) => ({ name, id: name })),
      results: ['Infinite mana'],
      deckCount: 100,
      rank,
      bracket: 3,
      bracketTag: 'S',
      prereqCount: 0,
      cardCount: 3,
      href: null,
    }) as EDHRECCombo;
  // Eight three-card combos, each two held pieces and one missing; four of the
  // missing pieces are Game Changers (G1-G4). Ranked c1 first.
  const missing = ['G1', 'G2', 'P3', 'G3', 'P5', 'G4', 'P7', 'P8'];
  const COMBOS = missing.map((m, i) =>
    tri(`c${i + 1}`, [`H${2 * i + 1}`, `H${2 * i + 2}`, m], i + 1)
  );
  const GCS = ['G1', 'G2', 'G3', 'G4'];
  const pageRates = (): Record<string, number> => {
    const rates: Record<string, number> = {};
    for (const c of COMBOS) for (const p of c.cards) rates[p.name] = 30;
    for (let i = 1; i <= 20; i++) rates[`Flex ${String(i).padStart(2, '0')}`] = i;
    return rates;
  };
  const build = (target: GenerationState['cfg']['targetBracket']) => {
    const rates = pageRates();
    const held = [
      ...COMBOS.flatMap((c) => c.cards.slice(0, 2).map((p) => p.name)),
      ...Object.keys(rates).filter((n) => n.startsWith('Flex')),
    ];
    const state = makeState(
      held.map((n) => card(n)),
      rates,
      null,
      { targetBracket: target }
    );
    for (const n of GCS) state.gameChangerNames.add(n);
    state.combos = COMBOS;
    (state.edhrecData!.cardlists as { lands: EDHRECCard[] }).lands = [];
    return state;
  };
  const input = (state: GenerationState) => ({
    combos: COMBOS,
    edhrecData: state.edhrecData,
    dataSource: 'base' as const,
    commanderNames: ['Commander'],
    seatedNames: new Set<string>(),
    comboCount: 2,
    targetBracket: state.cfg.targetBracket,
    deckSize: 99,
    bannedCards: new Set<string>(),
    gameChangerNames: state.gameChangerNames,
  });
  const verdict = (state: GenerationState) => {
    const cards = Object.values(state.categories).flat();
    const inDeck = new Set([...cards.map((c) => c.name), 'Commander']);
    const whole = state.combos
      .filter((c) => c.cards.every((p) => inDeck.has(p.name)))
      .map((c): DetectedCombo => ({
        comboId: c.comboId,
        cards: c.cards.map((p) => p.name),
        results: c.results,
        isComplete: true,
        missingCards: [],
        deckCount: c.deckCount,
        bracket: c.bracket,
        bracketTag: c.bracketTag ?? null,
        cardCount: c.cardCount,
      }));
    return estimateBracket(
      [...inDeck],
      whole,
      calculateStats(state.categories).averageCmc,
      undefined,
      undefined,
      state.gameChangerNames,
      ['Commander']
    ).bracket;
  };
  const gcCount = (state: GenerationState) =>
    Object.values(state.categories)
      .flat()
      .filter((c) => GCS.includes(c.name)).length;
  // The two best-ranked combos are refused (their pieces won't load), so the
  // fallbacks are what fills their slots.
  const run = async (target: GenerationState['cfg']['targetBracket']) => {
    const state = build(target);
    const chosen = await chooseSeeds(state, input(state), new Map(), async (n) => {
      return new Map(n.map((x) => [x, card(x)]));
    });
    const before = { bracket: verdict(state), gcs: gcCount(state) };
    const ceilings = bracketCeilings(target);
    const result = seedCompletionPhase(state, {
      candidates: [...chosen.seeds, ...chosen.fallbacks].map((s) => s.combo),
      slots: chosen.seeds.length,
      detectedCombos: [],
      seedCards: new Map([...chosen.seedCards].filter(([n]) => n !== 'G1' && n !== 'G2')),
      budgetTracker: null,
      bracketGuard: ceilingsAreOpen(ceilings)
        ? undefined
        : new BracketGuard(ceilings, state.gameChangerNames),
    });
    return {
      state,
      chosen,
      result,
      before,
      after: { bracket: verdict(state), gcs: gcCount(state) },
    };
  };

  it('a fallback takes the room a refused seed held (Bracket 3)', async () => {
    // The seeds are c1-c5 (G1, G2 and G3: three Game Changers). c6's G4 makes four
    // with every seed counted, so it used to be no fallback. c1 and c2 are refused,
    // and with G3 and G4 the deck holds two: c6 fills a slot.
    const { chosen, result, after } = await run(3);
    expect(chosen.seeds.map((s) => s.combo.comboId)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
    expect(chosen.fallbacks.map((s) => s.combo.comboId)).toEqual(['c6', 'c7', 'c8']);
    // Four swaps is the most the step makes (MAX_SEED_SWAPS), so c7 waits.
    expect(result.repairs.map((r) => r.added)).toEqual(['P3', 'G3', 'P5', 'G4']);
    expect(after.gcs).toBe(2);
    expect(after.bracket).toBeLessThanOrEqual(3);
  });

  it.each([1, 2, 3, 4, 5, 'all', undefined] as const)(
    'target %s: no fallback takes the deck past the target or a ceiling, slots and tried-once hold',
    async (target) => {
      const { chosen, result, before, after } = await run(target);
      if (target === 1 || target === 2) {
        // Bracket 1-2 seed one lone three-card combo at most (two would floor the
        // deck at 3), and none with a Game Changer piece (E1142).
        expect(chosen.seeds.length).toBeLessThanOrEqual(1);
        for (const s of chosen.seeds)
          expect(s.combo.cards.some((p) => GCS.includes(p.name))).toBe(false);
      }
      if (typeof target === 'number') {
        expect(after.bracket).toBeLessThanOrEqual(Math.max(target, before.bracket));
        const ceiling = bracketCeilings(target).gameChangers;
        expect(after.gcs).toBeLessThanOrEqual(Math.max(ceiling, before.gcs));
      }
      // At most one completion per slot, and each combo at most once.
      const completed = result.repairs.map((r) => r.reason);
      expect(completed.length).toBeLessThanOrEqual(chosen.seeds.length);
      expect(new Set(result.repairs.map((r) => r.added)).size).toBe(result.repairs.length);
      const ids = (result.detectedCombos ?? []).filter((d) => d.isComplete).map((d) => d.comboId);
      expect(new Set(ids).size).toBe(ids.length);
    }
  );

  it('a fallback that would lift the deck past the target is refused on the real deck', async () => {
    // Bracket 3 with two Game Changers already held: G3 makes three, G4 would make
    // four. The completion's own estimate refuses c6.
    const state = build(3);
    for (const n of ['GC Held 1', 'GC Held 2']) {
      state.gameChangerNames.add(n);
      state.categories.synergy.push(card(n));
      // Played by most decks, so neither is the cut that makes room.
      state.edhrecData!.cardlists.allNonLand.push({ name: n, inclusion: 45 } as EDHRECCard);
      state.usedNames.add(n);
    }
    const chosen = await chooseSeeds(
      state,
      input(state),
      new Map(),
      async (n) => new Map(n.map((x) => [x, card(x)]))
    );
    const result = seedCompletionPhase(state, {
      candidates: [...chosen.seeds, ...chosen.fallbacks].map((s) => s.combo),
      slots: chosen.seeds.length,
      detectedCombos: [],
      seedCards: new Map([...chosen.seedCards].filter(([n]) => n !== 'G1' && n !== 'G2')),
      budgetTracker: null,
      bracketGuard: new BracketGuard(bracketCeilings(3), state.gameChangerNames),
    });
    expect(result.repairs.map((r) => r.added)).not.toContain('G4');
    expect(gcCount(state) + 2).toBeLessThanOrEqual(3);
  });
});

// E1135: the final list (the step's, then finalComboList as deckGenerator.ts runs
// it) holds every page combo the deck holds whole, as the step's own decisions read
// it, so the grade and the report read the same combos.
describe('seedCompletionPhase: the final combo list', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const sideState = () => {
    const held = ['A1', 'A2', 'B1', 'B2', 'Flex 1'].map((n) => card(n));
    return makeState(held, { A1: 30, A2: 30, B1: 30, B2: 30, 'Flex 1': 1, P1: 30 });
  };

  it('lists a page combo the step made whole on the side', () => {
    // The step lists the seed it completed; the page's combo joins after.
    // The seed's piece P1 also makes the page's B1 + B2 + P1 whole.
    const state = sideState();
    state.combos = [asCombo(nearMiss('side', ['B1', 'B2', 'P1'], ['P1']))];
    const seed = nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']);
    const result = completeSeeds(state, [seed], [card('P1')], { detected: [] });
    expect(result.repairs.map((r) => r.added)).toEqual(['P1']);
    expect(names(state)).toEqual(expect.arrayContaining(['B1', 'B2', 'P1']));
    expect((result.detectedCombos ?? []).map((d) => d.comboId)).toEqual(['s1']);
    const listed = finalComboList(result.detectedCombos, state) ?? [];
    expect(listed.map((d) => d.comboId)).toEqual(['s1', 'side']);
    expect(listed.every((d) => d.isComplete && d.missingCards.length === 0)).toBe(true);
  });

  it('lists a card set once: the most-played page listing, never a second copy', () => {
    const state = sideState();
    state.combos = [
      { ...asCombo(nearMiss('side-a', ['B1', 'B2', 'P1'], ['P1'])), deckCount: 10 },
      { ...asCombo(nearMiss('side-b', ['P1', 'B2', 'B1'], ['P1'])), deckCount: 90 },
      // The seed's own card set, listed by the page under another id.
      { ...asCombo(nearMiss('s1-page', ['A2', 'A1', 'P1'], ['P1'])), deckCount: 500 },
    ];
    const seed = nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']);
    const result = completeSeeds(state, [seed], [card('P1')], { detected: [] });
    expect((finalComboList(result.detectedCombos, state) ?? []).map((d) => d.comboId)).toEqual([
      's1',
      'side-b',
    ]);
  });

  it('adds nothing already listed and nothing the deck does not hold whole', () => {
    const state = sideState();
    const side = nearMiss('side', ['B1', 'B2', 'P1'], ['P1']);
    state.combos = [asCombo(side), asCombo(nearMiss('far', ['B1', 'Q1', 'Q2'], ['Q1', 'Q2']))];
    const seed = nearMiss('s1', ['A1', 'A2', 'P1'], ['P1']);
    const result = completeSeeds(state, [seed], [card('P1')], { detected: [seed, side] });
    expect((finalComboList(result.detectedCombos, state) ?? []).map((d) => d.comboId)).toEqual([
      's1',
      'side',
    ]);
  });

  it('lists a whole page combo the detection lacks even when the step swaps nothing', () => {
    // Already whole, the seed fills its slot with no swap; the list still reads it.
    const state = sideState();
    const seed = nearMiss('s1', ['A1', 'A2'], []);
    state.combos = [asCombo(seed), asCombo(nearMiss('whole', ['B1', 'B2'], []))];
    const result = completeSeeds(state, [seed], [], { detected: [] });
    expect(result.repairs).toEqual([]);
    expect((finalComboList(result.detectedCombos, state) ?? []).map((d) => d.comboId)).toEqual([
      's1',
      'whole',
    ]);
  });
});

// E1135: a refused plan is not the last word. The next cut in the same order is
// tried, a tie with the chosen cut or a card played less than the piece.
describe('seedCompletionPhase: a refused plan tries the next cut in the order', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const priced = (name: string, usd: string) => card(name, { prices: { usd } });
  // The Krenko shape at a $50 budget: four off-page cards at 0%, the three that sort
  // first too cheap a cut for a $0.46 piece; the deck costs $49.83.
  const krenko = (order: string[], lastPrice = '0.37') => {
    const cards: Record<string, ScryfallCard> = {
      'Off A': priced('Off A', '0.10'),
      'Off B': priced('Off B', '0.25'),
      'Off C': priced('Off C', '0.16'),
      'Off D': priced('Off D', lastPrice),
      Skirk: priced('Skirk', '0.28'),
      Engine: priced('Engine', (49.83 - 0.1 - 0.25 - 0.16 - Number(lastPrice) - 0.28).toFixed(2)),
    };
    const state = makeState(
      order.map((n) => cards[n]),
      { Skirk: 86, Engine: 30, Rising: 25 },
      null,
      { deckBudget: 50 }
    );
    return completeSeeds(
      state,
      [nearMiss('s1', ['Skirk', 'Rising', 'Commander'], ['Rising'])],
      [priced('Rising', '0.46')]
    );
  };
  const ORDER = ['Off A', 'Off B', 'Off C', 'Off D', 'Skirk', 'Engine'];

  it('completes the combo with the tied cut the budget can take', () => {
    const result = krenko(ORDER);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Off D', 'Rising']]);
    expect(result.leftOut).toEqual([]);
    expect(result.budgetSkipped).toBe(0);
  });

  it('takes the same cut whatever order the deck holds its cards in', () => {
    for (const order of [
      [...ORDER].reverse(),
      ['Engine', 'Off C', 'Skirk', 'Off D', 'Off A', 'Off B'],
    ])
      expect(krenko(order).repairs.map((r) => r.cut)).toEqual(['Off D']);
  });

  it('refuses on budget, truly, when no cut it may take is affordable', () => {
    // Every off-page cut is too cheap. Engine (30%) would pay for it but is played
    // more than the piece (25%): never cut to save money.
    const result = krenko(ORDER, '0.20');
    expect(result.repairs).toEqual([]);
    expect(result.budgetSkipped).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Skirk + Rising + Commander combo: it would go past your budget.',
    ]);
  });

  it('moves on to a card played more than the first cut but less than the piece', () => {
    const state = makeState(
      [
        priced('Off A', '0.10'),
        priced('Low', '1.00'),
        priced('Skirk', '0.28'),
        priced('Engine', '48.00'),
      ],
      { Skirk: 86, Engine: 30, Low: 10, Rising: 25 },
      null,
      { deckBudget: 50 }
    );
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Skirk', 'Rising', 'Commander'], ['Rising'])],
      [priced('Rising', '1.50')]
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Low', 'Rising']]);
  });

  it('a Game Changer cut keeps a Game Changer piece inside the target bracket', () => {
    // Bracket 3 with three Game Changers held. Cutting Flex (1%) would make four
    // (Bracket 4), so the next cut goes: GC 1, played less than the piece.
    const three = ['GC 1', 'GC 2', 'GC 3'];
    const state = makeState(
      [...three, 'A1', 'Flex'].map((n) => card(n)),
      { A1: 30, B1: 30, Flex: 1, 'GC 1': 5, 'GC 2': 35, 'GC 3': 35 },
      null,
      { targetBracket: 3 }
    );
    for (const n of [...three, 'B1']) state.gameChangerNames.add(n);
    // E1153: Core-tagged, so Bracket 3's two-card combo rule stays out of it.
    const seed = { ...nearMiss('s1', ['A1', 'B1'], ['B1']), bracketTag: 'C' };
    const result = seedCompletionPhase(state, {
      candidates: [asCombo(seed)],
      slots: 1,
      detectedCombos: [seed],
      seedCards: new Map([['B1', card('B1')]]),
      budgetTracker: null,
      bracketGuard: new BracketGuard(bracketCeilings(3), state.gameChangerNames),
    });
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['GC 1', 'B1']]);
    expect(result.bracketBlocked).toBe(0);
  });
});

// E1135: what one combo may cost. Generation runs in the browser on phones, so the
// walk over the cut order stops at MAX_PLANS plans and six whole-deck estimates,
// however many cuts tie.
describe('seedCompletionPhase: the cost of a refused combo is bounded', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const priced = (name: string, usd: string) => card(name, { prices: { usd } });
  const offs = (n: number, usd = '0.10') =>
    Array.from({ length: n }, (_, i) => priced(`Off ${String(i).padStart(2, '0')}`, usd));
  // Forty off-page cards at 0% (all tied), three Game Changers (Bracket 3) and a
  // combo two pieces short, one of them a fourth Game Changer.
  const tiedDeck = (cfg: Partial<GenerationState['cfg']>, pieceUsd = '1.00') => {
    const gcs = ['GC A', 'GC B', 'GC C'];
    const held = [card('Line'), ...gcs.map((n) => card(n)), ...offs(40)];
    const state = makeState(
      held,
      { Line: 30, 'GC A': 35, 'GC B': 35, 'GC C': 35, P: 25, GP: 25 },
      null,
      cfg
    );
    for (const n of [...gcs, 'GP']) state.gameChangerNames.add(n);
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'P', 'GP'], ['P', 'GP'])],
      [priced('P', pieceUsd), priced('GP', pieceUsd)]
    );
    return { state, result };
  };

  it('stops at six estimates when every plan lifts the deck past the target', () => {
    const { result } = tiedDeck({ targetBracket: 3 });
    expect(result.repairs).toEqual([]);
    expect(result.work.estimates).toBe(6);
    expect(result.work.plans).toBeLessThanOrEqual(8);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Line + P + GP combo: it would lift the deck past your target bracket.',
    ]);
  });

  it('stops at eight plans when every plan is past the budget, and says so', () => {
    const { state, result } = tiedDeck({ deckBudget: 9 }, '9.00');
    const total = Object.values(state.categories)
      .flat()
      .reduce((sum, c) => sum + Number(c.prices?.usd), 0);
    expect(total).toBeCloseTo(8, 5); // $8.00 held, $1.00 of room
    expect(result.repairs).toEqual([]);
    expect(result.work).toEqual({ plans: 8, estimates: 0, retries: 0 });
    expect(result.budgetSkipped).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Line + P + GP combo: it would go past your budget.',
    ]);
  });

  it('weighs two cuts once whichever piece each makes room for', () => {
    // Three tied cuts and two pieces: six ordered plans, three decks, all too dear.
    // The last branch, whose plans were all weighed already, counts once.
    const state = makeState([card('Line'), ...offs(3)], { Line: 30, P: 25, Q: 25 }, null, {
      deckBudget: 4,
    });
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'P', 'Q'], ['P', 'Q'])],
      [priced('P', '5.00'), priced('Q', '5.00')]
    );
    expect(result.work).toEqual({ plans: 4, estimates: 0, retries: 0 });
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the Line + P + Q combo: it would go past your budget.',
    ]);
  });

  it('estimates the deck as it is once per combo, and only when a plan reads past the target', () => {
    // One cut, one plan, inside the target: the plan's own estimate is the only one.
    const state = makeState([card('Line'), card('Flex')], { Line: 30, Flex: 1, P: 30 }, null, {
      targetBracket: 3,
    });
    // E1153: Core-tagged, since Bracket 3 refuses a counted two-card combo.
    const seed = { ...nearMiss('s1', ['Line', 'P'], ['P']), bracketTag: 'C' };
    const result = completeSeeds(state, [seed], [card('P')]);
    expect(result.repairs.map((r) => r.added)).toEqual(['P']);
    expect(result.work).toEqual({ plans: 1, estimates: 1, retries: 0 });
  });
});

// E1135: a seed whose only cut was held for another seed waits on that seed. Once
// that seed is refused and lets the cut go, the first is tried again before any
// fallback, and what is disclosed is the reason the build acted on.
describe('seedCompletionPhase: a seed refused for a cut held for another seed', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const priced = (name: string, usd: string) => card(name, { prices: { usd } });
  // S1 needs P1; its only cut is Y, a piece of S2 (B is a must-include). S2's Q never
  // loads, so S2 is refused and lets Y go. F1 would cut Y too.
  const run = (p1Usd: string, cfg: Partial<GenerationState['cfg']> = {}, withFallback = true) => {
    const state = makeState(
      [priced('A', '1.00'), priced('Y', '0.10'), priced('B', '1.00')],
      { A: 30, Y: 1, B: 30, P1: 30, Q: 30, F: 30 },
      null,
      cfg
    );
    state.context.customization.mustIncludeCards = ['B'];
    const s1 = nearMiss('s1', ['A', 'P1'], ['P1']);
    const s2 = nearMiss('s2', ['Y', 'Q'], ['Q']);
    const f1 = nearMiss('f1', ['B', 'F'], ['F']);
    state.combos = [s1, s2, f1].map(asCombo);
    const result = completeSeeds(state, [s1, s2], [priced('P1', p1Usd), card('F')], {
      fallbacks: withFallback ? [f1] : [],
    });
    return { state, result };
  };

  it('is tried again once that seed is refused, and completes before the fallback is weighed', () => {
    const { state, result } = run('1.00');
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Y', 'P1']]);
    expect(names(state)).not.toContain('F');
    // S2's reason is a piece that never loaded: true whatever the deck holds, so it
    // stands, though S2's own Y later went to S1.
    expect(result.work.retries).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      "Left out the Y + Q combo: Q couldn't be loaded.",
    ]);
  });

  it("discloses the retry's reason, not the cut the other seed held", () => {
    // $2.10 held, a $3.20 budget: P1 for Y would end at $11.00.
    const { result } = run('9.00', { deckBudget: 3.2 }, false);
    expect(result.repairs).toEqual([]);
    expect(result.budgetSkipped).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the A + P1 combo: it would go past your budget.',
      "Left out the Y + Q combo: Q couldn't be loaded.",
    ]);
  });

  it('is tried again only when a piece its plans passed over is let go', () => {
    // Y is a must-include here, so S1's one plan cuts C, which the budget refuses. S2
    // lets Y go, but no plan of S1's passed over Y: one plan weighed, no second try.
    const state = makeState(
      [priced('A', '1.00'), priced('Y', '0.10'), priced('B', '1.00'), priced('C', '0.10')],
      { A: 30, Y: 1, B: 30, C: 0, P1: 30, Q: 30 },
      null,
      { deckBudget: 3.3 }
    );
    state.context.customization.mustIncludeCards = ['B', 'Y'];
    const s1 = nearMiss('s1', ['A', 'P1'], ['P1']);
    const s2 = nearMiss('s2', ['Y', 'Q'], ['Q']);
    const result = completeSeeds(state, [s1, s2], [priced('P1', '9.00')]);
    expect(result.work.plans).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the A + P1 combo: it would go past your budget.',
      "Left out the Y + Q combo: Q couldn't be loaded.",
    ]);
  });
});

// E1135: a template combo ("plus any instant", an id with `--`) the build seeds is
// counted as met, as the seed choice counts it (asComplete, comboSeeding.ts). Read as
// detection lists it, the estimator skips it and the combo slips under the target.
describe('seedCompletionPhase: a template combo counts as the seed choice counts it', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  // E1153: any counted two-card combo floors Bracket 4, so a Spicy two-card combo
  // the build completes lifts a Bracket 3 deck past its target.
  const run = (comboId: string) => {
    const held = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'T1', 'Flex'].map((n) => card(n));
    const rates = Object.fromEntries(held.map((c) => [c.name, c.name === 'Flex' ? 1 : 30]));
    const state = makeState(held, { ...rates, T2: 30 }, null, { targetBracket: 3 });
    const spicy = (id: string, cards: string[], missing: string[] = []) => ({
      ...nearMiss(id, cards, missing),
      bracketTag: 'S',
    });
    const fourth = spicy(comboId, ['T1', 'T2'], ['T2']);
    return completeSeeds(state, [fourth], [card('T2')]);
  };

  it('refuses a template two-card combo past Bracket 3', () => {
    const result = run('T1-T2--any-instant');
    expect(result.repairs).toEqual([]);
    expect(result.bracketBlocked).toBe(1);
    expect(result.leftOut.map((f) => f.message)).toEqual([
      'Left out the T1 + T2 combo: it would lift the deck past your target bracket.',
    ]);
  });

  it('refuses the same combo with no template the same way', () => {
    expect(run('T1-T2').bracketBlocked).toBe(1);
  });
});

// E1135: the retry walk (`plans`) with two pieces, and the refusal it names when
// plans fail on different checks.
describe('seedCompletionPhase: retries with two pieces and mixed refusals', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  const priced = (name: string, usd: string) => card(name, { prices: { usd } });

  it('finds the pair of cuts the budget can take', () => {
    // Three off-page cards at 0%. Off A + Off B pay $0.20 of $6.00; Off A + Off C pay
    // $5.10, and the deck has $1.00 of room.
    const held = [
      card('Line'),
      priced('Off A', '0.10'),
      priced('Off B', '0.10'),
      priced('Off C', '5.00'),
    ];
    const state = makeState(held, { Line: 30, P: 25, Q: 25 }, null, { deckBudget: 7.2 });
    const result = completeSeeds(
      state,
      [nearMiss('s1', ['Line', 'P', 'Q'], ['P', 'Q'])],
      [priced('P', '3.00'), priced('Q', '3.00')]
    );
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([
      ['Off A', 'P'],
      ['Off C', 'Q'],
    ]);
    expect(result.work.plans).toBe(2);
  });

  // Bracket 3 with three Game Changers held; the piece is a fourth. Of two off-page
  // cuts at 0%, one is too cheap for the budget and the other lifts the deck to
  // Bracket 4 (it keeps four Game Changers).
  const mixed = (offA: string, offB: string) => {
    const gcs = ['GC A', 'GC B', 'GC C'];
    const held = [
      card('Line'),
      ...gcs.map((n) => card(n)),
      priced('Off A', offA),
      priced('Off B', offB),
    ];
    const state = makeState(held, { Line: 30, 'GC A': 35, 'GC B': 35, 'GC C': 35, GP: 25 }, null, {
      targetBracket: 3,
      deckBudget: 6.5,
    });
    for (const n of [...gcs, 'GP']) state.gameChangerNames.add(n);
    return completeSeeds(state, [nearMiss('s1', ['Line', 'GP'], ['GP'])], [priced('GP', '2.00')]);
  };
  const BRACKET = 'Left out the Line + GP combo: it would lift the deck past your target bracket.';

  it('names the bracket when the first plan is past the budget and the next past the target', () => {
    const result = mixed('0.10', '1.90');
    expect(result.work.plans).toBe(2);
    expect(result.leftOut.map((f) => f.message)).toEqual([BRACKET]);
    expect([result.bracketBlocked, result.budgetSkipped]).toEqual([1, 0]);
  });

  it('names the bracket, not the last refusal, when the first plan is past the target', () => {
    const result = mixed('1.90', '0.10');
    expect(result.work.plans).toBe(2);
    expect(result.leftOut.map((f) => f.message)).toEqual([BRACKET]);
    expect([result.bracketBlocked, result.budgetSkipped]).toEqual([1, 0]);
  });
});

// E1135 (review): which refusals a release tries again. Only a refusal whose own
// plans passed over the released piece, and only when every other rule would have
// let that piece go.
describe('seedCompletionPhase: a release retries only the refusals that rested on it', () => {
  beforeEach(() => {
    ROLE.clear();
    SUBTYPE.clear();
  });

  it('never retries a seed refused before any plan, for a piece another seed passed over', () => {
    // S1's only cut is Y, held for S3: refused, having passed over Y. S2's Q never
    // loads: refused before any plan. S3's R never loads: S3 lets Y go, and S1 is
    // tried again and completes. S2 is not: no plan of its own passed over Y.
    const state = makeState([card('A'), card('Y'), card('B')], { A: 30, Y: 1, B: 30, P1: 30 });
    state.context.customization.mustIncludeCards = ['B'];
    const s1 = nearMiss('s1', ['A', 'P1'], ['P1']);
    const s2 = nearMiss('s2', ['B', 'Q'], ['Q']);
    const s3 = nearMiss('s3', ['Y', 'R'], ['R']);
    state.combos = [s1, s2, s3].map(asCombo);
    const result = completeSeeds(state, [s1, s2, s3], [card('P1')]);
    expect(result.repairs.map((r) => [r.cut, r.added])).toEqual([['Y', 'P1']]);
    expect(result.work.retries).toBe(1);
  });

  it('never retries for a held piece the other rules keep anyway', () => {
    // Y is held for S2 and is also a staple played more than P1: letting it go
    // changes no plan, so S2's refusal sends S1 back to nothing.
    const state = makeState([card('A'), card('Y'), card('B')], { A: 30, Y: 45, B: 30, P1: 30 });
    state.context.customization.mustIncludeCards = ['B'];
    const s1 = nearMiss('s1', ['A', 'P1'], ['P1']);
    const s2 = nearMiss('s2', ['Y', 'Q'], ['Q']);
    const result = completeSeeds(state, [s1, s2], [card('P1')]);
    expect(result.repairs).toEqual([]);
    expect(result.work.retries).toBe(0);
  });
});
