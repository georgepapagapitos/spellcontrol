// E68 phase 2 (mechanical split): the shared machinery behind generateDeckInner's
// six EDHREC-pool type passes (creature/instant/sorcery/artifact/enchantment/
// planeswalker). Extracted verbatim — see deckGenerator.ts's six call sites for
// everything that DIDN'T move here because it genuinely differs per pass:
//   - the unconditional "need X, pool has Y" debug log (planeswalker logs this
//     even when its own guard below skips the pick entirely)
//   - the planeswalker-only `pool.length > 0 && target > 0` guard
//   - the "got X from EDHREC" debug log — same text shape everywhere, but its
//     position relative to the categorization sink and the role/subtype bump
//     differs: creature logs it AFTER sink+bump, the other five log it BEFORE
//     (an existing quirk, not introduced by this split — preserved as-is)
//   - the categorization sink (creature pushes into categories.creatures
//     directly; instant/sorcery/artifact/enchantment go through
//     categorizeCards; planeswalker pushes into categories.utility directly)
//   - the creature-only immediate Scryfall top-up when the EDHREC pool falls
//     short of the ORIGINAL (pre-must-include-subtraction) target
import type { ScryfallCard, EDHRECCard, MaxRarity, CollectionStrategy } from '@/deck-builder/types';
import type { RoleKey, WipeScope } from '@/deck-builder/services/tagger/client';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import {
  isHighSynergyCard,
  pickFromPrefetchedWithCurve,
  priorityWithBoosts,
  stapleTierOn,
  STAPLE_INCLUSION_BAR,
} from '../cardPicking';
import { computeRoleBoosts, matchesExpectedType, stampRoleSubtypes } from '../categorize';
import {
  constrainsToCollection,
  exceedsMaxPrice,
  fitsColorIdentity,
  fitsSpellSlot,
  isOwnedBudgetExempt,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { hasCurveRoom } from '../curveUtils';
import { roleCapLimit } from '../roleCapAllowance';
import { fillWithScryfall, type FillHardGates } from '../scryfallFill';
import { wipeAsymmetryTieBreak, wipeScopeCollateralTieBreak } from '../wipeTieBreaks';
import { rankRoleSeats } from './roleSeats';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketGuard } from '../bracketGuard';

/** One of the six EDHREC-pool type passes: its type, its candidates, how many it seats. */
export interface TypePass {
  type: string;
  pool: EDHRECCard[];
  target: number;
}

/**
 * Everything the six EDHREC-pool type passes read (and, for the counters,
 * mutate) in common. Built ONCE in generateDeckInner right before the first
 * pass; the mutable counters/maps are shared BY REFERENCE across passes so
 * bookkeeping (currentRoleCounts, currentSubtypeCounts, currentCurveCounts,
 * gameChangerCount, roleCapOverflowCounts, priceSanityDecided,
 * wipeAsymmetryDecided) keeps accumulating exactly as the inline version did.
 */
