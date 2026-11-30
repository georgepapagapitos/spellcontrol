// E1061/E1063: a role's seats go to its best candidates over all six type
// passes. Each case below runs the passes the way generateDeckInner does
// (pick, then bump the role counts) on a pool built so the old pass-by-pass
// fill gets it wrong.
import { describe, it, expect } from 'vitest';
import {
  bumpRoleAndSubtypeCounts,
  pickEdhrecTypePass,
  type TypePass,
  type TypePassContext,
} from './typePassPick';
import { BudgetTracker } from '../budgetTracker';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import type { RoleKey, WipeScope } from '@/deck-builder/services/tagger/client';

function ec(name: string, inclusion: number, primary_type: string): EDHRECCard {
  return {
    name,
    sanitized: name.toLowerCase(),
    primary_type,
    inclusion,
    synergy: 0,
    num_decks: 100,
  };
}

function sc(card: EDHRECCard, usd?: string): ScryfallCard {
  return {
    id: card.name,
    oracle_id: card.name,
    name: card.name,
    cmc: 2,
    type_line: card.primary_type,
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: usd ? { usd } : {},
    legalities: { commander: 'legal' },
  };
}

const NO_ROLES: Record<RoleKey, number> = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };

function context(
  passes: TypePass[],
  roles: Record<string, RoleKey>,
  roleTargets: Record<RoleKey, number>,
  currentRoleCounts: Record<RoleKey, number> = { ...NO_ROLES },
  budget?: { tracker: BudgetTracker; usd: Record<string, string> }
): TypePassContext {
  const cards = passes.flatMap((p) => p.pool);
  return {
    cardMap: new Map(cards.map((c) => [c.name, sc(c, budget?.usd[c.name])])),
    usedNames: new Set(),
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    curveTargets: { 2: 99 },
    currentCurveCounts: {},
    bannedCards: new Set(),
    maxCardPrice: null,
    maxGameChangers: Infinity,
    gameChangerCount: { value: 0 },
    maxRarity: null,
    maxCmc: null,
    budgetTracker: budget?.tracker ?? null,
    collectionNames: undefined,
    currency: 'USD',
    gameChangerNames: new Set(),
    arenaOnly: false,
    strictCurve: false,
    collectionStrategy: 'full',
    collectionOwnedPercent: 100,
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    isCardAllowedBySynergyDependencies: () => true,
    liftTieBreak: new Map(),
    priceSanity: false,
    priceSanityDecided: new Set(),
    brewLevel: 0.5,
    roleTargets,
    strictRoles: false,
    cardRoleMap: new Map(Object.entries(roles)),
    cardCmcMap: new Map(cards.map((c) => [c.name, 2])),
    cardSubtypeMap: new Map(),
    currentRoleCounts,
    currentSubtypeCounts: {},
    roleCapOverflowCounts: {},
    roleCapStapleCounts: {},
    roleCapComboCounts: {},
    preferAsymmetricWipes: false,
    wipeAsymmetryDecided: new Set(),
    isOneSidedWipe: () => false,
    getWipeScope: () => ({}) as WipeScope,
    typeTargets: {},
    getComboBoosts: () => new Map(),
    withPackageBoosts: (boosts) => boosts,
    passes,
  };
}

/** The six-pass loop of generateDeckInner, reduced to pick + role bookkeeping. */
function runPasses(ctx: TypePassContext): string[] {
  const deck: string[] = [];
  for (const { type, pool, target } of ctx.passes) {
    const picked = pickEdhrecTypePass(ctx, type, pool, target, '', 0);
    bumpRoleAndSubtypeCounts(ctx, picked);
    deck.push(...picked.map((c) => c.name));
  }
  return deck;
}

