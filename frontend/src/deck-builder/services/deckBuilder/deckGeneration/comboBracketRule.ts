// The one per-combo bracket rule for every path that adds a combo on purpose,
// and the note that says when it held the combo setting back:
// seeding (comboSeeding.ts), the "Many" boost (comboManyBoost.ts), the combo
// audit's completions (phaseComboAudit.ts) and the combo floor
// (phaseApplyComboFloor.ts). A leaf, so each of them can import it (E1142: the
// boost and the audit had no combo rule, so a Bracket 2 build assembled combos
// that bracket convergence then cut).
import type { DetectedCombo, EDHRECCombo, TargetBracket } from '@/deck-builder/types';
import { floorsAtFourAlone } from '../bracketEstimator';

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

/**
 * May a combo be added on purpose at the target bracket? Bracket 1-2 take none.
 * Bracket 3 takes none that floors at 4 by itself (Ruthless, or the commander
 * plus two cards), and no two-card combo without a Spellbook tag, since
 * Ruthless can't be ruled out. Bracket 4 and up, or no target, take any.
 */
export function comboFitsBracket(
  combo: EDHRECCombo | DetectedCombo,
  target: TargetBracket | undefined,
  commanderNames: readonly string[]
): boolean {
  if (!bracketAllowsCombos(target)) return false;
  if (target !== 3) return true;
  if (combo.cardCount <= 2 && !combo.bracketTag) return false;
  const cards = combo.cards.map((c) => (typeof c === 'string' ? c : c.name));
  return !floorsAtFourAlone(
    {
      comboId: combo.comboId,
      cards,
      results: combo.results,
      isComplete: true,
      missingCards: [],
      deckCount: combo.deckCount,
      bracket: combo.bracket,
      bracketTag: combo.bracketTag ?? null,
      cardCount: combo.cardCount,
      // A template combo ("plus any instant") is judged as if the deck met it.
      templatesSatisfied: true,
    },
    commanderNames
  );
}

/**
 * The combo line's bracket disclosure: what the combo setting would have added
 * that the target bracket kept out (E1142), then any swap the Combo Integrity
 * Audit's auditAdd() bracket-ceiling backstop (E101) blocked after its weak card
 * was already evicted (E104). Undefined when neither happened.
 */
export function buildComboAuditBracketBlockNote(
  blockCount: number,
  /** E1142: combos the combo setting would have added that the target bracket kept out. */
  heldForBracket = 0,
  targetBracket?: TargetBracket
): string | undefined {
  const parts: string[] = [];
  if (heldForBracket > 0 && typeof targetBracket === 'number') {
    parts.push(
      targetBracket <= 2
        ? `Your combo setting added no combos, since Bracket ${targetBracket} decks don't run them.`
        : `Your combo setting left out ${heldForBracket} combo${heldForBracket === 1 ? '' : 's'} that would lift the deck past Bracket ${targetBracket}.`
    );
  }
  if (blockCount > 0) {
    parts.push(
      `${blockCount} combo swap${blockCount === 1 ? '' : 's'} skipped to stay in your target bracket`
    );
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}