export interface TypePassContext {
  cardMap: Map<string, ScryfallCard>;
  usedNames: Set<string>;
  colorIdentity: string[];
  curveTargets: Record<number, number>;
  currentCurveCounts: Record<number, number>;
  bannedCards: Set<string>;
  maxCardPrice: number | null;
  maxGameChangers: number;
  gameChangerCount: { value: number };
  maxRarity: MaxRarity;
  maxCmc: number | null;
  budgetTracker: BudgetTracker | null;
  collectionNames: Set<string> | undefined;
  currency: 'USD' | 'EUR';
  gameChangerNames: Set<string>;
  arenaOnly: boolean;
  /** Format-keyed legality (notLegalForFormat) — undefined defaults to
   *  commander. Threaded through to both the EDHREC-pool pick and the
   *  Scryfall-only fallback below. */
  mtgFormat?: string;
  /** The commander is a preview (GenerationConfig.allowPreviewCards). */
  allowPreviewCards?: boolean;
  strictCurve: boolean;
  collectionStrategy: CollectionStrategy;
  collectionOwnedPercent: number;
  ignoreOwnedBudget: boolean;
  ignoreOwnedRarity: boolean;
  bracketGuard?: BracketGuard;
  isCardAllowedBySynergyDependencies: (card: ScryfallCard) => boolean;
  liftTieBreak: Map<string, number>;
  priceSanity: boolean;
  priceSanityDecided: Set<string>;
  brewLevel: number;
  roleTargets: Record<RoleKey, number> | null;
  strictRoles: boolean;
  cardRoleMap: Map<string, RoleKey>;
  cardCmcMap: Map<string, number>;
  cardSubtypeMap: Map<string, string>;
  currentRoleCounts: Record<RoleKey, number>;
  currentSubtypeCounts: Record<string, number>;
  roleCapOverflowCounts: Partial<Record<RoleKey, number>>;
  /** E532: staples admitted past a role cap (RoleCapConfig.stapleOverflowCounts). */
  roleCapStapleCounts: Partial<Record<RoleKey, number>>;
  /** E532: combo-line pieces admitted past a role cap. */
  roleCapComboCounts: Partial<Record<RoleKey, number>>;
  /** E532: survival pieces to try first (protectionPicks.ts). */
  protectionAdmits?: () => ReadonlySet<string>;
  /** E532: combo-line pieces the staple tier must not displace (set from
   *  baselineComboSeats before the first pass). */
  comboLinePieces?: ReadonlySet<string>;
  /** E532 off, for baselineComboSeats' dry run. */
  e532Off?: boolean;
  preferAsymmetricWipes: boolean;
  wipeAsymmetryDecided: Set<string>;
  isOneSidedWipe: (card: ScryfallCard) => boolean;
  getWipeScope: (card: ScryfallCard) => WipeScope;
  typeTargets: Record<string, number>;
  getComboBoosts: () => Map<string, number>;
  withPackageBoosts: (boosts: Map<string, number>, pool: EDHRECCard[]) => Map<string, number>;
  /** E1061/E1063: the six passes in run order. A role's seats are ranked over
   *  the current pass and every pass after it (roleSeatHolders below). */
  passes: readonly TypePass[];
  onProgress?: (message: string, pct: number) => void;
}

/**
 * Whether `pass` could still pick `card`: the pick loop's gates that cannot
 * reopen once they close (pickFromPrefetchedWithCurve's processCards). The
 * partial-mode quotas and the synergy-dependency gate move as the deck fills,
 * and so does the budget's cap after this moment: a holder those stop is found
 * by trying the pass (settledSeatHolders below).
 */
function seatPickable(
  ctx: TypePassContext,
  pass: TypePass,
  card: EDHRECCard,
  /** How many cards the passes before this one still have to seat. */
  slotsAhead: number,
  /** A per-card cap to judge the card by instead of the budget's (budgetSlotsForStaples). */
  priceCap?: number | null
): boolean {
  if (ctx.usedNames.has(card.name) || ctx.bannedCards.has(card.name)) return false;
  if (ctx.gameChangerNames.has(card.name) && ctx.gameChangerCount.value >= ctx.maxGameChangers)
    return false;
  if (ctx.bracketGuard?.exceedsCeiling(card.name)) return false;
  if (
    constrainsToCollection(ctx.collectionStrategy) &&
    notInCollection(card.name, ctx.collectionNames)
  )
    return false;
  const scryfallCard = ctx.cardMap.get(card.name);
  if (!scryfallCard || !fitsSpellSlot(scryfallCard)) return false;
  if (
    card.primary_type === 'Unknown' &&
    !matchesExpectedType(getFrontFaceTypeLine(scryfallCard), pass.type)
  )
    return false;
  if (!fitsColorIdentity(scryfallCard, ctx.colorIdentity)) return false;
  // A mana value whose curve slots are gone stays closed, except to the cards
  // the pick loop lets break the curve.
  const breaksCurve =
    !ctx.strictCurve &&
    (isHighSynergyCard(card) ||
      card.inclusion >= STAPLE_INCLUSION_BAR ||
      !!ctx.comboLinePieces?.has(card.name));
  const manaValue = Math.min(Math.floor(scryfallCard.cmc), 7);
  if (!breaksCurve && !hasCurveRoom(manaValue, ctx.curveTargets, ctx.currentCurveCounts))
    return false;
  // Under a deck budget the per-card cap is the tracker's: as it stands for the
  // pass about to run, and as it will stand for a later one if spending keeps
  // its pace (the cap falls with the money left).
  const maxCardPrice =
    priceCap !== undefined
      ? priceCap
      : ctx.budgetTracker &&
          !isOwnedBudgetExempt(card.name, ctx.collectionNames, ctx.ignoreOwnedBudget)
        ? ctx.budgetTracker.projectedCap(
            ctx.maxCardPrice,
            slotsAhead,
            card.inclusion >= STAPLE_INCLUSION_BAR
          )
        : ctx.maxCardPrice;
  return !violatesUserCaps(
    scryfallCard,
    {
      maxRarity: ctx.maxRarity,
      maxCmc: ctx.maxCmc,
      arenaOnly: ctx.arenaOnly,
      maxCardPrice,
      currency: ctx.currency,
      mtgFormat: ctx.mtgFormat,
      allowPreviewCards: ctx.allowPreviewCards,
      ignoreOwnedRarity: ctx.ignoreOwnedRarity,
      ignoreOwnedBudget: ctx.ignoreOwnedBudget,
    },
    ctx.collectionNames
  );
}