describe('type passes fill a role with its best candidates (E1061/E1063)', () => {
  it('a weak role card in an early pass does not take the seat a better one holds in a later pass', () => {
    // Removal wants 1 card (cap 3). The creature pass comes first and holds
    // three 6% removal creatures; the instant pass holds a 38% removal spell.
    // Filled pass by pass, the creatures were boosted over 30% creatures, took
    // the role to its cap, and the cap then locked the 38% spell out.
    const creatures = [
      ec('Weak Remover A', 6, 'Creature'),
      ec('Weak Remover B', 6, 'Creature'),
      ec('Weak Remover C', 6, 'Creature'),
      ec('Payoff A', 30, 'Creature'),
      ec('Payoff B', 30, 'Creature'),
      ec('Payoff C', 30, 'Creature'),
    ];
    const instants = [ec('Best Removal', 38, 'Instant'), ec('Filler Instant', 10, 'Instant')];
    const ctx = context(
      [
        { type: 'Creature', pool: creatures, target: 3 },
        { type: 'Instant', pool: instants, target: 1 },
      ],
      {
        'Weak Remover A': 'removal',
        'Weak Remover B': 'removal',
        'Weak Remover C': 'removal',
        'Best Removal': 'removal',
      },
      { ...NO_ROLES, removal: 1 }
    );
    expect(runPasses(ctx).sort()).toEqual(['Best Removal', 'Payoff A', 'Payoff B', 'Payoff C']);
    expect(ctx.currentRoleCounts.removal).toBe(1);
  });

  // The Ur-Dragon's instant pass as E1063 found it: removal held 3 of its
  // seats and card draw 4 of 9 when the pass began, play rates from its page.
  function urDragonInstants(removalTarget: number): string[] {
    const instants = [
      ec('Path to Exile', 26.5, 'Instant'),
      ec("Assassin's Trophy", 17.1, 'Instant'),
      ec('Worldly Tutor', 14.5, 'Instant'),
      ec("Eladamri's Call", 6.6, 'Instant'),
    ];
    const ctx = context(
      [{ type: 'Instant', pool: instants, target: 3 }],
      {
        'Path to Exile': 'removal',
        "Assassin's Trophy": 'removal',
        'Worldly Tutor': 'cardDraw',
        "Eladamri's Call": 'cardDraw',
      },
      { ...NO_ROLES, removal: removalTarget, cardDraw: 9 },
      { ...NO_ROLES, removal: 3, cardDraw: 4 }
    );
    return runPasses(ctx).sort();
  }

  it('a role target one step lower does not trade a played card for a less played one in another role', () => {
    // With removal at 6 the pass seated Path, Trophy and Worldly Tutor. At 5
    // every removal card's boost fell 7.5 points below card draw's, and a 6.6%
    // Eladamri's Call took the slot of a 17.1% Assassin's Trophy.
    const best = ["Assassin's Trophy", 'Path to Exile', 'Worldly Tutor'];
    expect(urDragonInstants(6)).toEqual(best);
    expect(urDragonInstants(5)).toEqual(best);
  });

  it('a holder the pass cannot pay for hands its seat to the next candidate', () => {
    // $10 over 20 cards: the cap starts at $1.50 and drops to $1.29 once the
    // $1.40 draw spell is bought, so the $1.40 wipe that held the board-wipe
    // seat is skipped when its turn comes. The seat goes to the $0.50 wipe
    // instead of to nobody.
    const sorceries = [
      ec('Big Draw', 39, 'Sorcery'),
      ec('Costly Wrath', 38, 'Sorcery'),
      ec('Cheap Wrath', 7, 'Sorcery'),
      ec('Filler', 20, 'Sorcery'),
    ];
    const ctx = context(
      [{ type: 'Sorcery', pool: sorceries, target: 2 }],
      { 'Big Draw': 'cardDraw', 'Costly Wrath': 'boardwipe', 'Cheap Wrath': 'boardwipe' },
      { ...NO_ROLES, cardDraw: 1, boardwipe: 1 },
      { ...NO_ROLES },
      {
        tracker: new BudgetTracker(10, 20),
        usd: { 'Big Draw': '1.40', 'Costly Wrath': '1.40', 'Cheap Wrath': '0.50', Filler: '0.20' },
      }
    );
    expect(runPasses(ctx).sort()).toEqual(['Big Draw', 'Cheap Wrath']);
    expect(ctx.currentRoleCounts.boardwipe).toBe(1);
  });

  it('boosts only as many cards as the role has open seats', () => {
    // One removal seat is open (target 4, 3 held): Path holds it. Trophy is
    // not boosted over a more played card with no role.
    const instants = [
      ec('Path to Exile', 26.5, 'Instant'),
      ec("Assassin's Trophy", 17.1, 'Instant'),
      ec('Heroic Intervention', 30, 'Instant'),
    ];
    const ctx = context(
      [{ type: 'Instant', pool: instants, target: 2 }],
      { 'Path to Exile': 'removal', "Assassin's Trophy": 'removal' },
      { ...NO_ROLES, removal: 4 },
      { ...NO_ROLES, removal: 3 }
    );
    expect(runPasses(ctx).sort()).toEqual(['Heroic Intervention', 'Path to Exile']);
  });
});

