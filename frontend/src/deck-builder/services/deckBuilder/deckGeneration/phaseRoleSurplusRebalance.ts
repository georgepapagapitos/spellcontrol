import type {
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  MaxRarity,
  ScryfallCard,
} from '@/deck-builder/types';
import { evictionKeeper } from './evictionKeeper';
import { premiumIsPaidFor } from './conversionPriceBar';
import type { GenerationState } from './state';
import {
  getCardRole,
  readsAsProtection,
  isOneSidedWipe,
  isColoredOnlyWipe,
  isFreeInteraction,
  getWipeScope,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import { stampRoleSubtypes, routeCardByType, roleCapTolerance } from '../categorize';
import { computeRoleCounts, countedRoleOf } from '../commanderDeckAnalysis';
import { computeLiftPickBoosts } from '../packageBoost';
import {
  calculateCardPriority,
  isHighSynergyCard,
  OWNED_PRIORITY_BOOST,
  OWNED_PRIORITY_BOOST_THEME_TIER,
  PRICE_SANITY_RATIO,
} from '../cardPicking';
import { wipeKeepPenalty, type WipeKeepContext } from '../wipeTieBreaks';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { nonboFindings } from '../nonbo';
import { getLiftIndex, liftersInDeck } from './liftPools';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { buildConversionReason, buildBackfillReason } from './surplusReasons';

// Exported: reused verbatim by roleDeficitNotes.ts (E160).
export { ROLE_LABEL } from './surplusReasons';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketGuard } from '../bracketGuard';
import {
  constrainsToCollection,
  notInCollection,
  exceedsMaxPrice,
  exceedsMaxRarity,
  exceedsCmcCap,
  notOnArena,
  isOwnedBudgetExempt,
  isOwnedRarityExempt,
  fitsColorIdentity,
} from '../deckFilters';

// ── Role-Surplus → Payoff Conversion (E87, iter-6 slice A) ──
//
// Pick-time role caps (#1008) hold, but several post-fill phases still push a
// reactive role (ramp/removal/boardwipe/cardDraw) over its cap without a
// later pass ever pulling it back: the Combo Integrity Audit's auditAdd/
// auditRemove (phaseComboAudit.ts — E119 made these keep currentRoleCounts
// in sync, but they still don't check a role cap before swapping),
// phaseCoherenceRepair's findCandidate (no cap check on adds),
// phaseBracketConverge's pickFiller (no upper-cap check), and the
// role-cap escape hatch (cardPicking.ts, unbounded once triggered). Panel
// evidence (15-deck baseline, decks-sliceA-ship): ramp +47 / cardDraw +47 /
// removal +33 / boardwipe +12 slots panel-wide; the floor deck (Isshin,
// critic 5.7) ran 5 board wipes in a go-wide token shell, 3 of them
// self-nonbo'd by its own coherence findings.
//
// This is the ONE bounded post-fill pass that converts the worst of that
// surplus into an actual payoff pick — evicting down to the role's cap (not
// its target, respecting the shipped tolerance band), never touching a
// must-include/combo-piece/staple, preferring nonbo-flagged cards first, and
// requiring every replacement to clear the same hard gates every other swap
// pass in generation enforces (salt, bracket ceiling, game-changer cap,
// color identity, rarity/Arena/CMC, budget, the synergy-dependency guard) —
// plus its own destination role must have room too, so this can never just
// relocate the surplus onto a different reactive role.
//
// Runs from a FRESH recount (computeRoleCounts over the live nonland cards),
// never `state.currentRoleCounts`: this is the last pass before role surplus is
// converted, so it stays a defensive recount rather than trusting a tally
// accumulated across a dozen call sites.
//
// Live-eval fixes (post-ship gate, first pass): eviction "worst first" is
// scored by the SAME priority+lift signal `findReplacement` uses for incoming
// candidates, NOT deckGenerator.ts's position-based computeTrimResistance (a
// 6%-inclusion 0-cmc rock picked early for curve reasons out-survived a
// 90%-inclusion payoff picked later). A card with real EDHREC-lift
// connectivity survives even when its tagger role reads reactive. Staples are
// protected by NAME (STAPLE_ROCK_NAMES), not `card.isStapleRock`, which only
// phaseStapleManaRocks's own adds carry.
//
// Live-eval fixes (round 3): incoming candidates clear a price-sanity gate
// (PRICE_SANITY_RATIO, #1011); role-exit conversions run to exhaustion before
// any capped same-role "upgrade" swap, with honest disclosure wording; and an
// incumbent absent from this generation's (possibly bracket-restricted) pool
// falls back to its role's average inclusion instead of 0.
//
// E113 follow-up (iter-19): this pass also runs a THIRD, direction-reversed
// phase — boardwipe deficit backfill (baseline decks routinely ship FEWER
// wipes than their own roleTargets.boardwipe; nothing else in generation ever
// adds a card to close a role deficit, every other phase only protects an
// at/under-target role from being cut further). Donates one non-wipe,
// non-protected filler slot (never one whose own role would drop under ITS
// target) for the best quality-gated wipe candidate the pool offers, ranked
// by the same wipeQualityPenalty machinery as everything else here.
//
// E160 generalizes Phase 3 to DEFICIT_BACKFILL_ROLES (pick-time slot competition
// can displace an under-target removal/boardwipe bearer undisclosed). A deficit
// this pass can't close is disclosed by buildRoleDeficitNotes.

// Total conversions this pass may apply per deck. Precedent: MAX_AUDIT_SWAPS
// = 4 (deckGenerator.ts's Combo Integrity Audit), MAX_COHERENCE_SWAPS = 3
// (phaseCoherenceRepair.ts) — the panel evidence above puts realistic
// per-floor-deck conversions at 4-6, so 6 sits at the top of that observed
// range rather than leaving the bound open-ended.
export const MAX_SURPLUS_CONVERSIONS = 6;

// Same-role "quality upgrade" swaps (net-zero on the over-cap count — see
// destinationRoleOk) are a fallback, not the pass's job: they never reduce an
// overage, so letting them eat the whole 6-swap budget crowds out the real
// role-exit conversions the pass exists to make (meren-budget100: 5 of 6
// swaps were same-role cardDraw churn while removal, the deck's LARGEST
// disclosed overage, got zero attempts). A third of the total budget is
// generous enough to still polish a role once every genuine role-exit is
// exhausted, without being able to dominate it. E1061: three, since Phase 2
// now runs in every role at or above its target, not only the ones over cap,
// so the same slots are shared by more roles (Meren's two went to card draw
// and to Living Death, and Sheoldred, Whispering One never got a turn).
const MAX_SAME_ROLE_UPGRADES = 3;

