// Combo types: EDHREC combos, the ones a deck holds or nearly holds, and the
// combo-upside price note. Split out of types/index.ts (file-size ratchet).

export interface EDHRECCombo {
  comboId: string;
  cards: { name: string; id: string }[];
  results: string[];
  deckCount: number;
  rank: number;
  bracket: number | null;
  bracketTag?: string | null;
  /** Spellbook 8.1's number; absent on data ingested before it. */
  spellbookBracket?: number | null;
  prereqCount: number;
  cardCount: number;
  /** EDHREC combo-page path (e.g. "/combos/golgari/250-779"), or null. */
  href: string | null;
}

export interface DetectedCombo {
  comboId: string;
  cards: string[];
  results: string[];
  isComplete: boolean;
  missingCards: string[];
  deckCount: number;
  bracket: number | null;
  bracketTag?: string | null;
  spellbookBracket?: number | null;
  cardCount: number;
  /** Does the deck satisfy every unnamed-card ("template") requirement this
   *  combo carries (`resolveComboTemplates`, `@spellcontrol/deck-metrics`)?
   *  Unset when there's nothing to resolve, or the resolution wasn't run. */
  templatesSatisfied?: boolean;
}

/**
 * Combo-upside price disclosure (combo-boost price-sanity exemption made
 * visible): an expensive card the price-sanity tie-break let win over a
 * cheaper same-role staple because it carries a live combo-assembly boost —
 * disclosed only while the combo it belongs to hasn't actually completed,
 * and only when a genuinely cheaper same-role alternative was passed over
 * (see deckGenerator.ts's buildComboUpsideNotes).
 */
export interface ComboUpsideNote {
  name: string;
  /** Pre-formatted display price (e.g. "$472"), currency-aware. */
  price: string;
  /** The combo's produces text (DetectedCombo.results), joined for display. */
  produces: string;
  /** Still-missing piece(s) of the nearest-to-complete combo this card belongs to. */
  missingCards: string[];
  ownedPieces: number;
  totalPieces: number;
  /** Cheapest same-role, higher-or-equal-inclusion alternative that was passed over. */
  comparedName: string;
  /** Pre-formatted display price for comparedName. */
  comparedPrice: string;
}
