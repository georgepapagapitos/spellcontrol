// The one per-combo bracket rule for every path that adds a combo on purpose,
// and the note that says when it held the combo setting back:
// seeding (comboSeeding.ts), the "Many" boost (comboManyBoost.ts), the combo
// audit's completions (phaseComboAudit.ts) and the combo floor
// (phaseApplyComboFloor.ts). A leaf, so each of them can import it (E1142: the
// boost and the audit had no combo rule, so a Bracket 2 build assembled combos
// that bracket convergence then cut). The estimator is the oracle: a combo joins
// only while its combo floor stays at or under the target.
import type { DetectedCombo, EDHRECCombo, TargetBracket } from '@/deck-builder/types';
import {
  countsTowardComboFloor,
  estimateBracket,
  floorsAtFourAlone,
  numberedComboFloor,
} from '../bracketEstimator';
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
 * Returns true when the target bracket allows two-card combos.
 *
 * The Commander Brackets update of 2026-12-14 allows none below Bracket 4:
 * Bracket 3 takes only three-card lines that come together late. Undefined /
 * 'all' means no restriction was set by the user.
 */
export function bracketAllowsCombos(target: TargetBracket | undefined): boolean {
  if (target === undefined || target === 'all') return true;
  return (target as number) >= 4;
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
    spellbookBracket: combo.spellbookBracket ?? null,
    cardCount: combo.cardCount,
    // A template combo ("plus any instant") is judged as if the deck met it.
    templatesSatisfied: true,
  };
}

/**
 * The per-combo pre-filter. A combo with Spellbook's number fits any target at
 * or above its floor (`numberedComboFloor`). Without the number, Bracket 1-3 refuse a
 * combo that floors the deck at 4 by itself: any counted two-card combo, or the
 * commander plus two cards (`floorsAtFourAlone`). An Exhibition/Core loop or a lone three-card combo
 * stays under the floor, and the cumulative check (comboKeepsBracket) stops a
 * second line at Bracket 1-2 (two lines floor at 3) and an early-assembling
 * one at Bracket 3 (the estimator's early floor, 4). Bracket 4 and up, or no
 * target, take any.
 */
export function comboFitsBracket(
  combo: EDHRECCombo | DetectedCombo,
  target: TargetBracket | undefined,
  commanderNames: readonly string[]
): boolean {
  if (target === undefined || target === 'all') return true;
  const complete = asComplete(combo);
  if (!countsTowardComboFloor(complete)) return true;
  if (complete.spellbookBracket != null) return numberedComboFloor(complete) <= target;
  return target >= 4 || !floorsAtFourAlone(complete, commanderNames);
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