/**
 * E1061/E1063: the candidates holding a role seat as the pass over `pool`
 * begins, ranked over this pass and every pass after it. A candidate is ranked
 * by what it is worth to its role: its EDHREC priority, plus the owned
 * preference where the user set one. The combo and land-face boosts are left
 * out on purpose: they say a card is wanted for another reason, and a card
 * picked for that reason fills its role's seat count like any other. Ties go to
 * lift.
 */
function roleSeatHolders(
  ctx: TypePassContext,
  roleTargets: Record<RoleKey, number>,
  current: TypePass,
  /** Holders of the current pass a trial showed it will not pick. */
  unseatable: ReadonlySet<string> = new Set()
): Map<string, number> {
  const from = ctx.passes.findIndex((p) => p.pool === current.pool);
  const upcoming = from < 0 ? [current] : [current, ...ctx.passes.slice(from + 1)];
  const preferOwned = ctx.collectionStrategy === 'prefer';
  // The candidates a pass tries before its regular ones (the pick loop's
  // Phase 0 and Phase 1): combo-line pieces, staples while the staple tier
  // runs, and high-synergy cards.
  const stapleTier = stapleTierOn(ctx.brewLevel, !!ctx.budgetTracker, ctx.e532Off);
  const leads = (card: EDHRECCard): boolean =>
    isHighSynergyCard(card) ||
    !!ctx.comboLinePieces?.has(card.name) ||
    (stapleTier &&
      card.inclusion >= STAPLE_INCLUSION_BAR &&
      (!preferOwned || !!ctx.collectionNames?.has(card.name)));
  return rankRoleSeats({
    passes: upcoming.map((pass, index) => {
      const slotsAhead = upcoming
        .slice(0, index)
        .reduce((sum, earlier) => sum + Math.max(0, earlier.target), 0);
      return {
        pool: pass.pool,
        target: pass.target,
        pickable: (card) =>
          !(pass === current && unseatable.has(card.name)) &&
          seatPickable(ctx, pass, card, slotsAhead),
        leads,
      };
    }),
    cardRoleMap: ctx.cardRoleMap,
    roleTargets,
    currentRoleCounts: ctx.currentRoleCounts,
    priorityOf: (card) =>
      priorityWithBoosts(card, undefined, preferOwned, ctx.collectionNames, ctx.brewLevel),
    tieBreak: (card) => ctx.liftTieBreak.get(card.name.toLowerCase()) ?? 0,
    // Board wipes keep the pick loop's order between themselves (E109/E112).
    prefer: (a, b) =>
      wipeAsymmetryTieBreak(
        a,
        b,
        ctx.cardMap,
        ctx.cardRoleMap,
        ctx.preferAsymmetricWipes ? ctx.isOneSidedWipe : undefined
      ) ||
      wipeScopeCollateralTieBreak(
        a,
        b,
        ctx.cardMap,
        ctx.cardRoleMap,
        ctx.getWipeScope,
        ctx.typeTargets
      ),
  });
}

/** How many times a pass is tried to find the holders it will not pick. */
const SEAT_TRIAL_ROUNDS = 3;

/**
 * A copy of everything one pass mutates, so the pass can be tried and thrown
 * away (the package boosts and the dependency gate read the deck, which a
 * single pass does not change).
 */
