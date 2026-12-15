// The one per-combo bracket rule for every path that adds a combo on purpose,
// and the note that says when it held the combo setting back:
// seeding (comboSeeding.ts), the "Many" boost (comboManyBoost.ts), the combo
// audit's completions (phaseComboAudit.ts) and the combo floor
// (phaseApplyComboFloor.ts). A leaf, so each of them can import it (E1142: the
// boost and the audit had no combo rule, so a Bracket 2 build assembled combos
// that bracket convergence then cut). The estimator is the oracle: a combo joins
// only while its combo floor stays at or under the target.
import type { DetectedCombo, EDHRECCombo, TargetBracket } from '@/deck-builder/types';
import { countsTowardComboFloor, estimateBracket, floorsAtFourAlone } from '../bracketEstimator';
import { seeksCombos } from '../deckObjective/terms/combos';
import type { GenerationState } from './state';
export { seeksCombos };

/** seeksCombos for a build in progress: whether its passes keep a complete combo's pieces. */
export function shieldsCombos(state: {
  cfg?: Pick<GenerationState['cfg'], 'targetBracket' | 'comboCountSetting'>;
}): boolean {
  return !state.cfg || seeksCombos(state.cfg.targetBracket, state.cfg.comboCountSetting);
}

/**
 * Returns true when the target bracket allows 2-card combos.
 *
 * Brackets 1 & 2 are intentionally combo-free in the RC framework.
 * Bracket 3+ explicitly permits infinite combos; undefined / 'all' means
 * no restriction was set by the user.
 */
export function bracketAllowsCombos(target: TargetBracket | undefined): boolean {
  if (target === undefined || target === 'all') return true;
  return (target as number) >= 3;
}

function asComplete(combo: EDHRECCombo | DetectedCombo): DetectedCombo {
  return {
    comboId: combo.comboId,
    cards: combo.cards.map((c) => (typeof c === 'string' ? c : c.name)),
    results: combo.results,
    isComplete: true,
    missingCards: [],
    deckCount: combo.deckCount,
    bracket: combo.bracket,
    bracketTag: combo.bracketTag ?? null,
    cardCount: combo.cardCount,
    // A template combo ("plus any instant") is judged as if the deck met it.
    templatesSatisfied: true,
  };
}

/**
 * The per-combo pre-filter. Bracket 1-2 refuse a combo that counts toward the
 * estimator's combo floor and is two cards or uses the commander: either one
 * floors the deck at 3 by itself. An Exhibition/Core loop or a lone three-card
 * combo stays under the floor, and the cumulative check (comboKeepsBracket)
 * stops a second line. Bracket 3 refuses one that floors at 4 by itself
 * (Ruthless, or the commander plus two cards), and any two-card combo without a
 * Spellbook tag, since Ruthless can't be ruled out. Bracket 4 and up, or no
 * target, take any.
 */
export function comboFitsBracket(
  combo: EDHRECCombo | DetectedCombo,
  target: TargetBracket | undefined,
  commanderNames: readonly string[]
): boolean {
  if (target === undefined || target === 'all' || target >= 4) return true;
  const complete = asComplete(combo);
  if (target <= 2) {
    if (!countsTowardComboFloor(complete)) return true;
    const commanders = new Set(commanderNames);
    return complete.cardCount > 2 && !complete.cards.some((c) => commanders.has(c));
  }
  if (combo.cardCount <= 2 && !combo.bracketTag) return false;
  return !floorsAtFourAlone(complete, commanderNames);
}

/** The deck a cumulative check reads: its cards and what the estimator needs beside them. */
export interface ComboFloorDeck {
  deckNames: Iterable<string>;
  gameChangerNames: Set<string>;
  commanderNames: readonly string[];
}

/**
 * The highest floor these complete combos add to the deck, by the estimator
 * (0 when they add none): the floors of the deck with the combos and their
 * pieces that the deck alone doesn't have. Mostly the combo floor; a piece that
 * is a Game Changer or a land-denial card adds its floor too.
 */
export function comboFloorOf(
  deck: ComboFloorDeck,
  combos: readonly (EDHRECCombo | DetectedCombo)[]
): number {
  if (combos.length === 0) return 0;
  const complete = combos.map(asComplete);
  const own = [...new Set(deck.deckNames)];
  const floors = (names: string[], cs: DetectedCombo[]) =>
    estimateBracket(
      names,
      cs,
      NaN,
      undefined,
      undefined,
      deck.gameChangerNames,
      deck.commanderNames
    ).hardFloors;
  const base = new Set(floors(own, []).map((f) => f.reason));
  const withCombos = [...new Set([...own, ...complete.flatMap((c) => c.cards)])];
  const added = floors(withCombos, complete).filter((f) => !base.has(f.reason));
  return Math.max(0, ...added.map((f) => f.bracket));
}

/**
 * May these combos join the deck's complete combos on purpose? Each must pass
 * the per-combo rule, and the floors the deck's complete combos plus these add
 * (comboFloorOf) must stay at or under a numeric target.
 */
export function comboKeepsBracket(
  target: TargetBracket | undefined,
  deck: ComboFloorDeck,
  current: readonly (EDHRECCombo | DetectedCombo)[],
  adding: readonly (EDHRECCombo | DetectedCombo)[]
): boolean {
  if (target === undefined || target === 'all') return true;
  if (!adding.every((c) => comboFitsBracket(c, target, deck.commanderNames))) return false;
  return comboFloorOf(deck, [...current, ...adding]) <= target;
}

/**
 * The combo line's bracket disclosure: at a target of Bracket 1-2, the complete
 * combos the deck ships with, by name (E1142: a lone three-card line the picks
 * completed stays, and the report says so); what the combo setting would have
 * added that the target bracket kept out; then any swap the Combo Integrity
 * Audit's auditAdd() bracket-ceiling backstop (E101) blocked after its weak card
 * was already evicted (E104). Undefined when none of these happened.
 */
export function buildComboAuditBracketBlockNote(
  blockCount: number,
  /** E1142: combos the build would have added that the target bracket kept out. */
  heldForBracket = 0,
  targetBracket?: TargetBracket,
  /** The complete combos in the final deck. */
  kept: readonly { cards: readonly string[] }[] = []
): string | undefined {
  const parts: string[] = [];
  if (kept.length > 0 && typeof targetBracket === 'number' && targetBracket <= 2) {
    const n = kept.length;
    parts.push(
      `Holds ${n === 1 ? 'a combo' : `${n} combos`} that Bracket ${targetBracket} allows: ${kept.map((c) => c.cards.join(' + ')).join('; ')}.`
    );
  }
  if (heldForBracket > 0 && typeof targetBracket === 'number') {
    // Names no setting: a Bracket 3 deck the player never set combos for still
    // gets the combo floor's pick, and the count is what the bracket held back.
    parts.push(
      `Left out ${heldForBracket} combo${heldForBracket === 1 ? '' : 's'} that would lift the deck past Bracket ${targetBracket}.`
    );
  }
  if (blockCount > 0) {
    parts.push(
      `${blockCount} combo swap${blockCount === 1 ? '' : 's'} skipped to stay in your target bracket`
    );
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}
