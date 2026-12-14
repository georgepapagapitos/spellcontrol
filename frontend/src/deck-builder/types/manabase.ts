// The generated deck's manabase self-explanation, split out of index.ts (the
// file-size ratchet) and re-exported from it.

/** One color's line in the manabase self-explanation (see manabaseMath). */
export interface ManabaseColorLine {
  /** WUBRG letter. */
  color: string;
  /** Raw colored pips this color must pay in nonland costs. */
  pips: number;
  /** Sources in the final deck (lands + rocks/dorks) producing this color. */
  sources: number;
  /** Sources needed to clear the shortfall bar (ratio × pips, feasibility-capped
   *  across colors so per-color targets can't outrun the deck's actual mana
   *  sources). `short` is exactly `sources < target` — one baseline. */
  target: number;
  /** `sources < target` (same pacing-aware coverage bar as the editor panel's
   *  `isColorShort`) — the boolean and the note always agree by construction. */
  short: boolean;
}

/**
 * The generated deck's manabase self-explanation: per demanded color, the
 * sources actually built vs the castability-weighted target, computed over the
 * FINAL deck. Assembled by services/deckBuilder/manabaseMath.ts.
 */
export interface ManabaseSummary {
  /** Demanded colors only, WUBRG order. */
  lines: ManabaseColorLine[];
  totalLands: number;
  /** Nonland permanents counted as mana sources (rocks, dorks). */
  nonlandSources: number;
  /** Headline, e.g. "2 white sources short for costs at mana value ≤ 2". */
  note?: string;
}