function trialContext(ctx: TypePassContext): TypePassContext {
  return {
    ...ctx,
    usedNames: new Set(ctx.usedNames),
    currentCurveCounts: { ...ctx.currentCurveCounts },
    gameChangerCount: { ...ctx.gameChangerCount },
    budgetTracker: ctx.budgetTracker?.fork() ?? null,
    bracketGuard: ctx.bracketGuard?.clone(),
    roleCapOverflowCounts: {},
    roleCapStapleCounts: {},
    roleCapComboCounts: {},
    priceSanityDecided: new Set(),
    wipeAsymmetryDecided: new Set(),
    onProgress: undefined,
  };
}

/**
 * E1061/E1063: the seat holders the pass is run with. A seat is worth holding
 * only if the pass picks its holder, and some gates cannot be read ahead: the
 * budget's per-card cap falls as the pass spends, a curve slot fills, a quota
 * closes. So the pass is tried on a copy of its state, and a holder it leaves
 * behind gives its seat to the role's next candidate, here or in a later pass,
 * instead of leaving the role a card short. Without this a $50 Krenko deck held
 * its one board-wipe seat for a Blasphemous Act the budget could no longer pay
 * for by the time the sorcery pass reached it, and seated no wipe at all.
 */
export function settledSeatHolders(
  ctx: TypePassContext,
  roleTargets: Record<RoleKey, number>,
  pass: TypePass
): Set<string> {
  const unseatable = new Set<string>();
  let seats = roleSeatHolders(ctx, roleTargets, pass, unseatable);
  // The pre-E532 replay only asks which combo pieces the passes seat.
  if (ctx.e532Off) return new Set(seats.keys());
  for (let round = 0; round < SEAT_TRIAL_ROUNDS; round++) {
    const here = [...seats].filter(([, index]) => index === 0).map(([name]) => name);
    if (here.length === 0) break;
    const picked = new Set(
      runTypePass(trialContext(ctx), pass, new Set(seats.keys())).map((card) => card.name)
    );
    const left = here.filter(
      (name) => !picked.has(name) && !picked.has(ctx.cardMap.get(name)?.name ?? name)
    );
    if (left.length === 0) break;
    for (const name of left) unseatable.add(name);
    seats = roleSeatHolders(ctx, roleTargets, pass, unseatable);
  }
  return new Set(seats.keys());
}

/**
 * Runs the shared part of ONE EDHREC-pool type pass: onProgress → role-boost
 * computation → the prefetched-curve pick itself. Does NOT log "got X from
 * EDHREC", categorize the result, or bump role/subtype counts — those three
 * steps are sequenced differently per call site (see the file header) and
 * stay inline in deckGenerator.ts.
 */
export function pickEdhrecTypePass(
  ctx: TypePassContext,
  expectedType: string,
  pool: EDHRECCard[],
  target: number,
  progressMessage: string,
  progressPct: number
): ScryfallCard[] {
  ctx.onProgress?.(progressMessage, progressPct);
  const pass = { type: expectedType, pool, target };
  const seats = ctx.roleTargets
    ? settledSeatHolders(ctx, ctx.roleTargets, pass)
    : new Set<string>();
  const { yielding, target: seated } = budgetSlotsForStaples(ctx, pass, seats);
  if (yielding.length === 0) return runTypePass(ctx, pass, seats);
  // The cards that give up their slots sit the pass out.
  for (const name of yielding) ctx.usedNames.add(name);
  try {
    return runTypePass(ctx, { ...pass, target: seated }, seats);
  } finally {
    for (const name of yielding) ctx.usedNames.delete(name);
  }
}

/** How far a staple's priority must clear the card whose slot it keeps open
 *  (phaseRoleSurplusRebalance's MIN_IMPROVEMENT_MARGIN: below it, a swap is churn). */
const DEFERRAL_MARGIN = 15;

/**
 * E1061: under a deck budget, the picks of this pass that give their slots to
 * staples the shortage fill can pay for, and how many cards the pass seats.
 *
 * A pass prices its candidates against the budget's pacing cap, which falls as
 * the money is spent, so a staple can be out of reach when its pass runs and
 * the pass fills the slot with a cheap card instead. The shortage fill after
 * the six passes seats by play rate under a fixed, higher cap
 * (BudgetTracker.relaxedCap), but it only gets the slots the passes left
 * empty, and how many that was depended on what the earlier passes happened to
 * spend: a $50 Krenko build got Battle Hymn (52%) and Swiftfoot Boots (55%)
 * when one sorcery cost a dollar more, and three 0-12% enchantments when it
 * did not. So the pass is tried, and each staple of its pool that only the
 * relaxed cap can pay for takes a slot the trial left empty or, failing that,
 * the slot of its weakest pick that ranks DEFERRAL_MARGIN below it and is not
 * a staple, a theme card or a combo piece. A pick holding a role seat gives
 * its slot only to a staple of the same role, which then fills that seat.
 *
 * Not the creature pass: a creature slot left open is refilled from Scryfall
 * at once (deckGenerator.ts), under the pacing cap, so it never reaches the
 * shortage fill.
 */