// A replacement must beat the evicted card's own calculateCardPriority score
// (lift boost included) by at least this much to be worth the churn —
// anti-churn precedent: phaseBudgetConverge.ts's MIN_SAVINGS ("a swap below
// the threshold is churn, not a fix"). Sized to half of packageBoost.ts's
// LIFT_PICK_BOOST_MAX (30): enough that a marginal same-tier candidate can't
// trigger a swap on noise, low enough that a real lift-driven pick (up to
// +30) or a meaningfully higher-inclusion payoff still clears it.
const MIN_IMPROVEMENT_MARGIN = 15;

// E1061: role exits from a role above its target but inside its cap (Phase
// 1b). The cross-pass seat ranking fills a role to its target, not past its
// cap, so Phase 1 found nothing over cap where it used to convert surplus
// into payoffs: Yuriko at bracket 4 held card draw at 22/18, four over its
// target, and converted nothing. A role inside its cap is not overbuilt by
// the pass's own measure, so it gives a card up only for twice the usual
// gain, and at most this many times.
const MAX_IN_CAP_EXITS = 2;
const IN_CAP_EXIT_MARGIN = 2 * MIN_IMPROVEMENT_MARGIN;

// E488: how far above its role's worst evictable card an eviction may reach.
// Within one role, a better card can only succeed where the worst one failed
// through PRICE: the score bar rises with the evicted card's survival, so the
// only gates a pricier eviction loosens are price sanity and the deck-budget
// headroom. Near a budget cap that walk lands on an expensive, high-survival
// card: meren-budget100 at $97.83/$100 evicted Protean Hulk (survival 90)
// while Vampiric Rites and Deadbridge Chant (10) stayed. Cards within one
// improvement margin of the worst are the same tier, so the walk may still
// step past a near-tie; beyond that the role keeps its overage (disclosed)
// rather than cut a card the deck wants to fund one it wants slightly more.
const MAX_EVICTION_REACH = MIN_IMPROVEMENT_MARGIN;

// Exported: reused verbatim by roleDeficitNotes.ts (E160) so the post-hoc
// displacement disclosure covers the same four roles / speaks the same
// vocabulary as this pass, rather than a second copy drifting from it.
export const REACTIVE_ROLES: RoleKey[] = ['ramp', 'removal', 'boardwipe', 'cardDraw'];

// E160: roles this pass will BACKFILL a DEFICIT for (Phase 3), as opposed to
// REACTIVE_ROLES (every role Phases 1/2 trim SURPLUS from). Order matters:
// boardwipe keeps first claim on the shared MAX_SURPLUS_CONVERSIONS budget,
// then removal, then ramp, then cardDraw — preserving the E113/E160
// priorities rather than introducing a new tunable to pick winners.
// E161 completes the set with ramp + cardDraw (krenko shipped ramp 7/11 after
// pick-time re-ranking displaced Arcane Signet and Phyrexian Altar). Same donor
// rules, same shared budget, same findReplacement gate stack for every role.
const DEFICIT_BACKFILL_ROLES: RoleKey[] = ['boardwipe', 'removal', 'ramp', 'cardDraw'];

// E112/E113: board wipes get a TIGHTER surplus band than the generic
// max(2,20%) — a surplus wipe torches the deck's own board rather than being a
// merely-weaker filler slot, so the critic-flagged target+2 wipe piles get
// trimmed. Set to 1 (cap = target + 1), NOT 0: trimming to exactly target
// pushed at-target decks UNDER their own wipe target in iter-15 r3 (atraxa 3/3
// -> 2, meren 2/1 -> 0), which reads as under-provisioned removal. target+1
// trims only the genuine overshoots (sythis 4/2, isshin 3/1) and leaves
// at-target/at-target+1 decks alone. The survival score's wipeQualityPenalty
// evicts the highest-collateral / symmetric wipes FIRST, so an enchantress
// sheds Farewell/Austere before Wrath/Winds of Rath and a go-wide deck keeps
// its one-sided wipe. This lives ONLY here (post-fill), NOT in the pick-time
// roleCapTolerance: pick time stays generous so the deck-appropriate
// low-inclusion wipes actually get picked for this pass to choose among;
// rationing them at pick time cuts by raw priority and drops exactly the wipe
// we want to protect.
//
// E113 follow-up (iter-19): a board-centric plan (isBoardCentricPlan — TOKENS/
// TRIBAL/ARISTOCRATS/AGGRO/creature-dense/extra-combat) still ships target+1
// symmetric-ish wipes today because this tolerance is global. Scoping it to 0
// for a board-centric deck's `capOf('boardwipe')` closes that residual — but
// the iter-15 r3 regression above happened under a GLOBAL tol-0 experiment,
// so re-litigating "does 0 ever trim below target" matters here too. It
// can't, by construction: `tryOneConversion`'s `beforeCount - 1 < roleTarget
// -> continue` guard (below) refuses any eviction that would drop a role
// under its OWN target regardless of what the cap says, and `isOverCap` only
// admits roles strictly ABOVE cap, so cap == target (tol 0) still never
// queues an eviction from an AT-target deck — the guard is redundant defense,
// not the only thing standing between this and r3. See
// 'never trims a board-centric deck below its own wipe target' below for the
// pinned regression test.
const BOARDWIPE_SURPLUS_TOLERANCE = 1;

