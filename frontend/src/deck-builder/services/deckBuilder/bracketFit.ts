/**
 * Bracket Fit — the pure, deterministic coaching engine behind the POWER tab's
 * Bracket panel.
 *
 * When a user picks a TARGET bracket (Deck.bracketOverride) that differs from
 * the deck's estimated bracket, this module produces a concrete plan of card
 * MOVES to close the gap:
 *
 *   - too-strong (estimated > target) → CUT moves (each with an optional
 *     same-role lower-bracket REPLACEMENT, emitted as a 'swap').
 *   - too-weak  (estimated < target)  → ADD moves (power the deck up).
 *   - aligned   (estimated === target)→ no moves; a small confirmation.
 *
 * It is explainable rather than guesswork because the bracket estimator already
 * exposes EXACTLY which named cards trigger each signal (game changers, mass
 * land denial, extra turns, fast mana, tutors, combos). The downshift
 * planner uses a VERIFY LOOP: it re-runs the real {@link estimateBracket} with
 * the proposed cuts removed and keeps cutting only until the bracket actually
 * drops to the target — producing the MINIMAL achieving set, never over-cutting.
 *
 * This module is PURE and synchronous. The target-bracket EDHREC card pool
 * (used for replacements and adds) and the oneAway combos are passed in as
 * ARGUMENTS — nothing is fetched here. The UI layer adapts each
 * {@link BracketFitMove} into a `Change` for the shared <DeckCardRow>.
 */
import type {
  EDHRECCard,
  EDHRECCommanderData,
  DetectedCombo,
  GapAnalysisCard,
} from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import {
  countsTowardComboFloor,
  floorsAtFourAlone,
  bracketsBelow,
  isSureTwoCardCombo,
  numberedComboFloor,
  estimateBracket,
  isFastMana,
  isPermanentFastManaGameChanger,
  isMassLandDenialFloor,
  isTutor,
  type BracketEstimation,
} from './bracketEstimator';
import { getCardRole, isExtraTurn } from '@/deck-builder/services/tagger/client';
import { bracketCeilings } from './bracketGuard';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import { getEdhrecCardPrice } from '@/deck-builder/lib/edhrecUtils';
import { ROLE_LABELS } from './deckAnalyzer';
import { calculateCardPriority } from './cardPicking';

/** Inclusion % for a deck card, falling back to its front face (E490). */
function inclusionOf(map: Record<string, number>, name: string): number {
  return map[name] ?? map[frontFaceName(name)] ?? 0;
}

// ── Types ──────────────────────────────────────────────────────────────────

export type BracketFitDirection = 'aligned' | 'too-strong' | 'too-weak';

/** The signal category that triggered (or motivated) a move. */
export type BracketFitSignal =
  | 'game-changer'
  | 'fast-mana-game-changer'
  | 'mass-land-denial'
  | 'combo'
  | 'extra-turn'
  | 'fast-mana'
  | 'tutor'
  | 'upshift-gc'
  | 'upshift-combo'
  | 'upshift-fill';

/**
 * A single proposed move, shaped so the UI can convert it 1:1 into a `Change`:
 *   - type 'cut'  → cut `name` (no replacement found / not applicable).
 *   - type 'swap' → cut `name`, add `inName` (same-role, lower-power).
 *   - type 'add'  → add `name`.
 */
export interface BracketFitMove {
  type: 'add' | 'cut' | 'swap';
  /** Card to cut (cut/swap) or add (add). */
  name: string;
  /** Replacement to add (swap only). */
  inName?: string;
  /** Bracket-grounded explanation of why this move helps reach the target. */
  reason: string;
  /** The signal category that triggered this move. */
  signal: BracketFitSignal;
  /** Functional role of the relevant card (cut card for cut/swap, add card for add). */
  role?: string;
  /** Display label for `role`. */
  roleLabel?: string;
  /** EDHREC inclusion% — for the replacement (swap) or the added card (add). */
  inclusion?: number;
  /** EDHREC synergy — for the replacement (swap) or the added card (add). */
  synergy?: number;
  /** True when the cut card (cut/swap) is a Game Changer. */
  isGameChanger?: boolean;
  /**
   * True when the INCOMING card of a swap is a Game Changer. Only set on upshift
   * swaps (where the replacement coming in can be a power card); downshift swaps
   * filter the replacement so it can never be a GC, leaving this undefined. Lets
   * the adapter flag the GC badge on the right card (the row surfaces the
   * incoming card as primary).
   */
  inIsGameChanger?: boolean;
  /** Mana value of the replacement/added card when known. */
  cmc?: number;
  /** Type line of the replacement/added card when known. */
  typeLine?: string;
  /** Image of the replacement/added card when known. */
  imageUrl?: string;
}

export interface BracketFitPlan {
  direction: BracketFitDirection;
  targetBracket: 1 | 2 | 3 | 4 | 5;
  detectedBracket: number;
  moves: BracketFitMove[];
  /** Short human summary of the plan (e.g. "Cut 2 cards to reach Bracket 2"). */
  summary: string;
  /** True when the target is reachable with the produced moves. */
  achievable: boolean;
  /** Extra note: unreachable explanation, aligned confirmation, or B5-ceiling info. */
  note?: string;
  /** True when the EDHREC pool was unavailable (offline) → replacements/adds limited. */
  offlineDegraded?: boolean;
}