export function budgetSlotsForStaples(
  ctx: TypePassContext,
  pass: TypePass,
  seatHolders: ReadonlySet<string>
): { yielding: string[]; target: number } {
  const none = { yielding: [], target: pass.target };
  const tracker = ctx.budgetTracker;
  if (!tracker || ctx.e532Off || pass.type === 'Creature' || pass.target <= 0) return none;
  const relaxedCap = tracker.relaxedCap(ctx.maxCardPrice);
  const picked = runTypePass(trialContext(ctx), pass, seatHolders);
  const pickedNames = new Set(picked.map((card) => card.name));
  const preferOwned = ctx.collectionStrategy === 'prefer';
  const priorityOf = (card: EDHRECCard) =>
    priorityWithBoosts(card, undefined, preferOwned, ctx.collectionNames, ctx.brewLevel);
  const staples = pass.pool
    .filter((card) => {
      if (card.inclusion < STAPLE_INCLUSION_BAR || pickedNames.has(card.name)) return false;
      if (isOwnedBudgetExempt(card.name, ctx.collectionNames, ctx.ignoreOwnedBudget)) return false;
      const scryfallCard = ctx.cardMap.get(card.name);
      if (!scryfallCard) return false;
      // Out of reach now, within reach of the shortage fill, and open otherwise.
      const capNow = tracker.getEffectiveCap(ctx.maxCardPrice, true);
      if (!exceedsMaxPrice(scryfallCard, capNow, ctx.currency)) return false;
      if (!seatPickable(ctx, pass, card, 0, relaxedCap)) return false;
      if (!ctx.isCardAllowedBySynergyDependencies(scryfallCard)) return false;
      const role = ctx.cardRoleMap.get(card.name);
      const roleTarget = role ? (ctx.roleTargets?.[role] ?? 0) : 0;
      return (
        !role || roleTarget <= 0 || (ctx.currentRoleCounts[role] ?? 0) < roleCapLimit(roleTarget)
      );
    })
    .sort((a, b) => priorityOf(b) - priorityOf(a));
  const byName = new Map(pass.pool.map((card) => [card.name, card]));
  const victims = picked
    .map((card) => byName.get(card.name))
    .filter(
      (card): card is EDHRECCard =>
        !!card &&
        card.inclusion < STAPLE_INCLUSION_BAR &&
        !isHighSynergyCard(card) &&
        !ctx.comboLinePieces?.has(card.name)
    )
    .sort((a, b) => priorityOf(a) - priorityOf(b));
  let empty = Math.max(0, pass.target - picked.length);
  const yielding: string[] = [];
  for (const staple of staples) {
    if (empty > 0) {
      empty--;
      continue;
    }
    const role = ctx.cardRoleMap.get(staple.name);
    const victim = victims.find(
      (card) =>
        !yielding.includes(card.name) &&
        priorityOf(card) + DEFERRAL_MARGIN <= priorityOf(staple) &&
        (!seatHolders.has(card.name) || ctx.cardRoleMap.get(card.name) === role)
    );
    if (victim) yielding.push(victim.name);
  }
  if (yielding.length === 0) return none;
  return { yielding, target: picked.length - yielding.length };
}

