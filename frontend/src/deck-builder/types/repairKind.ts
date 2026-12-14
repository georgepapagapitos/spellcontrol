/**
 * E1145: the pass behind a coherence repair, so the build report can say what
 * kind of swap each one is.
 *
 * - `comboAdd`: a combo pass (the audit's completion, the combo floor) seated
 *   `added` for its combos.
 * - `comboDropped`: a combo add whose combos a later pass broke left the deck;
 *   `cut` is the card it had replaced, `added` the card holding the slot now.
 * - `comboKept`: the same, with the replaced card put back, so the deck holds
 *   no swap at all; `cut` is the combo add, `added` the card back in its slot.
 * - `comboResidual`: a combo add with no whole combo that stays, since no card
 *   that fits could take its slot. Disclosed, so the invariant reads it as SOFT.
 * - `bracket`: bracket convergence swapped `cut` out to meet the bracket target.
 */
export type RepairKind = 'comboAdd' | 'comboDropped' | 'comboKept' | 'comboResidual' | 'bracket';

/** The combo-add outcomes after the revert pass. */
export const COMBO_REVERT_KINDS: ReadonlySet<RepairKind> = new Set<RepairKind>([
  'comboDropped',
  'comboKept',
  'comboResidual',
]);
