import { bracketLabel } from '@/deck-builder/services/deckBuilder/bracketEstimator';

/**
 * The one formatter for "Bracket N + tier label" text. Composed independently
 * in three places (the Power heading, the Bracket panel heading, Bracket
 * Breakdown's prose) had drifted to three different punctuation conventions —
 * a mid-dot, an em-dash, and parentheses — for the identical fact (B6-10).
 * Every plain-text call site routes through this.
 */
export function formatBracketLabel(bracket: number): string {
  return `Bracket ${bracket} · ${bracketLabel(bracket)}`;
}

/**
 * Whether an estimate made without the combo match is still a floor to say:
 * combos only raise a bracket, and nothing is above 5, so a 5 is never "at
 * least" or "5+".
 */
export function readsAsFloor(estimate: number, combosUnchecked: boolean | undefined): boolean {
  return !!combosUnchecked && estimate < 5;
}

/** The one wording of the Bracket 1 caveat, shared by the customizer's hint
 *  and the build report's aimed-vs-estimated line. */
export const EXHIBITION_BRACKET_NOTE =
  'Exhibition is a themed build, not a power level. Decks aimed there estimate at Bracket 2 or higher.';

// ── Stated bracket + Estimate, together (2026-09-24 ruling) ────────────────
//
// Wherever a STATED bracket is shown to someone other than the owner — a
// Discover tile, a deck library, a lobby seat, someone else's deck header —
// the Estimate rides beside it whenever it differs, so a stated number can
// never hide what the deck actually estimates at. Shown only when both a
// stated bracket AND a differing estimate exist ("only when they differ" per
// the Power heading's own rule). `bracketBadge` decides that itself; the text and aria
// forms format the pair once the caller knows the two differ.

/**
 * Compact badge form, for a deck tile: "B2 · Battlecruiser", or "B2 · est. B4" when the
 * Estimate differs (the tier word gives way to the second number at phone
 * width). The number leads because a list sorted by bracket has to show the
 * thing it is sorted by; a bare tier word read as one more tag beside the format
 * chip (2026-10-16). "B" is the short form `BracketVerdictStrip` already uses.
 */
export function bracketBadge(
  bracket: number,
  estimatedBracket?: number | null,
  floor = false
): string {
  if (estimatedBracket != null && estimatedBracket !== bracket) {
    return `B${bracket} · est. B${estimatedBracket}${readsAsFloor(estimatedBracket, floor) ? '+' : ''}`;
  }
  return `B${bracket} · ${bracketLabel(bracket)}`;
}

/**
 * Running-text form, for a surface that already spells out "Bracket N" —
 * numbers, not tier words. "Bracket 2 · est. 4".
 */
export function bracketTextWithEstimate(
  bracket: number,
  estimatedBracket: number,
  floor = false
): string {
  return `Bracket ${bracket} · est. ${estimatedBracket}${readsAsFloor(estimatedBracket, floor) ? '+' : ''}`;
}

/**
 * `floor` on all three: the Estimate ran before the combo match answered, so it
 * reads "est. 4+" (aria: "at least 4"), the same floor the deck page states.
 */

/**
 * The full sentence for an accessible name — a screen reader gets both facts
 * spelled out in plain words, not the abbreviated "est." form.
 */
export function bracketAriaWithEstimate(
  bracket: number,
  estimatedBracket: number,
  floor = false
): string {
  return `Bracket ${bracket} stated, estimate ${readsAsFloor(estimatedBracket, floor) ? 'at least ' : ''}${estimatedBracket}`;
}

/**
 * The deck hero's bracket readout, the one place the owner's Deck tab states
 * the bracket. A stated bracket the Estimate disagrees with carries the
 * Estimate ("Bracket 2 · est. 4"); an estimate made before the combo match
 * answered is a floor ("Bracket 2+"). `aria` is set only when the short form
 * abbreviates something a screen reader should hear in full.
 */
export function heroBracketReadout(input: {
  /** The effective bracket (stated ?? estimate). */
  bracket: number;
  /** The owner's stated bracket, when there is one. */
  stated?: number | null;
  /** The computed Estimate, when there is one. */
  estimate?: number;
  /** The Estimate ran without the combo match, so it is only a floor. */
  missesCombos?: boolean;
  /** The Estimate is being read again: the Power tab shows none, so neither
   *  does the header. A stated bracket stays, without it. */
  restating?: boolean;
}): { text: string; aria?: string } | undefined {
  const { bracket, stated, missesCombos, restating } = input;
  if (restating && stated == null) return undefined;
  const estimate = restating ? undefined : input.estimate;
  if (stated != null && estimate !== undefined && estimate !== stated) {
    return {
      text: bracketTextWithEstimate(stated, estimate, missesCombos),
      aria: bracketAriaWithEstimate(stated, estimate, missesCombos),
    };
  }
  return {
    text: `Bracket ${bracket}${stated == null && readsAsFloor(bracket, missesCombos) ? '+' : ''}`,
  };
}