/** One pass with its seat holders decided: the role boosts, then the pick. */
function runTypePass(
  ctx: TypePassContext,
  { type: expectedType, pool, target }: TypePass,
  seatHolders: ReadonlySet<string>
): ScryfallCard[] {
  const boosts = ctx.roleTargets
    ? computeRoleBoosts(
        ctx.cardRoleMap,
        ctx.roleTargets,
        ctx.currentRoleCounts,
        seatHolders,
        ctx.getComboBoosts(),
        ctx.cardCmcMap,
        ctx.cardSubtypeMap,
        ctx.currentSubtypeCounts,
        ctx.strictRoles
      )
    : ctx.getComboBoosts();
  return pickFromPrefetchedWithCurve(
    pool,
    ctx.cardMap,
    target,
    ctx.usedNames,
    ctx.colorIdentity,
    ctx.curveTargets,
    ctx.currentCurveCounts,
    ctx.bannedCards,
    expectedType,
    ctx.maxCardPrice,
    ctx.maxGameChangers,
    ctx.gameChangerCount,
    ctx.maxRarity,
    ctx.maxCmc,
    ctx.budgetTracker,
    ctx.collectionNames,
    ctx.withPackageBoosts(boosts, pool),
    ctx.currency,
    ctx.gameChangerNames,
    ctx.arenaOnly,
    ctx.strictCurve,
    ctx.collectionStrategy,
    ctx.collectionOwnedPercent,
    ctx.ignoreOwnedBudget,
    ctx.ignoreOwnedRarity,
    ctx.bracketGuard,
    ctx.isCardAllowedBySynergyDependencies,
    ctx.liftTieBreak,
    ctx.roleTargets
      ? {
          cardRoleMap: ctx.cardRoleMap,
          roleTargets: ctx.roleTargets,
          currentRoleCounts: ctx.currentRoleCounts,
          overflowCounts: ctx.roleCapOverflowCounts,
          stapleOverflowCounts: ctx.roleCapStapleCounts,
          comboOverflowCounts: ctx.roleCapComboCounts,
          isOneSidedWipe: ctx.preferAsymmetricWipes ? ctx.isOneSidedWipe : undefined,
          wipeAsymmetryDecided: ctx.wipeAsymmetryDecided,
          getWipeScope: ctx.getWipeScope,
          deckTypeTargets: ctx.typeTargets,
        }
      : undefined,
    ctx.priceSanity,
    ctx.getComboBoosts(),
    ctx.priceSanityDecided,
    ctx.brewLevel,
    ctx.mtgFormat,
    ctx.protectionAdmits?.(),
    ctx.comboLinePieces,
    ctx.e532Off,
    ctx.allowPreviewCards
  );
}

/**
 * E532: the combo-line pieces (`linePieces`, comboLines.ts) the six passes
 * seat when run as they were before E532: no staple tier, no staple cap pass,
 * no survival pieces. A dry run on copies of every counter, so nothing it
 * picks is kept. The real passes then protect exactly these pieces from the
 * staple tier: a staple takes a filler slot, never a combo slot. Per-pass
 * replays missed pieces whose slot a staple took in an earlier pass (Mox
 * Amber on Sivitri was capped by ramp staples seated before its pass).
 * Off under a deck budget, where the tier is off too.
 *
 * `baseline` makes the replay faithful: the dependency gate as it was before
 * E532, and a place to seat the dry picks for the length of the run (package
 * boosts and the dependency gate read the deck so far), cleared after.
 */
export interface DryRunHooks {
  cardAllowed: (card: ScryfallCard) => boolean;
  seat: (cards: ScryfallCard[]) => void;
  unseat: () => void;
}

export function baselineComboSeats(
  ctx: TypePassContext,
  linePieces: ReadonlySet<string>,
  baseline: DryRunHooks
): Set<string> {
  const seated = new Set<string>();
  if (linePieces.size === 0 || ctx.budgetTracker) return seated;
  const dry: TypePassContext = {
    ...ctx,
    usedNames: new Set(ctx.usedNames),
    currentCurveCounts: { ...ctx.currentCurveCounts },
    currentRoleCounts: { ...ctx.currentRoleCounts },
    currentSubtypeCounts: { ...ctx.currentSubtypeCounts },
    gameChangerCount: { ...ctx.gameChangerCount },
    bracketGuard: ctx.bracketGuard?.clone(),
    roleCapOverflowCounts: {},
    roleCapStapleCounts: {},
    roleCapComboCounts: {},
    priceSanityDecided: new Set(),
    wipeAsymmetryDecided: new Set(),
    protectionAdmits: undefined,
    comboLinePieces: undefined,
    e532Off: true,
    isCardAllowedBySynergyDependencies: baseline.cardAllowed,
    onProgress: undefined,
  };
  try {
    for (const { type, pool, target } of ctx.passes) {
      if (target <= 0 || pool.length === 0) continue;
      const picked = pickEdhrecTypePass(dry, type, pool, target, '', 0);
      baseline.seat(picked);
      for (const card of picked) {
        const role = dry.cardRoleMap.get(card.name);
        if (role) dry.currentRoleCounts[role]++;
        const st = dry.cardSubtypeMap.get(card.name);
        if (st) dry.currentSubtypeCounts[st] = (dry.currentSubtypeCounts[st] ?? 0) + 1;
        if (linePieces.has(card.name)) seated.add(card.name);
      }
    }
  } finally {
    baseline.unseat();
  }
  return seated;
}