export interface RoleSurplusRebalanceContext {
  /** name -> ScryfallCard map built during generation (for swap-in lookups). */
  scryfallCardMap: Map<string, ScryfallCard>;
  /** Balanced-roles targets; the pass is a no-op when this is null (no role
   *  targets were ever computed, so "over cap" is meaningless). */
  roleTargets: Record<RoleKey, number> | null;
  /** Complete/partial combos detected so far (combo pieces are protected). */
  detectedCombos: DetectedCombo[] | undefined;
  /** Cards the user pinned — never cut (lower-cased). */
  mustIncludeNames: Set<string>;
  /** Generation-wide synergy-dependency guard for replacements. */
  cardAllowed?: (card: ScryfallCard) => boolean;
  /** EDHREC lift clusterScore lookup (deckGenerator.ts's liftScoreOf). */
  liftScoreOf: (name: string) => number;
  // Hard gates, shared refs with every other picking/repair phase (counts accumulate).
  isSaltBlocked?: (name: string) => boolean;
  bracketGuard?: BracketGuard;
  gameChangerCount: { value: number };
  maxGameChangers: number;
  budgetTracker: BudgetTracker | null;
  maxCardPrice: number | null;
  maxRarity: MaxRarity;
  maxCmc: number | null;
  arenaOnly: boolean;
  currency: 'USD' | 'EUR';
  ignoreOwnedBudget: boolean;
  ignoreOwnedRarity: boolean;
  /** Total-deck budget ask (customization.deckBudget), independent of the
   *  per-card maxCardPrice cap — a swap's net price delta must not push the
   *  deck's real total over this. Null when no total-deck budget is set. */
  deckBudget: number | null;
  /** The deck's planned non-land type distribution (typeTargets from
   *  calculateTargetCounts) — E112/E113 coordination fix: feeds
   *  wipeQualityPenalty's own-board collateral term so the boardwipe role's
   *  eviction/replacement ranking judges wipe QUALITY (asymmetry +
   *  collateral), not just raw EDHREC priority. Undefined is a safe no-op
   *  (the collateral term drops out; the symmetric-vs-one-sided tier still
   *  applies). */
  deckTypeTargets?: Record<string, number>;
  /** E113 follow-up: deckGenerator.ts's `isBoardCentricPlan(detectedArchetype,
   *  typeTargets, commanderWantsExtraCombat)` result, already computed once
   *  (it's `preferAsymmetricWipes`) and reused here rather than recomputed
   *  with different inputs. Tightens the boardwipe surplus tolerance to 0 for
   *  a board-centric plan (see BOARDWIPE_SURPLUS_TOLERANCE doc) — undefined/
   *  false is the pre-existing global tolerance-1 behavior. */
  isBoardCentricPlan?: boolean;
}

export interface RoleSurplusRebalanceResult {
  conversions: CoherenceRepair[];
}

/**
 * Bounded, disclosed post-fill pass: evicts the worst of any reactive role's
 * over-cap surplus and converts each slot into the best gated payoff
 * candidate the EDHREC pool offers. No-op (returns `{ conversions: [] }`
 * without touching `state`) when there are no role targets, no EDHREC pool,
 * or nothing is actually over cap.
 */