describe('a budget pass keeps slots for staples only the shortage fill can pay for (E1061)', () => {
  // $10 over 20 slots: a pass's cap starts at $1.50, the shortage fill's is
  // $2.50 (BudgetTracker.relaxedCap). A $50 Krenko build got Battle Hymn and
  // Swiftfoot Boots only when an earlier pass happened to spend more, leaving
  // the later passes too poor to fill their slots with 0-12% cards.
  const instants = () => [
    ec('Battle Hymn', 52, 'Instant'),
    ec('Tutor', 30, 'Instant'),
    ec('Junk A', 8, 'Instant'),
    ec('Junk B', 6, 'Instant'),
  ];
  const usd = { 'Battle Hymn': '2.00', Tutor: '0.30', 'Junk A': '0.20', 'Junk B': '0.20' };

  it('leaves the slot of its weakest pick open for a priced-out staple', () => {
    const ctx = context(
      [{ type: 'Instant', pool: instants(), target: 3 }],
      {},
      { ...NO_ROLES },
      { ...NO_ROLES },
      { tracker: new BudgetTracker(10, 20), usd }
    );
    expect(runPasses(ctx).sort()).toEqual(['Junk A', 'Tutor']);
    // The card that sat the pass out is free for later phases.
    expect(ctx.usedNames.has('Junk B')).toBe(false);
  });

  it('a pick holding a role seat gives its slot only to a staple of its own role', () => {
    const ctx = context(
      [{ type: 'Instant', pool: instants(), target: 3 }],
      { 'Junk B': 'removal' },
      { ...NO_ROLES, removal: 1 },
      { ...NO_ROLES },
      { tracker: new BudgetTracker(10, 20), usd }
    );
    expect(runPasses(ctx).sort()).toEqual(['Junk B', 'Tutor']);
  });

  it('keeps every slot when the staple is out of reach of the shortage fill too', () => {
    const ctx = context(
      [{ type: 'Instant', pool: instants(), target: 3 }],
      {},
      { ...NO_ROLES },
      { ...NO_ROLES },
      { tracker: new BudgetTracker(10, 20), usd: { ...usd, 'Battle Hymn': '3.00' } }
    );
    expect(runPasses(ctx).sort()).toEqual(['Junk A', 'Junk B', 'Tutor']);
  });

  it('the creature pass keeps every slot (an open creature slot is refilled from Scryfall at once)', () => {
    const creatures = instants().map((c) => ({ ...c, primary_type: 'Creature' }));
    const ctx = context(
      [{ type: 'Creature', pool: creatures, target: 3 }],
      {},
      { ...NO_ROLES },
      { ...NO_ROLES },
      { tracker: new BudgetTracker(10, 20), usd }
    );
    expect(runPasses(ctx).sort()).toEqual(['Junk A', 'Junk B', 'Tutor']);
  });
});