/** Inputs shared by both directions and the top-level entry point. */
export interface BracketFitInput {
  /** The deck's current estimation (from estimateBracket). */
  estimation: BracketEstimation;
  /** Game Changer name set (as passed to estimateBracket). */
  gameChangerNames: Set<string>;
  /** Every card name in the deck, commanders included (as estimateBracket gets it). */
  allCardNames: string[];
  /** Complete in-deck combos (from comboMatchesToDetected). */
  detectedCombos: DetectedCombo[];
  /** Average CMC (as passed to estimateBracket). */
  averageCmc: number;
  /**
   * Per-card mana value + land flag for every mainboard card name. Lets the
   * verify loop recompute the deck's non-land average CMC after cuts (cutting a
   * 0-cmc fast-mana rock raises the real average, lowering the soft curve bonus),
   * instead of re-estimating with the stale pre-cut average. Absent → the loop
   * falls back to the original `averageCmc`.
   */
  cardCmcMap?: Record<string, { cmc: number; isLand: boolean }>;
  /** Role counts (as passed to estimateBracket). */
  roleCounts: Record<string, number> | undefined;
  /**
   * Role count targets (e.g. from getDynamicRoleTargets). Optional — when
   * present, upshift cut-picking deprioritizes a card whose role is already at
   * or below its target (protects role floors like removal/ramp during a
   * push-up), falling back to it only when no floor-safe alternative exists.
   * Absent → no floor protection (unchanged behavior).
   */
  roleTargets?: Record<string, number>;
  /** Target-bracket EDHREC pool for replacements & adds. null = offline degraded. */
  targetPool: EDHRECCommanderData | null;
  /** EDHREC inclusion per in-deck card (name → %). Picks lowest-inclusion GC to cut first. */
  cardInclusionMap: Record<string, number>;
  /**
   * Force-included staple mana rocks (Sol Ring/Arcane Signet — see
   * phaseStapleManaRocks.ts's isStapleRock). They're absent from a
   * lower-bracket EDHREC pool (staple-injected, not picked from it), so they
   * read `cardInclusionMap[name] ?? 0` — the same "lowest inclusion first"
   * combo-piece sort below would then cut a real staple to break a combo
   * before touching its actual niche partner (e.g. Hullbreaker Horror +
   * Sol Ring: Sol Ring always loses on inclusion alone). This set makes the
   * combo-piece victim sort prefer a non-staple piece first; a staple is
   * only ever the cut when every other piece of that combo is ALSO a
   * staple. Absent/undefined → identical behavior to before (no staple ever
   * outranked on this axis).
   */
  stapleNames?: Set<string>;
  /** One-away combos — highest-priority adds when powering up. */
  oneAwayCombos: ComboMatch[];
  /** Gap-analysis cards (top EDHREC adds not in deck) — soft upshift adds. */
  gapAnalysis: GapAnalysisCard[];
  /**
   * Commander name(s) — excluded from upshift cut-candidate picking so the
   * "make room" pass never proposes cutting the commander. Absent → treated as
   * no commanders (every name is cuttable).
   */
  commanderNames?: string[];
  /**
   * True when the mainboard is at its size limit (a tuned 100-card Commander deck
   * is always full). When full, each upshift ADD is pre-paired with a suggested
   * cut and emitted as a SWAP — so the add never trips the editor's
   * replace-when-full prompt. When the deck still has open slots, adds stay pure.
   */
  deckFull?: boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function roleLabelFor(role: string | null | undefined): string | undefined {
  if (!role) return undefined;
  return ROLE_LABELS[role];
}

/** Game Changers per bracket: B1/B2 0, B3 3, B4 6, B5 unlimited (bracketGuard's ceilings). */
function gameChangerAllowance(target: number): number {
  return bracketCeilings(target as 1 | 2 | 3 | 4 | 5).gameChangers;
}

/** Fast mana Game Changers per bracket: none below 4, three at 4 (one floors 4, a fourth 5). */
function fastManaGameChangerAllowance(target: number): number {
  return bracketCeilings(target as 1 | 2 | 3 | 4 | 5).fastManaGameChangers;
}

/**
 * Re-run the real estimator over a candidate card list, with the proposed cuts
 * applied. A combo is dropped from the detected list once any of its pieces has
 * been cut — the estimator keys combo floors off the detected-combo list, not
 * the card list, so the verify loop must break combos explicitly to see the
 * floor fall.
 */
function reestimate(
  cardNames: string[],
  cutSet: Set<string>,
  input: Pick<
    BracketFitInput,
    | 'detectedCombos'
    | 'averageCmc'
    | 'roleCounts'
    | 'gameChangerNames'
    | 'cardCmcMap'
    | 'commanderNames'
  >
): BracketEstimation {
  const liveCombos =
    cutSet.size === 0
      ? input.detectedCombos
      : input.detectedCombos.filter((c) => !c.cards.some((piece) => cutSet.has(piece)));
  return estimateBracket(
    cardNames,
    liveCombos,
    recomputeAverageCmc(cardNames, input.cardCmcMap, input.averageCmc),
    undefined,
    input.roleCounts,
    input.gameChangerNames,
    input.commanderNames
  );
}

/**
 * Recompute the non-land average CMC over the surviving card list, so the verify
 * loop scores the deck as it'll actually be after the cuts. Without this, cutting
 * 0-cmc fast mana would leave the stale (lower) average in place, inflating the
 * soft curve bonus and causing the loop to over-cut. Falls back to the original
 * average when no per-card map is available (e.g. offline / unit tests).
 */
function recomputeAverageCmc(
  cardNames: string[],
  cardCmcMap: Record<string, { cmc: number; isLand: boolean }> | undefined,
  fallback: number
): number {
  if (!cardCmcMap) return fallback;
  let sum = 0;
  let count = 0;
  for (const name of cardNames) {
    const entry = cardCmcMap[name];
    if (!entry || entry.isLand) continue;
    sum += entry.cmc;
    count++;
  }
  return count > 0 ? sum / count : fallback;
}

/** Cards in the deck for fast membership tests, plus DFC front faces. */
function deckNameSet(allCardNames: string[]): Set<string> {
  const set = new Set<string>();
  for (const name of allCardNames) {
    set.add(name);
    if (name.includes(' // ')) set.add(frontFaceName(name));
  }
  return set;
}

/**
 * Map a combo to the in-deck card names it uses. DetectedCombo carries card
 * names directly; ComboMatch carries oracle ids + a card list with names.
 */
function comboCardNames(combo: DetectedCombo): string[] {
  return combo.cards;
}

/**
 * True when `name` would re-trigger a bracket signal the coach is trying to
 * lower or route around: a Game Changer, mass land denial, extra turns, a
 * fast mana, or a tutor. Shared by the downshift replacement
 * finder (never swap IN a power signal) and deck generation's bracket
 * convergence pass (never swap one back in) — one predicate, so the two
 * can't drift onto separately-inlined checks.
 */
export function isPowerSignal(name: string, gameChangerNames: Set<string>): boolean {
  return (
    gameChangerNames.has(name) ||
    isMassLandDenialFloor(name) ||
    isExtraTurn(name) ||
    isFastMana(name) ||
    isTutor(name)
  );
}

/**
 * Adapt a one-away {@link ComboMatch} into the {@link DetectedCombo} shape
 * `countsTowardComboFloor` / `floorsAtFourAlone` expect, as if its one missing
 * piece were already in the deck — so the upshift planner can ask "would
 * completing this actually move the bracket?" with the same predicates the
 * estimator itself uses, instead of assuming every completion helps.
 */
function comboMatchAsComplete(match: ComboMatch): DetectedCombo {
  return {
    comboId: match.combo.id,
    cards: match.combo.cards.map((c) => c.cardName),
    results: match.combo.produces,
    isComplete: true,
    missingCards: [],
    deckCount: match.combo.popularity,
    bracket: match.combo.bracket,
    bracketTag: match.combo.bracketTag,
    spellbookBracket: match.combo.spellbookBracket,
    cardCount: match.combo.cardCount,
  };
}

// ── Replacement matching ──────────────────────────────────────────────────────

/**
 * Find a same-role/type replacement for a cut card from the target-bracket
 * EDHREC pool. Excludes cards already in the deck and any card that is a
 * bracket power signal itself — a Game Changer, mass land denial, extra
 * turns, fast mana, or a tutor (they'd re-trigger a floor or a soft
 * bump the cut was meant to lower). Also excludes any name in `avoidNames`
 * — the missing piece of a floor-setting one-away combo, so a "helpful"
 * replacement can't complete a combo and re-raise the very floor the cut
 * targets. Highest inclusion wins. Returns null when no suitable card exists
 * (offline, no role match).
 *
 * Ownership preference is applied by the caller (the engine is ownership-blind);
 * the returned card carries `isOwned` from the pool build only if present.
 */
export function findReplacement(
  cutName: string,
  targetPool: EDHRECCommanderData | null,
  deckNames: Set<string>,
  gameChangerNames: Set<string>,
  avoidNames?: ReadonlySet<string>
): GapAnalysisCard | null {
  if (!targetPool) return null;

  const cutRole = getCardRole(cutName);
  const candidates = targetPool.cardlists?.allNonLand ?? [];

  const matches: EDHRECCard[] = [];
  for (const card of candidates) {
    if (deckNames.has(card.name)) continue;
    if (card.isGameChanger || isPowerSignal(card.name, gameChangerNames)) continue;
    if (avoidNames?.has(card.name)) continue;
    // Same functional role (when the cut card has one). When the cut card has
    // no tagger role, fall back to matching primary card type.
    if (cutRole) {
      if (getCardRole(card.name) !== cutRole) continue;
    }
    matches.push(card);
  }

  if (matches.length === 0) return null;

  matches.sort((a, b) => (b.inclusion ?? 0) - (a.inclusion ?? 0));
  const best = matches[0];
  const role = getCardRole(best.name) || undefined;
  return {
    name: best.name,
    price: getEdhrecCardPrice(best) ?? null,
    inclusion: best.inclusion,
    synergy: best.synergy ?? 0,
    typeLine: best.primary_type ?? '',
    cmc: best.cmc,
    imageUrl: best.image_uris?.[0]?.normal,
    role,
    roleLabel: roleLabelFor(role),
  };
}

/** Build a cut/swap move for a card, attaching a replacement when one exists. */
function makeCutMove(
  cutName: string,
  reason: string,
  signal: BracketFitSignal,
  input: BracketFitInput,
  deckNames: Set<string>,
  avoidNames: ReadonlySet<string>
): BracketFitMove {
  const role = getCardRole(cutName) || undefined;
  const replacement = findReplacement(
    cutName,
    input.targetPool,
    deckNames,
    input.gameChangerNames,
    avoidNames
  );
  if (replacement) {
    return {
      type: 'swap',
      name: cutName,
      inName: replacement.name,
      reason,
      signal,
      role,
      roleLabel: roleLabelFor(role),
      isGameChanger: input.gameChangerNames.has(cutName),
      inclusion: replacement.inclusion,
      synergy: replacement.synergy,
      cmc: replacement.cmc,
      typeLine: replacement.typeLine,
      imageUrl: replacement.imageUrl,
    };
  }
  return {
    type: 'cut',
    name: cutName,
    reason,
    signal,
    role,
    roleLabel: roleLabelFor(role),
    isGameChanger: input.gameChangerNames.has(cutName),
  };
}

// ── Downshift (too-strong) ────────────────────────────────────────────────────

/**
 * Compute the minimal set of cuts (with optional replacements) that lowers the
 * estimated bracket to <= target. Uses a verify loop against the real
 * estimateBracket so the produced set is exactly what's needed — no over-cut.
 *
 * Cut prioritization, highest-impact first:
 *   1. Mass land denial (target <= 4 → cut all; only Bracket 5 allows it)
 *   2. Fast mana Game Changers over allowance (none below 4, three at 4)
 *   3. Game Changers over allowance (lowest inclusion first)
 *   4. Combos (target <= 3 → every counted two-card combo, then the multi-card
 *      lines that assemble early or stack up; B3 keeps slow three-card lines)
 *   6. Extra turns (target <= 3 → down to one)
 *   6. Soft bump: cut fast mana (8pts) then tutors (5pts) until soft drops
 *      below the bump threshold.
 */
export function computeDownshiftPlan(
  input: BracketFitInput,
  target: 1 | 2 | 3 | 4 | 5
): BracketFitPlan {
  return computeDownshiftPlanWithTarget(input, target);
}

function computeDownshiftPlanWithTarget(
  input: BracketFitInput,
  target: 1 | 2 | 3 | 4 | 5
): BracketFitPlan {
  const { breakdown } = input.estimation;
  const deckNames = deckNameSet(input.allCardNames);

  // The single missing piece of a one-away combo that would set a floor if
  // completed — never offered as a replacement, or the "fix" completes the
  // combo and re-raises the very floor the cut targets.
  const oneAwayFloorPieces = new Set<string>();
  for (const match of input.oneAwayCombos) {
    const missing = oneAwayMissingNames(match).filter((n) => !deckNames.has(n));
    if (missing.length !== 1) continue;
    if (countsTowardComboFloor(comboMatchAsComplete(match))) oneAwayFloorPieces.add(missing[0]);
  }

  // Never offered as a replacement: the floor pieces above, plus every card a
  // previous cut in this plan already brings in.
  const avoidReplacements = new Set(oneAwayFloorPieces);

  // Mutable working copy of the deck card list and the running cut set.
  let working = [...input.allCardNames];
  const cutMoves: BracketFitMove[] = [];
  const cutSet = new Set<string>();

  const cut = (name: string, reason: string, signal: BracketFitSignal) => {
    if (cutSet.has(name)) return;
    cutSet.add(name);
    working = working.filter((n) => n !== name);
    const move = makeCutMove(name, reason, signal, input, deckNames, avoidReplacements);
    // One card can only come in once: without this, two cuts sharing a role
    // were both offered the pool's top card for it.
    if (move.inName) avoidReplacements.add(move.inName);
    cutMoves.push(move);
  };

  const stillAbove = () => reestimate(working, cutSet, input).bracket > target;

  // Ordered queues of removable trigger cards. We pull from them in priority
  // order inside the verify loop, re-checking after each cut so we never cut
  // more than necessary.

  // 1. Mass land denial — Bracket 5 only.
  const mldQueue = target <= 4 ? [...breakdown.massLandDenialNames] : [];

  const byInclusion = (names: readonly string[]) =>
    [...names].sort(
      (a, b) => inclusionOf(input.cardInclusionMap, a) - inclusionOf(input.cardInclusionMap, b)
    );

  // 2. Fast mana Game Changers over their own allowance, before the general Game
  //    Changer cut: each also counts there, so cutting one eases both limits.
  const fastManaAllowance = fastManaGameChangerAllowance(target);
  const fastManaGcNames = breakdown.fastManaGameChangerNames ?? [];
  const fastManaGcOver = Number.isFinite(fastManaAllowance)
    ? byInclusion(fastManaGcNames).slice(0, Math.max(0, fastManaGcNames.length - fastManaAllowance))
    : [];

  // 3. Game Changers over allowance, lowest inclusion (least central) first.
  const allowance = gameChangerAllowance(target);
  const gcSorted = byInclusion(breakdown.gameChangerNames);
  const gcOverAllowance = Number.isFinite(allowance)
    ? gcSorted.slice(0, Math.max(0, breakdown.gameChangerCount - allowance))
    : [];

  // 4. Combos — break the lowest-value piece, preferring a piece unique to one
  //    combo, and never the commander. Only combos that actually floor the deck:
  //    a combo that sets no floor is fine at B2, and breaking one
  //    once cost a deck its Sol Ring. target <= 2 → every floor-setting combo.
  //    target == 3 → the ones that floor at 4 by themselves go first (any counted
  //    two-card combo, a commander combo); the rest follow, because three-card
  //    lines also floor once they stack up or assemble early, and the verify
  //    loop stops the moment the bracket is low enough.
  const commanderSet = new Set(input.commanderNames ?? []);
  // A combo with Spellbook's number is over the target only when its floor is.
  const floorCombos = input.detectedCombos.filter(
    (c) =>
      countsTowardComboFloor(c) &&
      (c.spellbookBracket != null ? numberedComboFloor(c) > target : target <= 3)
  );
  const comboTargets: { combo: DetectedCombo }[] = (
    target === 3
      ? [
          ...floorCombos.filter((c) => floorsAtFourAlone(c, input.commanderNames)),
          ...floorCombos.filter((c) => !floorsAtFourAlone(c, input.commanderNames)),
        ]
      : floorCombos
  ).map((combo) => ({ combo }));
  // Count how many combos each card appears in (prefer cutting a unique piece).
  const comboPieceFreq = new Map<string, number>();
  for (const { combo } of comboTargets) {
    for (const piece of comboCardNames(combo)) {
      comboPieceFreq.set(piece, (comboPieceFreq.get(piece) ?? 0) + 1);
    }
  }
  const comboQueue: { piece: string; combo: DetectedCombo }[] = [];
  for (const { combo } of comboTargets) {
    const allPieces = comboCardNames(combo);
    const inDeck = allPieces.filter((p) => deckNames.has(p));
    // Only fully-assembled combos floor the bracket — a combo that already
    // lost a piece (e.g. cut in a previous converge round; the caller's
    // detectedCombos are computed once and go stale across rounds) is broken,
    // and cutting its survivors achieves nothing. This once cost a bracket-2
    // deck its Sol Ring: round 1 cut Hullbreaker Horror, round 2 re-targeted
    // the now-broken combo and cut its only remaining piece.
    if (inDeck.length < allPieces.length) continue;
    // The commander is never a cut: with only commander pieces there's nothing to offer.
    const pieces = inDeck.filter((p) => !commanderSet.has(p));
    if (pieces.length === 0) continue;
    // Staple pieces sort LAST (higher precedence than uniqueness/inclusion
    // below) — a staple is only ever the victim once every other piece of
    // this combo is also a staple. Then prefer a piece unique to this combo
    // (freq 1), then lowest inclusion.
    const sorted = [...pieces].sort((a, b) => {
      const stapleA = input.stapleNames?.has(a) ? 1 : 0;
      const stapleB = input.stapleNames?.has(b) ? 1 : 0;
      if (stapleA !== stapleB) return stapleA - stapleB; // non-staple first
      const ua = comboPieceFreq.get(a) ?? 1;
      const ub = comboPieceFreq.get(b) ?? 1;
      if (ua !== ub) return ua - ub; // unique pieces first
      return inclusionOf(input.cardInclusionMap, a) - inclusionOf(input.cardInclusionMap, b);
    });
    comboQueue.push({ piece: sorted[0], combo });
  }

  // 6. Extra turns — two or more floor at 4. Cut down to one when the target
  // is lower than that.
  const extraTurnQueue =
    target <= 3 && breakdown.extraTurnCount >= 2
      ? byInclusion(breakdown.extraTurnNames).slice(0, breakdown.extraTurnCount - 1)
      : [];

  // 6. Soft contributors — fast mana (8pts) first, then tutors (5pts).
  const fastManaQueue = [...breakdown.fastManaNames];
  const tutorQueue = [...breakdown.tutorNames];

  // ── Verify loop ──
  // Drain queues in priority order; after each cut, stop early the moment the
  // re-estimated bracket reaches the target. This yields the minimal set.
  const hardQueues: Array<{
    items: string[];
    signal: BracketFitSignal;
    reason: (name: string) => string;
  }> = [
    {
      items: mldQueue,
      signal: 'mass-land-denial',
      reason: () =>
        `Mass land denial is allowed only at Bracket 5. Cut it to reach Bracket ${target}.`,
    },
    {
      items: fastManaGcOver,
      signal: 'fast-mana-game-changer',
      reason: () =>
        target <= 3
          ? `Fast mana Game Changers set Bracket 4. Cut it to reach Bracket ${target}.`
          : `Bracket 4 allows at most ${fastManaAllowance} fast mana Game Changers.`,
    },
    {
      items: gcOverAllowance,
      signal: 'game-changer',
      reason: () =>
        `Game Changer over the Bracket ${target} limit (${allowance === 0 ? 'none allowed' : `${allowance} allowed`}).`,
    },
    {
      items: comboQueue.map((c) => c.piece),
      signal: 'combo',
      reason: (name) => {
        const line = comboQueue.find((c) => c.piece === name)?.combo;
        if (line?.spellbookBracket != null) {
          const floor = numberedComboFloor(line);
          return floor === 4 && isSureTwoCardCombo(line)
            ? 'Brackets 1 to 3 allow no two-card combos.'
            : `Commander Spellbook rules this combo out of ${bracketsBelow(floor)}.`;
        }
        return target === 3
          ? "Brackets 1 to 3 allow no two-card combos. Counting early three-card lines too is SpellControl's own call."
          : `Infinite combo puts the deck above Bracket ${target}.`;
      },
    },
    {
      items: extraTurnQueue,
      signal: 'extra-turn',
      reason: () => `More than one extra turn puts the deck above Bracket ${target}.`,
    },
  ];

  for (const q of hardQueues) {
    for (const name of q.items) {
      if (!stillAbove()) break;
      cut(name, q.reason(name), q.signal);
    }
    if (!stillAbove()) break;
  }

  // Soft contributors — only if hard cuts didn't already drop us to target.
  if (stillAbove()) {
    for (const name of fastManaQueue) {
      if (!stillAbove()) break;
      cut(name, `Mana acceleration puts the deck above Bracket ${target}.`, 'fast-mana');
    }
  }
  if (stillAbove()) {
    for (const name of tutorQueue) {
      if (!stillAbove()) break;
      cut(name, `Tutors put the deck above Bracket ${target}.`, 'tutor');
    }
  }

  // ── Re-verify with replacements ──
  // The verify loop above only scored the deck with the CUTS applied — a
  // swap's replacement is a real card going back in, and one (or several
  // together) can push the estimate right back above target even though
  // findReplacement already excludes the obvious power signals. Re-check
  // with every accepted replacement in place, in cut order; the first one
  // that would re-raise the bracket degrades to a plain cut instead.
  let withReplacements = [...working];
  for (const move of cutMoves) {
    if (move.type !== 'swap' || !move.inName) continue;
    const candidateNames = [...withReplacements, move.inName];
    if (reestimate(candidateNames, cutSet, input).bracket > target) {
      move.type = 'cut';
      move.inName = undefined;
      move.inclusion = undefined;
      move.synergy = undefined;
      move.cmc = undefined;
      move.typeLine = undefined;
      move.imageUrl = undefined;
    } else {
      withReplacements = candidateNames;
    }
  }

  const achievable = !stillAbove();
  const finalEstimate = reestimate(working, cutSet, input);

  let note: string | undefined;
  if (!achievable) {
    note = `Couldn't reach Bracket ${target}. Still Bracket ${finalEstimate.bracket} after every available cut.`;
  }

  const summary = achievable
    ? `Cut ${cutMoves.length} card${cutMoves.length === 1 ? '' : 's'} to reach Bracket ${target}.`
    : `Best effort: ${cutMoves.length} cut${cutMoves.length === 1 ? '' : 's'}. Still Bracket ${finalEstimate.bracket}.`;

  return {
    direction: 'too-strong',
    targetBracket: target,
    detectedBracket: input.estimation.bracket,
    moves: cutMoves,
    summary,
    achievable,
    note,
    offlineDegraded: input.targetPool === null,
  };
}

// ── Upshift (too-weak) ────────────────────────────────────────────────────────

/**
 * Resolve the missing card names for a oneAway combo. ComboMatch carries oracle
 * ids; the combo's card list maps oracle id → card name.
 */
function oneAwayMissingNames(match: ComboMatch): string[] {
  const missing = new Set(match.missingOracleIds);
  return match.combo.cards.filter((c) => missing.has(c.oracleId)).map((c) => c.cardName);
}

/**
 * Priority lookup for a card name — the same `calculateCardPriority` formula
 * `cardPicking.ts` uses for normal selection (theme synergy + synergy score +
 * inclusion), not raw EDHREC inclusion. Looks the name up in the target-bracket
 * pool (which lists every card played with this commander, in-deck or not, so
 * commander-specific tech scores on its actual synergy/theme fit); falls back
 * to raw inclusion when the pool is unavailable or doesn't carry the card
 * (offline / non-pool card), preserving prior behavior in that case.
 */
function buildPriorityLookup(
  targetPool: EDHRECCommanderData | null,
  cardInclusionMap: Record<string, number>
): (name: string) => number {
  const byName = new Map<string, EDHRECCard>();
  for (const c of targetPool?.cardlists?.allNonLand ?? []) byName.set(c.name, c);
  return (name: string) => {
    const pooled = getByCardName(byName, name);
    return pooled ? calculateCardPriority(pooled) : inclusionOf(cardInclusionMap, name);
  };
}

/**
 * Rank the deck's own cards as upshift cut candidates — the slots to free when a
 * full deck needs room for a power-up add. Lowest priority first (via
 * {@link buildPriorityLookup} — synergy/theme-fit aware, not raw popularity, so
 * commander-specific tech with low generic inclusion isn't mistaken for
 * expendable filler). Never proposes a land, a power signal ({@link
 * isPowerSignal}: a Game Changer, fast mana, a tutor and the rest; keep the
 * power you have), a combo piece (cutting it would lower power — the opposite of the
 * goal), or a commander. When {@link BracketFitInput.roleTargets} is supplied,
 * candidates whose role is already at or below its target are deprioritized
 * (sorted after every role-safe candidate) rather than excluded — a floor-
 * violating cut still happens if no safe alternative exists, it just goes
 * last. The user still confirms every swap, and the row shows the cut card's
 * art, so a borderline suggestion is visible, not silent.
 */
function pickUpshiftCutCandidates(input: BracketFitInput): string[] {
  const commanders = new Set(input.commanderNames ?? []);
  const comboPieces = new Set<string>();
  for (const c of input.detectedCombos) for (const piece of c.cards) comboPieces.add(piece);
  const cmcMap = input.cardCmcMap ?? {};
  const priorityFor = buildPriorityLookup(input.targetPool, input.cardInclusionMap);
  const roleTargets = input.roleTargets;
  const roleCounts = input.roleCounts;

  const candidates = input.allCardNames.filter((name) => {
    if (commanders.has(name)) return false;
    // Keep the power the deck already has: cutting a Game Changer, fast mana
    // or a tutor to make room would undo the adds this plan verified.
    if (isPowerSignal(name, input.gameChangerNames)) return false;
    if (comboPieces.has(name)) return false;
    if (cmcMap[name]?.isLand) return false;
    return true;
  });

  // Role-floor safe candidates first (or all of them when no target data is
  // available), each tier ranked lowest-priority-first.
  const byPriorityAsc = (a: string, b: string) => priorityFor(a) - priorityFor(b);
  const isFloorSafe = (name: string): boolean => {
    if (!roleTargets) return true;
    const role = getCardRole(name);
    if (!role) return true; // no tracked role → cutting it can't breach a floor
    const target = roleTargets[role];
    if (target == null) return true;
    return (roleCounts?.[role] ?? 0) > target;
  };

  const safe = candidates.filter(isFloorSafe).sort(byPriorityAsc);
  const atFloor = candidates.filter((n) => !isFloorSafe(n)).sort(byPriorityAsc);
  return [...safe, ...atFloor];
}

/** Most popular one-away combos to suggest completing (the rest are noise). */
const ONEAWAY_COMBO_LIMIT = 5;
/**
 * Hard ceiling on upshift suggestions. A coaching lane is a focused shortlist,
 * not a rebuild — never propose more moves than a person would actually make
 * (and on a full deck a swap count near 100 is absurd: you can't replace the
 * whole deck). Priority order (combos → Game Changers → fills) means the cap
 * trims the lowest-value tail first.
 */
const MAX_UPSHIFT_MOVES = 12;

/**
 * Build add suggestions that move the deck toward the target bracket.
 * Priority: (1) oneAway combo completion (deterministic power jump),
 * (2) missing Game Changers at the target level, (3) fast mana / tutors /
 * high-inclusion gap cards from the target pool.
 *
 * When the deck is full ({@link BracketFitInput.deckFull}), each emitted add is
 * post-paired with a suggested cut and rewritten as a SWAP — so a tuned 100-card
 * deck powers up 1-for-1 instead of tripping the editor's replace-when-full
 * prompt on every add. Combo-completion adds are paired too (the deck is full
 * either way). Adds run out of cut candidates → they degrade back to pure adds.
 */
function computeUpshiftPlanWithTarget(
  input: BracketFitInput,
  target: 1 | 2 | 3 | 4 | 5,
  ceiling: boolean
): BracketFitPlan {
  const deckNames = deckNameSet(input.allCardNames);
  const { breakdown } = input.estimation;

  /** A staged add, not yet verified. */
  interface UpshiftCandidate {
    move: BracketFitMove;
    /** The name actually going into the deck (pre full-deck pairing rewrite). */
    addName: string;
    cmc?: number;
    /** Set when accepting this candidate completes a one-away combo — folded
     *  into the verify re-estimate as a newly-complete DetectedCombo. */
    completesCombo?: DetectedCombo;
  }

  const candidates: UpshiftCandidate[] = [];
  const staged = new Set<string>();

  const stage = (
    card: {
      name: string;
      inclusion?: number;
      synergy?: number;
      cmc?: number;
      typeLine?: string;
      imageUrl?: string;
      isGameChanger?: boolean;
    },
    reason: string,
    signal: BracketFitSignal,
    completesCombo?: DetectedCombo
  ) => {
    if (staged.has(card.name) || deckNames.has(card.name)) return;
    staged.add(card.name);
    const role = getCardRole(card.name) || undefined;
    candidates.push({
      addName: card.name,
      cmc: card.cmc,
      completesCombo,
      move: {
        type: 'add',
        name: card.name,
        reason,
        signal,
        role,
        roleLabel: roleLabelFor(role),
        inclusion: card.inclusion,
        synergy: card.synergy,
        cmc: card.cmc,
        typeLine: card.typeLine,
        imageUrl: card.imageUrl,
        isGameChanger: card.isGameChanger,
      },
    });
  };

  // 1. oneAway combo completion — always highest priority, but BOUNDED: a popular
  //    commander can be one-away on dozens of combos, and "complete every one" is
  //    noise (and impossible — you can't swap in more cards than the deck holds).
  //    Take the most popular few; the overall cap below trims further.
  const topOneAway = [...input.oneAwayCombos]
    .sort((a, b) => (b.combo.popularity ?? 0) - (a.combo.popularity ?? 0))
    .slice(0, ONEAWAY_COMBO_LIMIT);
  for (const match of topOneAway) {
    const missing = oneAwayMissingNames(match).filter((n) => !deckNames.has(n));
    if (missing.length !== 1) continue; // only truly "one away" adds are deterministic
    const asComplete = comboMatchAsComplete(match);
    // A combo that sets no floor (Spellbook's 1 or 2, or its old E/C tags): completing it
    // doesn't actually move the bracket, so it isn't sold as a deterministic
    // jump. Same for a template variant whose unnamed requirement we can't
    // verify (needsUnnamedCard, folded into countsTowardComboFloor).
    if (!countsTowardComboFloor(asComplete)) continue;
    // A counted two-card combo or a commander combo floors at 4 outright —
    // completing one toward a Bracket 3 target would overshoot it.
    if (asComplete.spellbookBracket != null) {
      if (numberedComboFloor(asComplete) > target) continue;
    } else if (target === 3 && floorsAtFourAlone(asComplete, input.commanderNames)) continue;
    const name = missing[0];
    // Enrich from the pool if available.
    const poolCard = input.targetPool?.cardlists.allNonLand.find((c) => c.name === name);
    stage(
      {
        name,
        inclusion: poolCard?.inclusion,
        synergy: poolCard?.synergy,
        cmc: poolCard?.cmc,
        typeLine: poolCard?.primary_type,
        imageUrl: poolCard?.image_uris?.[0]?.normal,
        isGameChanger: poolCard?.isGameChanger,
      },
      `Completes a combo. Moves the deck toward Bracket ${target}.`,
      'upshift-combo',
      asComplete
    );
  }

  // The B5 ceiling case stages only combo completions (above): the rest of B5 is
  // mass land denial and a seventh Game Changer, never suggested (ruling D5).
  if (!ceiling && input.targetPool) {
    const pool = input.targetPool.cardlists.allNonLand;

    // 2. Missing Game Changers up to the target's allowance (B3 3, B4 6) less what
    // the deck runs; fast mana ones only at 4, under three. Ranked by fit
    // (calculateCardPriority), not raw inclusion.
    const gcLimit = Math.max(
      0,
      Math.min(gameChangerAllowance(Math.min(target, 4)), 6) - breakdown.gameChangerCount
    );
    let fastManaRoom = Math.max(
      0,
      fastManaGameChangerAllowance(Math.min(target, 4)) -
        (breakdown.fastManaGameChangerNames?.length ?? 0)
    );
    const missingGCs = pool
      .filter(
        (c) => (c.isGameChanger || input.gameChangerNames.has(c.name)) && !deckNames.has(c.name)
      )
      .sort((a, b) => calculateCardPriority(b) - calculateCardPriority(a))
      // Best fit first; filtered before the slice so a skipped one is backfilled.
      .filter((c) => {
        if (!isPermanentFastManaGameChanger(c.name)) return true;
        if (fastManaRoom <= 0) return false;
        fastManaRoom--;
        return true;
      })
      .slice(0, gcLimit);
    for (const c of missingGCs) {
      stage(
        {
          name: c.name,
          inclusion: c.inclusion,
          synergy: c.synergy,
          cmc: c.cmc,
          typeLine: c.primary_type,
          imageUrl: c.image_uris?.[0]?.normal,
          isGameChanger: true,
        },
        `Game Changer the deck lacks. Moves it toward Bracket ${target}.`,
        'upshift-gc'
      );
    }

    // 3. Fill with high-inclusion gap cards (engines / tutors / interaction).
    // These rarely move the bracket on their own — the verify loop below only
    // keeps them while the target isn't reached yet.
    const fillLimit = target >= 4 ? 5 : 3;
    let filled = 0;
    for (const g of input.gapAnalysis) {
      if (filled >= fillLimit) break;
      if (staged.has(g.name) || deckNames.has(g.name)) continue;
      stage(
        {
          name: g.name,
          inclusion: g.inclusion,
          synergy: g.synergy,
          cmc: g.cmc,
          typeLine: g.typeLine,
          imageUrl: g.imageUrl,
        },
        `Popular pick for this commander. A small step toward Bracket ${target}.`,
        'upshift-fill'
      );
      filled++;
    }
  }

  // Hard ceiling — keep the highest-priority head (combos → GCs → fills) and drop
  // the rest, BEFORE verification, so a trimmed candidate list is what gets
  // checked against the real estimator. Prevents an absurd "swap in 100+ cards"
  // lane on combo-dense decks.
  if (candidates.length > MAX_UPSHIFT_MOVES) candidates.length = MAX_UPSHIFT_MOVES;

  // ── Verify loop ──
  // The B5 build ceiling needs no verify (no estimate reads above 5, so no add
  // can overshoot it), so every staged combo completion is accepted as-is,
  // matching the existing ceiling contract.
  //
  // Otherwise, accept candidates in priority order (combos → Game Changers →
  // fills), re-estimating with the real estimator after each — a completed
  // one-away combo is folded in as a newly-complete DetectedCombo, and the
  // running card list carries every accepted add. A candidate that would push
  // the estimate PAST the target is rejected (skipped, trying the next one
  // instead of giving up); once the target is reached, no further move is
  // needed, so accepting stops there.
  const cmcMap: Record<string, { cmc: number; isLand: boolean }> = { ...(input.cardCmcMap ?? {}) };
  let workingNames = [...input.allCardNames];
  let workingCombos = [...input.detectedCombos];
  let currentEstimate = input.estimation;
  const acceptedMoves: BracketFitMove[] = [];

  for (const candidate of candidates) {
    if (ceiling) {
      acceptedMoves.push(candidate.move);
      continue;
    }
    if (currentEstimate.bracket >= target) break;
    if (Number.isFinite(candidate.cmc)) {
      cmcMap[candidate.addName] = { cmc: candidate.cmc as number, isLand: false };
    }
    const nextNames = [...workingNames, candidate.addName];
    const nextCombos = candidate.completesCombo
      ? [...workingCombos, candidate.completesCombo]
      : workingCombos;
    const nextEstimate = estimateBracket(
      nextNames,
      nextCombos,
      recomputeAverageCmc(nextNames, cmcMap, input.averageCmc),
      undefined,
      input.roleCounts,
      input.gameChangerNames,
      input.commanderNames
    );
    if (nextEstimate.bracket > target) continue; // would overshoot — try the next candidate
    workingNames = nextNames;
    workingCombos = nextCombos;
    currentEstimate = nextEstimate;
    acceptedMoves.push(candidate.move);
  }

  const moves = acceptedMoves;

  // ── Full-deck pairing ──
  // A tuned 100-card deck has no open slots, so every raw ADD would otherwise
  // trip the editor's replace-when-full prompt. Pre-pair each add with the
  // lowest-impact in-deck cut and rewrite it as a 1-for-1 SWAP. The incoming
  // card's metadata (inclusion/cmc/type/image/role) stays on the move; only the
  // cut name and the GC flag move onto the swap shape. Runs out of cut
  // candidates → the remaining adds stay pure.
  let pairedCount = 0;
  if (input.deckFull) {
    const cutPool = pickUpshiftCutCandidates(input);
    let ci = 0;
    for (const m of moves) {
      if (m.type !== 'add') continue;
      if (ci >= cutPool.length) break;
      const cutName = cutPool[ci++];
      m.inName = m.name; // the add becomes the incoming card
      m.name = cutName; // the cut card becomes the move's primary `name`
      m.type = 'swap';
      m.inIsGameChanger = m.isGameChanger; // preserve the add's GC for its badge
      m.isGameChanger = input.gameChangerNames.has(cutName); // the cut card's GC (≈ false)
      pairedCount++;
    }
  }

  const offlineDegraded = input.targetPool === null;
  const achievable = ceiling ? true : currentEstimate.bracket >= target;

  let note: string | undefined;
  if (ceiling) {
    note =
      'At the build ceiling. Bracket 5 is about the table, not more cards. Showing combo completions only.';
  } else if (offlineDegraded && moves.length === 0) {
    note = 'No power-up suggestions offline. Reconnect to load them.';
  } else if (!achievable) {
    note = `Couldn't reach Bracket ${target}. Still Bracket ${currentEstimate.bracket} after every available add.`;
  }

  const verb = pairedCount > 0 ? 'Swap in' : 'Add';
  const summary =
    moves.length === 0
      ? `No adds available${offlineDegraded ? ' offline' : ''}.`
      : achievable
        ? `${verb} ${moves.length} card${moves.length === 1 ? '' : 's'} to reach Bracket ${target}.`
        : `Best effort: ${verb.toLowerCase()} ${moves.length} card${moves.length === 1 ? '' : 's'}. Still Bracket ${currentEstimate.bracket}.`;

  return {
    direction: 'too-weak',
    targetBracket: target,
    detectedBracket: input.estimation.bracket,
    moves,
    summary,
    achievable,
    note,
    offlineDegraded,
  };
}

// Re-export with a stable public name for direct unit testing.
export function computeUpshiftPlan(
  input: BracketFitInput,
  target: 1 | 2 | 3 | 4 | 5,
  ceiling = false
): BracketFitPlan {
  return computeUpshiftPlanWithTarget(input, target, ceiling);
}

// ── Top-level entry ───────────────────────────────────────────────────────────

/**
 * Top-level Bracket Fit planner. Dispatches to downshift / upshift / aligned
 * based on the detected vs target bracket, handling the B4 == B5 build-ceiling
 * special case.
 *
 * Returns `null` when there's no target set (bracketOverride null/undefined) or
 * when there's no estimation yet — i.e. nothing to coach. Non-commander decks
 * never set a bracketOverride, so the null guard covers them too.
 */
export function buildBracketFitPlan(
  bracketOverride: 1 | 2 | 3 | 4 | 5 | null | undefined,
  estimation: BracketEstimation | undefined,
  input: Omit<BracketFitInput, 'estimation'>
): BracketFitPlan | null {
  if (bracketOverride == null) return null;
  if (!estimation) return null;

  const target = bracketOverride;
  const detected = estimation.bracket;
  const fullInput: BracketFitInput = { ...input, estimation };

  // Exhibition (Bracket 1) is a theme-first build intent, not a power tier the
  // estimator can confirm: every deck floors at Bracket 2 (see the estimator's
  // BASELINE_BRACKET). A bracket-1 target can never be "reached" by cuts, so instead
  // of an unsatisfiable downshift we give actionable cuts toward Bracket 2 and
  // explain that Exhibition is about building around a theme over winning.
  if (target === 1) {
    const EXHIBITION_TUNES_TO = 2;
    const base =
      detected <= EXHIBITION_TUNES_TO
        ? alignedPlan(EXHIBITION_TUNES_TO, detected)
        : computeDownshiftPlanWithTarget(fullInput, EXHIBITION_TUNES_TO);
    return {
      ...base,
      targetBracket: 1,
      summary: 'Exhibition is a themed build, not a power level.',
      note:
        detected <= EXHIBITION_TUNES_TO
          ? 'Your deck is already at Bracket 2, the lowest the estimate reads.'
          : 'These cuts bring the deck to Bracket 2, the lowest the estimate reads.',
    };
  }

  // Bracket 5 is reached by contents the Coach never suggests (mass land
  // denial, a seventh Game Changer, a fourth fast mana Game Changer; ruling D5).
  // If target is 5 and the deck already estimates at 4, it's "too weak" only in
  // the combo-completion sense (the build ceiling); if it's at 5, it's aligned.
  if (target === 5) {
    if (detected >= 5) {
      return alignedPlan(target, detected);
    }
    if (detected >= 4) {
      // Build ceiling — only combo completions matter.
      return computeUpshiftPlanWithTarget(fullInput, target, /* ceiling */ true);
    }
    // detected < 4 → genuinely under-powered, build toward 4.
    return computeUpshiftPlanWithTarget(fullInput, target, false);
  }

  if (detected === target) {
    return alignedPlan(target, detected);
  }

  if (detected > target) {
    return computeDownshiftPlanWithTarget(fullInput, target);
  }

  // detected < target → too weak.
  return computeUpshiftPlanWithTarget(fullInput, target, false);
}

function alignedPlan(target: 1 | 2 | 3 | 4 | 5, detected: number): BracketFitPlan {
  return {
    direction: 'aligned',
    targetBracket: target,
    detectedBracket: detected,
    moves: [],
    summary: `Aligned. The deck plays at Bracket ${target}.`,
    achievable: true,
    note: `Deck plays at Bracket ${target}.`,
  };
}