export function applyRoleSurplusRebalance(
  state: GenerationState,
  ctx: RoleSurplusRebalanceContext
): RoleSurplusRebalanceResult {
  const conversions: CoherenceRepair[] = [];
  const roleTargets = ctx.roleTargets;
  const pool = state.edhrecData?.cardlists.allNonLand;
  if (!roleTargets || !pool || pool.length === 0) return { conversions };
  const poolByName = new Map(pool.map((c) => [c.name, c]));

  // Neutral fallback for an incumbent with NO pool entry (E81 `?? 0` class of
  // bug): a card absent from THIS generation's pool isn't necessarily weak —
  // a bracket-restricted EDHREC pool systematically omits the highest-power
  // cards (premium removal, bombs), which is exactly what a hard-coded 0
  // default punishes hardest, guaranteeing it looks like the single worst
  // card in its role (atraxa-bracket2: Path to Exile and Atraxa, Grand
  // Unifier both evicted for exactly this reason while a genuinely weak,
  // pool-listed low-inclusion card survived). Falls back to that role's own
  // average pool inclusion — neutral, neither best nor worst by default.
  // A pool entry's role as this pass counts it: validated against the card's
  // own text when the card is known, the raw tag otherwise (E166).
  const poolRoleOf = (name: string): RoleKey | null => {
    const card = ctx.scryfallCardMap.get(name);
    return card ? countedRoleOf(card) : getCardRole(name);
  };
  const roleAverageInclusion = new Map<RoleKey, number>();
  for (const role of REACTIVE_ROLES) {
    const entries = pool.filter((c) => poolRoleOf(c.name) === role);
    if (entries.length > 0) {
      roleAverageInclusion.set(
        role,
        entries.reduce((sum, c) => sum + c.inclusion, 0) / entries.length
      );
    }
  }
  // Same E81 `?? 0` fix, for Phase 3's ROLELESS donor candidates (a roleless
  // card has no REACTIVE_ROLES bucket to average) — mirrors
  // phaseLandSqueezeReconcile.ts's deckAveragePriority verbatim: neutral
  // average priority over the whole pool, not the single worst-possible value
  // a pool-absent-but-not-actually-weak card (a combo-audit/coherence-repair/
  // flagship add, or anything a bracket-restricted pool omitted) would
  // otherwise be punished with.
  const deckAveragePriority =
    pool.length > 0
      ? pool.reduce((sum, c) => sum + calculateCardPriority(c, state.cfg.brewLevel), 0) /
        pool.length
      : 0;

  const { commander, partnerCommander } = state.context;
  const commanders = [commander, partnerCommander].filter((c): c is ScryfallCard => c != null);
  const colorIdentity = state.context.colorIdentity;
  const ownedOnly = constrainsToCollection(state.cfg.collectionStrategy);
  const collectionNames = state.context.collectionNames;
  // E122 follow-up (E82 attempt-6 pick/cut symmetry): this pass's survival
  // scoring (survivalScoreOf) and its replacement ranking (findReplacement)
  // both rank candidates by bare calculateCardPriority — the same signal
  // cardPicking.ts's priorityWithBoosts blends an owned-preference term
  // into at pick time. Without the SAME term here, an owned card that only
  // made the pick-time cut because of that boost looks like the worst
  // candidate in its role the moment this pass runs, and gets evicted right
  // back out — silently undoing collectionStrategy='prefer'. Reuses the
  // exact cardPicking.ts constants (no new tunables) and is a no-op unless
  // both preferOwned and collectionNames are set, so no-collection/'full'
  // generation is byte-for-byte unchanged.
  const preferOwned = state.cfg.collectionStrategy === 'prefer';
  const ownedBoostFor = (name: string, isThemeTier: boolean): number =>
    preferOwned && collectionNames?.has(name)
      ? isThemeTier
        ? OWNED_PRIORITY_BOOST_THEME_TIER
        : OWNED_PRIORITY_BOOST
      : 0;

  const nonLands = (): ScryfallCard[] =>
    (Object.entries(state.categories) as [DeckCategory, ScryfallCard[]][])
      .filter(([cat]) => cat !== 'lands')
      .flatMap(([, cards]) => cards);

  // Fresh recount (see header) — the single source of truth for this pass.
  const liveRoleCounts = { ...computeRoleCounts(nonLands()).roleCounts } as Record<RoleKey, number>;

  const capOf = (role: RoleKey): number => {
    const target = roleTargets[role] ?? 0;
    if (role === 'boardwipe') {
      const tolerance = ctx.isBoardCentricPlan ? 0 : BOARDWIPE_SURPLUS_TOLERANCE;
      return target + tolerance;
    }
    return target + roleCapTolerance(target);
  };
  const isOverCap = (role: RoleKey): boolean => {
    const target = roleTargets[role] ?? 0;
    return target > 0 && (liveRoleCounts[role] ?? 0) > capOf(role);
  };
  // E113 follow-up (half b); E160 generalizes boardwipe-only to
  // DEFICIT_BACKFILL_ROLES: a role DEFICIT is not a cap condition, so it
  // can't gate through isOverCap — but it still has to keep this pass from
  // no-op-returning below when nothing is over cap and the only work to do is
  // Phase 3's backfill (see that phase for why nothing upstream of this pass
  // ever closes a role deficit on its own).
  const hasBackfillDeficit = DEFICIT_BACKFILL_ROLES.some(
    (role) => (roleTargets[role] ?? 0) > 0 && (liveRoleCounts[role] ?? 0) < (roleTargets[role] ?? 0)
  );
  // E1061: Phase 2's same-role upgrade leaves a role's count where it is, so
  // it is open to every role holding at least its target, over cap or not.
  // It used to need a role over cap, so it fed on a type pass overfilling
  // the role: Meren's Sheoldred, Whispering One (36%) came in only while
  // removal sat at 13/10, and once the passes stopped at the cap a 15%
  // Liliana kept the seat.
  const isUpgradeable = (role: RoleKey): boolean => {
    const target = roleTargets[role] ?? 0;
    return target > 0 && (liveRoleCounts[role] ?? 0) >= target;
  };
  if (!REACTIVE_ROLES.some(isOverCap) && !hasBackfillDeficit && !REACTIVE_ROLES.some(isUpgradeable))
    return { conversions };

  const completeComboNames = new Set<string>();
  for (const combo of ctx.detectedCombos ?? []) {
    if (!combo.isComplete) continue;
    for (const n of combo.cards) completeComboNames.add(n);
  }

  // E563: the keeper judges the card coming in too, so it is not part of isProtected.
  const keeps = evictionKeeper(state);
  const isProtected = (card: ScryfallCard): boolean =>
    !!card.isMustInclude ||
    !!state.cfg.ownedQuotaProtects?.(card.name) ||
    ctx.mustIncludeNames.has(card.name.toLowerCase()) ||
    state.comboCardNames.has(card.name) ||
    completeComboNames.has(card.name) ||
    completeComboNames.has(frontFaceName(card.name)) ||
    !!card.isStapleRock ||
    STAPLE_ROCK_NAMES.has(card.name) ||
    // #1022 gap fix: a roleless protection/free-interaction piece (Heroic
    // Intervention/Fierce Guardianship-class) shouldn't be evictable here just
    // because it happens to also carry a reactive-role tag — every sibling
    // pass (Smart Trim, phaseBracketConverge, phaseBudgetConverge,
    // phaseCoherenceRepair) already checks this; this pass hadn't yet.
    readsAsProtection(card);

  // Nonbo-flagged cards evict first (E80 tie-in — the Isshin motivating case:
  // self-damaging wipes in a go-wide token shell). Recomputed here from the
  // same pure building blocks coherenceAudit.ts uses at the very end of
  // generation — that audit hasn't run yet at this insertion point (it's
  // report-only, over the truly-final deck), so this re-derives the nonbo
  // signal rather than reading a finding list that doesn't exist yet.
  const invested = new Set(analyzeDeckSynergy([...commanders, ...nonLands()]).invested);
  const nonboNames = new Set(
    nonboFindings(nonLands(), invested)
      .map((f) => f.card)
      .filter((c): c is string => !!c)
  );

  // Real (not per-card-capped) deck total, tracked live across swaps so a
  // conversion's net price delta can be checked against the ACTUAL remaining
  // headroom to the total-deck budget ask — a per-card cap alone (BudgetTracker
  // .getEffectiveCap) can't see that THIS swap also removes a cheaper card,
  // so it let a $1.75 upgrade through even though the deck had only $1.38 of
  // headroom left (krenko-budget50 breach).
  const priceOf = (card: ScryfallCard): number => {
    const p = getCardPrice(card, ctx.currency);
    return p ? parseFloat(p) || 0 : 0;
  };
  let runningTotal =
    ctx.deckBudget != null
      ? [...nonLands(), ...state.categories.lands].reduce((sum, c) => sum + priceOf(c), 0)
      : 0;

  const removeCard = (card: ScryfallCard, category: DeckCategory, role?: RoleKey) => {
    state.categories[category] = state.categories[category].filter((c) => c !== card);
    state.usedNames.delete(card.name);
    if (card.name.includes(' // ')) state.usedNames.delete(frontFaceName(card.name));
    // role is undefined for a roleless filler donor (Phase 3 backfill) — no
    // role count to decrement.
    if (role) liveRoleCounts[role] = Math.max(0, (liveRoleCounts[role] ?? 0) - 1);
  };

  const addCard = (card: ScryfallCard) => {
    stampRoleSubtypes(card);
    routeCardByType(card, state.categories);
    state.usedNames.add(card.name);
    if (card.name.includes(' // ')) state.usedNames.add(frontFaceName(card.name));
    const role = countedRoleOf(card);
    if (role) liveRoleCounts[role] = (liveRoleCounts[role] ?? 0) + 1;
    if (state.gameChangerNames.has(card.name)) {
      card.isGameChanger = true;
      ctx.gameChangerCount.value++;
    }
    ctx.bracketGuard?.record(card.name);
    if (!isOwnedBudgetExempt(card.name, collectionNames, ctx.ignoreOwnedBudget)) {
      ctx.budgetTracker?.deductCard(card);
    }
  };

  // A candidate's OWN role (if any) must not be pushed over ITS cap — this is
  // what keeps the pass from relocating the surplus onto a sibling reactive
  // role. A candidate sharing the EVICTED card's own role is always fine
  // regardless of that role's current count: the swap removes one and adds
  // one back into the SAME role, netting to zero change — checking it
  // against the (not-yet-decremented) pre-swap count would reject a same-role
  // quality upgrade every single time a role is over cap, which is exactly
  // the case this pass runs in. On a thin/narrow pool (e.g. mono-color) a
  // same-role upgrade can be the only kind of legal replacement available at
  // all — wrongly blocking it here silently zeroed out entire decks.
  const destinationRoleOk = (card: ScryfallCard, evictedRole: RoleKey): boolean => {
    const role = countedRoleOf(card);
    if (!role || role === evictedRole) return true;
    return (liveRoleCounts[role] ?? 0) < capOf(role);
  };

  // Priority+lift "survival score" — the SAME signal used to rank incoming
  // candidates, applied symmetrically to outgoing ones. Deliberately NOT
  // deckGenerator.ts's computeTrimResistance: that function's base term is
  // "position within its category array", a proxy for "picked early = good"
  // that holds for the ORIGINAL type-pass pick order but breaks by the time
  // this pass runs — curve-fit and the early-ramp CMC bonus can plant a
  // 0-cost, low-inclusion rock near the front of `categories.ramp` (small
  // index = high resistance) while a much better card lands later in the
  // same pass (large index = low resistance), inverting eviction order on
  // real decks (Kozilek: Mox Diamond/Manakin survived, Thran Dynamo/Rise of
  // the Eldrazi got cut). Folding in liftScoreOf also protects a card whose
  // regex tagger role reads reactive but is actually a live payoff (Krenko's
  // Warstorm Surge, tagged 'removal', lift-connected to the goblin cluster).
  // E112/E113 coordination fix: for the boardwipe role specifically, fold in
  // wipeQualityPenalty (asymmetry + own-board collateral) so a symmetric or
  // high-collateral wipe scores as the WORST card to keep even when its raw
  // EDHREC priority is high — otherwise this survival score is priority-only
  // and a low-priority-but-deck-appropriate wipe (Wrath of God for an
  // enchantress deck) gets evicted ahead of a higher-priority but
  // self-nuking one (Farewell/Austere Command), the exact opposite of what
  // E112 exists to prevent. See cardPicking.ts's wipeQualityPenalty doc for
  // why this is a dominant term, not a capped nudge.
  const wipeKeep: WipeKeepContext = {
    stapleBar: STAPLE_INCLUSION_BAR,
    colorlessDeck: colorIdentity.length === 0,
    isOneSidedWipe,
    isColoredOnlyWipe,
    getWipeScope,
    deckTypeTargets: ctx.deckTypeTargets,
  };
  const survivalScoreOf = (
    card: ScryfallCard,
    role: RoleKey,
    liftBoosts: Map<string, number>
  ): number => {
    const ec = getByCardName(poolByName, card.name);
    const priority = ec
      ? calculateCardPriority(ec, state.cfg.brewLevel)
      : (roleAverageInclusion.get(role) ?? 0);
    const quality = role === 'boardwipe' ? wipeKeepPenalty(card, ec?.inclusion, wipeKeep) : 0;
    const ownedBoost = ownedBoostFor(card.name, !!ec && isHighSynergyCard(ec));
    return priority + (liftBoosts.get(card.name) ?? 0) - quality + ownedBoost;
  };

  // Best pool candidate clearing every hard gate the pick-time path enforces
  // — mirrors findCandidate (phaseCoherenceRepair.ts) / findReplacement
  // (phaseBudgetConverge.ts), ranked by calculateCardPriority blended with
  // the validated EDHREC lift clusterScore boost (packageBoost.ts's
  // computeLiftPickBoosts — reused untouched, not re-derived).
  //
  // E166 (closed in E476): every role this pass reads — the eviction list,
  // `addCard`/`removeCard`'s count moves, `destinationRoleOk`, the same-role
  // check, `roleFilter`, the deficit donor and `roleAverageInclusion` — goes
  // through `countedRoleOf`, the role `computeRoleCounts` seeds
  // `liveRoleCounts` from. Before, the seed was validated but every move was
  // the raw tag, and the two drifted in both directions: Phase 3 backfilled
  // Sun Titan under Ramp's banner though the report never counted it, and
  // meren evicted Liliana, Dreadhorde General "because wipes are 4/2" when
  // the validated count never held her, so the pass stopped at a phantom 2/2
  // and shipped three wipes under a note saying it runs one fewer.
  // E572: a leaving card's inclusion, its role's average when it has no entry.
  const inclusionOfEvicted = (card: ScryfallCard, role: RoleKey | null): number =>
    getByCardName(poolByName, card.name)?.inclusion ??
    (role ? roleAverageInclusion.get(role) : undefined) ??
    0;

  const findReplacement = (
    evictedScore: number,
    evictedPrice: number,
    evictedRole: RoleKey,
    /** false = role-exit only (defect 6a): a candidate sharing the evicted
     *  card's own role is rejected here, forcing a genuine reduction in the
     *  over-cap role's count rather than a same-role churn that leaves the
     *  overage exactly as bad as before. */
    allowSameRole: boolean,
    /** E113 follow-up (half b): restricts the pool to exactly this role —
     *  used by the Phase 3 deficit backfill, which must seat a boardwipe
     *  specifically, not "whatever payoff ranks highest overall" (that's
     *  Phase 1/2's job). Undefined for every existing caller (unchanged
     *  behavior). */
    roleFilter?: RoleKey,
    /** E563: skips a candidate the keeper blocks for the evicted card. */
    canReplace?: (card: ScryfallCard) => boolean,
    /** E572: leaving card's inclusion for the price bar; undefined skips it. */
    evictedInclusion?: number,
    /** How far the replacement must clear the evicted card's score. */
    margin: number = MIN_IMPROVEMENT_MARGIN
  ): ScryfallCard | null => {
    const eligible = pool.filter(
      (c) =>
        (!roleFilter || poolRoleOf(c.name) === roleFilter) &&
        !state.usedNames.has(c.name) &&
        !state.bannedCards.has(c.name) &&
        ctx.scryfallCardMap.has(c.name) &&
        !ctx.isSaltBlocked?.(c.name) &&
        (!ownedOnly || !notInCollection(c.name, collectionNames))
    );
    const liftBoosts = computeLiftPickBoosts(
      eligible.map((c) => c.name),
      ctx.liftScoreOf
    );
    // E112/E113 coordination fix: the SAME wipeQualityPenalty survivalScoreOf
    // applies above also has to govern which REPLACEMENT candidate wins a
    // boardwipe slot — otherwise a symmetric/high-collateral wipe can still
    // win re-entry here on raw priority alone even after a worse one was
    // just evicted for exactly that reason (this is the "pick-time swap"
    // shape of the krenko regression: Vandalblast evicted, a higher-
    // inclusion but self-nuking symmetric wipe seated in its place).
    const ranked = eligible
      .map((ec) => {
        const role = poolRoleOf(ec.name);
        const scryfallCard = role === 'boardwipe' ? ctx.scryfallCardMap.get(ec.name) : undefined;
        const quality = scryfallCard ? wipeKeepPenalty(scryfallCard, ec.inclusion, wipeKeep) : 0;
        const ownedBoost = ownedBoostFor(ec.name, isHighSynergyCard(ec));
        return {
          ec,
          score:
            calculateCardPriority(ec, state.cfg.brewLevel) +
            (liftBoosts.get(ec.name) ?? 0) -
            quality +
            ownedBoost,
        };
      })
      .sort((a, b) => b.score - a.score);

    for (const { ec, score } of ranked) {
      if (score < evictedScore + margin) break; // sorted desc — nothing further clears the bar
      const card = ctx.scryfallCardMap.get(ec.name)!;
      // E485: the pool is `allNonLand`, which still carries utility lands. A
      // conversion swaps a spell slot, so a land here pushes the deck past its
      // tuned land count (kozilek shipped 40 on 38: Oblivion Stone -> Eldrazi
      // Temple). An MDFC whose FRONT is a spell stays eligible.
      if (getFrontFaceTypeLine(card).includes('Land')) continue;
      if (ctx.cardAllowed && !ctx.cardAllowed(card)) continue;
      if (!fitsColorIdentity(card, colorIdentity)) continue;
      const isGC = state.gameChangerNames.has(ec.name);
      if (isGC && ctx.gameChangerCount.value >= ctx.maxGameChangers) continue;
      if (ctx.bracketGuard?.exceedsCeiling(ec.name)) continue;
      if (!isOwnedBudgetExempt(ec.name, collectionNames, ctx.ignoreOwnedBudget)) {
        const cap = ctx.budgetTracker?.getEffectiveCap(ctx.maxCardPrice) ?? ctx.maxCardPrice;
        if (exceedsMaxPrice(card, cap, ctx.currency)) continue;
      }
      if (!isOwnedRarityExempt(ec.name, collectionNames, ctx.ignoreOwnedRarity)) {
        if (exceedsMaxRarity(card, ctx.maxRarity)) continue;
      }
      if (exceedsCmcCap(card, ctx.maxCmc)) continue;
      if (notOnArena(card, ctx.arenaOnly)) continue;
      if (!destinationRoleOk(card, evictedRole)) continue;
      if (canReplace && !canReplace(card)) continue;
      if (!allowSameRole && countedRoleOf(card) === evictedRole) continue; // defect 6a: role-exit phase only
      // Price sanity (E80/#1011 precedent — cardPicking.ts's PRICE_SANITY_RATIO
      // = 20, reused verbatim): a candidate dramatically pricier than the card
      // it's replacing is never worth it absent a live combo reason (Kozilek
      // seated a $3000 Mishra's Workshop over a $0.77 card, nearly doubling
      // the deck total with zero price disclosure). Floor the evicted price
      // at $1 so a near-free eviction can't block every candidate outright.
      if (!state.comboCardNames.has(ec.name) && !completeComboNames.has(ec.name)) {
        if (priceOf(card) > Math.max(1, evictedPrice) * PRICE_SANITY_RATIO) continue;
      }
      // E572: a pricier replacement pays the price bar in play rate, budget or not.
      if (
        evictedInclusion !== undefined &&
        !state.comboCardNames.has(ec.name) &&
        !completeComboNames.has(ec.name) &&
        !premiumIsPaidFor({
          incoming: card,
          incomingPrice: priceOf(card),
          incomingInclusion: ec.inclusion,
          leavingPrice: evictedPrice,
          leavingInclusion: evictedInclusion,
        })
      )
        continue;
      // Total-deck budget headroom (see runningTotal doc above) — independent
      // of, and in addition to, the per-card maxCardPrice/effectiveCap gate.
      if (
        ctx.deckBudget != null &&
        !isOwnedBudgetExempt(ec.name, collectionNames, ctx.ignoreOwnedBudget)
      ) {
        const delta = priceOf(card) - evictedPrice;
        const alreadyOverAsk = runningTotal > ctx.deckBudget;
        if (alreadyOverAsk ? delta >= 0 : runningTotal + delta > ctx.deckBudget) continue;
      }
      return card;
    }
    return null;
  };

  // One attempt at a single swap. Tries every currently-evictable candidate
  // worst-first (survival score ascending, nonbo-flagged first) so a single
  // stubborn card with no clearing replacement can't stall the whole pass
  // while other genuinely-worse surplus cards still have a legal conversion
  // available (this silently zeroed out Talrand/meren-budget100/
  // the-ur-dragon/atraxa-bracket2 and cut Isshin off after 1 of ~4 expected
  // conversions). `allowSameRole` gates whether a same-role candidate (net-
  // zero on the over-cap count) is eligible at all — see the two-phase
  // caller below (defect 6a). The walk stays within MAX_EVICTION_REACH of each
  // role's worst card (E488), so it can step past a stuck card but never
  // climb to a role's best one just because evicting it frees money.
  const tryOneConversion = (
    /** 'exit': Phase 1, role exits from a role over its cap. 'exitInCap':
     *  Phase 1b, role exits from a role above target and inside its cap, at
     *  IN_CAP_EXIT_MARGIN. 'upgrade': Phase 2, which also upgrades in a role
     *  at or above target (isUpgradeable), same-role only when the role is not
     *  over its cap (tryCandidate). */
    mode: 'exit' | 'exitInCap' | 'upgrade'
  ): { didConvert: boolean; wasSameRole: boolean } => {
    const allowSameRole = mode === 'upgrade';
    const evictRoles = REACTIVE_ROLES.filter((role) =>
      mode === 'exit'
        ? isOverCap(role)
        : mode === 'exitInCap'
          ? !isOverCap(role) && (liveRoleCounts[role] ?? 0) > (roleTargets[role] ?? 0)
          : isOverCap(role) || isUpgradeable(role)
    );
    if (evictRoles.length === 0) return { didConvert: false, wasSameRole: false };

    const evictable: {
      card: ScryfallCard;
      category: DeckCategory;
      role: RoleKey;
      nonbo: boolean;
    }[] = [];
    for (const cat of Object.keys(state.categories) as DeckCategory[]) {
      if (cat === 'lands') continue;
      const cards = state.categories[cat];
      for (const card of cards) {
        const role = countedRoleOf(card);
        if (!role || !evictRoles.includes(role)) continue;
        if (isProtected(card)) continue;
        evictable.push({ card, category: cat, role, nonbo: nonboNames.has(card.name) });
      }
    }
    if (evictable.length === 0) return { didConvert: false, wasSameRole: false };

    const liftBoosts = computeLiftPickBoosts(
      evictable.map((e) => e.card.name),
      ctx.liftScoreOf
    );
    // The role most over its own target goes first; survival orders cards
    // within it. Ranking every over-cap role by survival alone spent
    // meren-budget100's one affordable replacement on a draw card 30% over
    // target (Fiend Artisan) while ramp sat 73% over and kept its filler
    // (E476 gate). If the worst role has no legal swap, the loop below falls
    // through to the next one.
    const overageOf = (role: RoleKey): number =>
      (liveRoleCounts[role] ?? 0) / Math.max(1, roleTargets[role] ?? 0);
    const scored = evictable
      .map((e) => ({ ...e, survival: survivalScoreOf(e.card, e.role, liftBoosts) }))
      .sort(
        (a, b) =>
          Number(b.nonbo) - Number(a.nonbo) ||
          overageOf(b.role) - overageOf(a.role) ||
          a.survival - b.survival
      );
    // Each role's worst evictable survival, the anchor for MAX_EVICTION_REACH.
    // A nonbo-flagged card works against the plan, so it neither sets the
    // anchor nor is held to it.
    const worstSurvival = new Map<RoleKey, number>();
    for (const e of scored) {
      if (e.nonbo) continue;
      worstSurvival.set(e.role, Math.min(worstSurvival.get(e.role) ?? Infinity, e.survival));
    }

    // The legal swap for one candidate, or null (outside the eviction reach,
    // under the role's own target, or nothing clears the gates).
    const tryCandidate = (candidate: (typeof scored)[number]) => {
      if (
        !candidate.nonbo &&
        candidate.survival > (worstSurvival.get(candidate.role) ?? Infinity) + MAX_EVICTION_REACH
      ) {
        return null;
      }
      const roleTarget = roleTargets[candidate.role] ?? 0;
      const beforeCount = liveRoleCounts[candidate.role] ?? 0;
      // A role at or above target but not over its cap only trades within
      // itself (E1061), so its count never moves.
      const sameRoleOnly = allowSameRole && !isOverCap(candidate.role);
      // Never evict below the role's own target — should be unreachable (the
      // outer isOverCap guard only evicts from counts strictly over cap, and
      // cap >= target by construction), asserted defensively rather than
      // trusted silently.
      if (!sameRoleOnly && beforeCount - 1 < roleTarget) return null;

      const evictedPrice = priceOf(candidate.card);
      const replacement = findReplacement(
        candidate.survival,
        evictedPrice,
        candidate.role,
        allowSameRole,
        sameRoleOnly ? candidate.role : undefined,
        (incoming) => !keeps(candidate.card, incoming),
        candidate.nonbo ? undefined : inclusionOfEvicted(candidate.card, candidate.role),
        mode === 'exitInCap' ? IN_CAP_EXIT_MARGIN : MIN_IMPROVEMENT_MARGIN
      );
      if (!replacement) return null; // this candidate has no legal upgrade — try the next-worst one
      if (sameRoleOnly && countedRoleOf(replacement) !== candidate.role) return null;
      const gain =
        (getByCardName(poolByName, replacement.name)?.inclusion ?? 0) -
        inclusionOfEvicted(candidate.card, candidate.role);
      return { candidate, replacement, roleTarget, beforeCount, evictedPrice, gain };
    };

    // Role exits take the worst card of the role most over its target. The
    // same-role upgrades that follow have only two slots (MAX_SAME_ROLE_UPGRADES),
    // so they go to the swaps worth the most across ALL over-cap roles: by
    // role order alone, Meren's two went to a card-draw swap of Grisly Salvage
    // (26.5%) for Bolas's Citadel (5.8%) and to ramp, and the removal swap of
    // Liliana (15.3%) for Grave Pact (33.8%) never ran.
    let chosen: ReturnType<typeof tryCandidate> = null;
    if (allowSameRole) {
      for (const candidate of scored) {
        const found = tryCandidate(candidate);
        if (!found) continue;
        if (
          !chosen ||
          Number(found.candidate.nonbo) > Number(chosen.candidate.nonbo) ||
          (found.candidate.nonbo === chosen.candidate.nonbo && found.gain > chosen.gain)
        ) {
          chosen = found;
        }
      }
    } else {
      for (const candidate of scored) {
        chosen = tryCandidate(candidate);
        if (chosen) break;
      }
    }
    if (chosen) {
      const { candidate, replacement, roleTarget, beforeCount, evictedPrice } = chosen;
      const wasSameRole = countedRoleOf(replacement) === candidate.role;
      const overCap = isOverCap(candidate.role);
      removeCard(candidate.card, candidate.category, candidate.role);
      addCard(replacement);
      runningTotal += priceOf(replacement) - evictedPrice;
      conversionsApplied++;

      const liftedBy = liftersInDeck(
        getLiftIndex(state).get(replacement.name.toLowerCase())?.liftedBy,
        state
      );
      conversions.push({
        cut: candidate.card.name,
        added: replacement.name,
        reason: buildConversionReason({
          role: candidate.role,
          have: beforeCount,
          target: roleTarget,
          nonbo: candidate.nonbo,
          cutName: candidate.card.name,
          addedName: replacement.name,
          liftedBy,
          isRoleExit: !wasSameRole,
          overCap,
          cutPrice: evictedPrice,
          addedPrice: priceOf(replacement),
          currency: ctx.currency,
        }),
      });
      return { didConvert: true, wasSameRole };
    }

    // Every currently-evictable candidate in this round was rejected —
    // truly nothing left to convert this way.
    return { didConvert: false, wasSameRole: false };
  };

  let conversionsApplied = 0;
  let sameRoleUpgrades = 0;

  // Phase 1 (defect 6a): true role-exit conversions ONLY — a candidate whose
  // role differs from the evicted card's (or has none) actually REDUCES the
  // over-cap role's count. Runs to exhaustion across every over-cap role
  // before phase 2 ever starts, so the bounded 6-swap budget is spent on
  // real fixes first.
  while (conversionsApplied < MAX_SURPLUS_CONVERSIONS) {
    if (!tryOneConversion('exit').didConvert) break;
  }

  // Phase 1b (E1061): role exits from a role above target but inside its cap,
  // at the higher bar (MAX_IN_CAP_EXITS doc).
  for (
    let inCapExits = 0;
    inCapExits < MAX_IN_CAP_EXITS && conversionsApplied < MAX_SURPLUS_CONVERSIONS;
    inCapExits++
  ) {
    if (!tryOneConversion('exitInCap').didConvert) break;
  }

  // Phase 2: same-role quality upgrades — net-zero on the role's count (see
  // destinationRoleOk doc), so these never reduce an overage. Only attempted
  // once phase 1 is exhausted, and capped well below the total budget so
  // churn can't crowd out the pass's actual job (meren-budget100: 5 of 6
  // swaps were same-role churn on cardDraw while removal, the deck's
  // largest disclosed overage, got zero attempts).
  while (
    conversionsApplied < MAX_SURPLUS_CONVERSIONS &&
    sameRoleUpgrades < MAX_SAME_ROLE_UPGRADES
  ) {
    const result = tryOneConversion('upgrade');
    if (!result.didConvert) break;
    if (result.wasSameRole) sameRoleUpgrades++;
  }

  // Worst (lowest-priority) currently-donatable filler for a Phase 3
  // backfill: not protected, not itself a card of the role being backfilled
  // (never cut a wipe to make room for a wipe, never cut removal to make
  // room for removal), and — if it carries a role — that role has slack
  // above ITS OWN target so freeing the slot can't open a NEW deficit
  // elsewhere (this is also what lets a boardwipe donate to a removal
  // backfill, or vice versa, exactly when — and only when — that role has
  // slack above its own target; no separate special-case needed). liftBoosts
  // protects a lift-connected filler card from being evicted ahead of a
  // genuinely replaceable one, same protection Phase 1/2 give outgoing
  // reactive-role cards.
  //
  // isFreeInteraction is checked HERE only: isProtected() leaves a roleless
  // free-interaction card (Fierce Guardianship) unprotected, and widening it
  // would change Phase 1/2 eviction behavior.
  const findRoleDeficitDonor = (
    deficitRole: RoleKey
  ): { card: ScryfallCard; category: DeckCategory } | null => {
    const probe = findReplacement(-Infinity, Infinity, deficitRole, true, deficitRole) ?? undefined;
    let blockedByKeeper = false;
    const candidates: { card: ScryfallCard; category: DeckCategory }[] = [];
    for (const cat of Object.keys(state.categories) as DeckCategory[]) {
      if (cat === 'lands') continue;
      for (const card of state.categories[cat]) {
        const role = countedRoleOf(card);
        if (role === deficitRole || isProtected(card) || isFreeInteraction(card)) continue;
        if (keeps(card, probe)) {
          blockedByKeeper = true; // E563: only a downgrade of a kept card is blocked
          continue;
        }
        if (role) {
          const roleTarget = roleTargets[role] ?? 0;
          if ((liveRoleCounts[role] ?? 0) - 1 < roleTarget) continue;
        }
        candidates.push({ card, category: cat });
      }
    }
    if (candidates.length === 0) {
      if (blockedByKeeper) state.keeperBlocked?.add(`role:${deficitRole}`); // no donor left to give
      return null;
    }
    const liftBoosts = computeLiftPickBoosts(
      candidates.map((c) => c.card.name),
      ctx.liftScoreOf
    );
    // Same pool-absent-`?? 0` and ownership gaps survivalScoreOf/scoreOf
    // (phaseLandSqueezeReconcile.ts) already close: a pool-absent donor falls
    // back to its role's average inclusion (or the deck-average priority for
    // a roleless one), never a hard 0 that guarantees it reads as the worst
    // possible donor; and an owned card gets the SAME ownedBoostFor term
    // pick time already gave it, so it doesn't look like the worst donor here
    // just because collectionStrategy='prefer' was the only reason it made
    // the cut in the first place.
    const donorScore = (card: ScryfallCard): number => {
      const ec = getByCardName(poolByName, card.name);
      const role = countedRoleOf(card);
      const roleFallback = role ? roleAverageInclusion.get(role) : undefined;
      const priority = ec
        ? calculateCardPriority(ec, state.cfg.brewLevel)
        : (roleFallback ?? deckAveragePriority);
      const ownedBoost = ownedBoostFor(card.name, !!ec && isHighSynergyCard(ec));
      return priority + (liftBoosts.get(card.name) ?? 0) + ownedBoost;
    };
    candidates.sort((a, b) => donorScore(a.card) - donorScore(b.card)); // ascending: worst first
    return candidates[0];
  };

  // Phase 3 (E113 follow-up, half b — boardwipe only; E160 generalizes to
  // every DEFICIT_BACKFILL_ROLES member). Nothing upstream of this pass — or
  // any other post-fill phase — ever ADDS a card to close a role deficit;
  // ROLE_DEFICIT_TRIM_BOOST (phaseSmartTrim.ts et al.) only PROTECTS an
  // at/under-target role from being cut further, it never proactively fills
  // the gap. Iterates DEFICIT_BACKFILL_ROLES IN ORDER — boardwipe exhausts
  // its own deficit (bounded by the shared conversionsApplied budget) before
  // removal gets a turn, preserving the original E113 priority when both
  // roles are deficient and the budget is tight (see DEFICIT_BACKFILL_ROLES'
  // own doc). Bounded by the same MAX_SURPLUS_CONVERSIONS budget as Phases
  // 1/2 above (shared conversionsApplied counter) so a pathological deficit
  // can't run away. The incoming card is ranked through findReplacement like
  // every other pick here (see its roleFilter param).
  for (const role of DEFICIT_BACKFILL_ROLES) {
    while (conversionsApplied < MAX_SURPLUS_CONVERSIONS) {
      const target = roleTargets[role] ?? 0;
      const haveBefore = liveRoleCounts[role] ?? 0;
      if (haveBefore >= target) break;
      const donor = findRoleDeficitDonor(role);
      if (!donor) break;
      const donorPrice = priceOf(donor.card);
      const fits = (i: ScryfallCard) => !keeps(donor.card, i);
      const donorIncl = inclusionOfEvicted(donor.card, countedRoleOf(donor.card));
      const replacement = findReplacement(-Infinity, donorPrice, role, true, role, fits, donorIncl);
      if (!replacement) break;

      removeCard(donor.card, donor.category, countedRoleOf(donor.card) ?? undefined);
      addCard(replacement);
      runningTotal += priceOf(replacement) - donorPrice;
      conversionsApplied++;

      const liftedBy = liftersInDeck(
        getLiftIndex(state).get(replacement.name.toLowerCase())?.liftedBy,
        state
      );
      conversions.push({
        cut: donor.card.name,
        added: replacement.name,
        reason: buildBackfillReason({
          role,
          haveBefore,
          target,
          cutName: donor.card.name,
          addedName: replacement.name,
          liftedBy,
          cutPrice: donorPrice,
          addedPrice: priceOf(replacement),
          currency: ctx.currency,
        }),
      });
    }
  }

  // The whole-deck search keeps the roles this pass trimmed trimmed (E513).
  state.surplusCuts = conversions.map((c) => c.cut);
  return { conversions };
}