/**
 * The role/subtype bookkeeping loop repeated identically after every pass's
 * categorization sink. Caller decides WHEN to call this relative to its own
 * sink + "got X" log (see the file header — creature sequences this
 * differently from the other five).
 */
export function bumpRoleAndSubtypeCounts(ctx: TypePassContext, picked: ScryfallCard[]): void {
  for (const card of picked) {
    const role = ctx.cardRoleMap.get(card.name);
    if (role) {
      ctx.currentRoleCounts[role]++;
      card.deckRole = role;
      stampRoleSubtypes(card);
      const st = ctx.cardSubtypeMap.get(card.name);
      if (st) ctx.currentSubtypeCounts[st] = (ctx.currentSubtypeCounts[st] ?? 0) + 1;
    }
  }
}

/**
 * Everything the no-EDHREC-data Scryfall-only type-pass twins (creature/
 * artifact/enchantment/instant/sorcery — the "else" of the same branch the
 * six passes above belong to the "if" of) read in common. A `Pick` of
 * `TypePassContext`'s already-typed fields plus the three extra ones
 * `fillWithScryfall` needs that the EDHREC-pool passes don't — deliberately
 * NOT the full `TypePassContext`, since this branch runs when `cardRoleMap` /
 * `cardCmcMap` / `cardSubtypeMap` / `roleTargets` etc. were never built (no
 * EDHREC data means no role-boost machinery at all here).
 */
export type ScryfallFallbackContext = Pick<
  TypePassContext,
  | 'colorIdentity'
  | 'usedNames'
  | 'bannedCards'
  | 'maxCardPrice'
  | 'maxRarity'
  | 'maxCmc'
  | 'budgetTracker'
  | 'collectionNames'
  | 'currency'
  | 'arenaOnly'
  | 'mtgFormat'
  | 'collectionStrategy'
  | 'ignoreOwnedBudget'
  | 'ignoreOwnedRarity'
  | 'isCardAllowedBySynergyDependencies'
  | 'onProgress'
> & {
  /** The user's additional Scryfall filter (`state.cfg.scryfallQuery`,
   *  possibly relaxed by an alternative-pool generator) — passed to
   *  `fillWithScryfall` as its own `scryfallQuery` parameter, distinct from
   *  this function's `query` argument (the type-defining search). */
  scryfallQueryFilter: string;
  liftScoreOf: (name: string) => number;
  fillGates: FillHardGates;
};

/**
 * Runs ONE Scryfall-only fallback type pass: onProgress → `fillWithScryfall`.
 * Does NOT categorize the result or apply the (per-type, sometimes absent)
 * `target > 0` guard — both differ per call site; see each of the five call
 * sites in deckGenerator.ts's no-EDHREC-data branch.
 */
export async function scryfallFallbackTypePass(
  ctx: ScryfallFallbackContext,
  query: string,
  target: number,
  progressMessage: string,
  progressPct: number
): Promise<ScryfallCard[]> {
  ctx.onProgress?.(progressMessage, progressPct);
  return fillWithScryfall(
    query,
    ctx.colorIdentity,
    target,
    ctx.usedNames,
    ctx.bannedCards,
    ctx.maxCardPrice,
    ctx.maxRarity,
    ctx.maxCmc,
    ctx.budgetTracker,
    ctx.collectionNames,
    ctx.currency,
    ctx.arenaOnly,
    ctx.scryfallQueryFilter,
    ctx.collectionStrategy,
    ctx.ignoreOwnedBudget,
    ctx.ignoreOwnedRarity,
    ctx.isCardAllowedBySynergyDependencies,
    ctx.liftScoreOf,
    ctx.fillGates,
    ctx.mtgFormat
  );
}
