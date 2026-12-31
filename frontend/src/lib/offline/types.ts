/**
 * Shapes returned by /api/offline/* — kept duplicated from the backend's
 * `offline/types.ts` so the frontend doesn't import backend code (mirrors the
 * pattern in `types/combos.ts`).
 */

export interface SlimCardFace {
  name: string;
  manaCost?: string;
  typeLine?: string;
  oracleText?: string;
  colors?: string[];
  imageSmall?: string;
  imageNormal?: string;
  imageLarge?: string;
}

/**
 * A token/emblem a card creates, from Scryfall's `all_parts`. Mirrors the
 * backend `SlimTokenRef`. Only the name + type line — enough for a checklist.
 */
export interface SlimTokenRef {
  name: string;
  typeLine?: string;
}

export interface SlimCard {
  oracleId: string;
  scryfallId: string;
  name: string;
  manaCost?: string;
  cmc: number;
  typeLine: string;
  oracleText?: string;
  colors: string[];
  colorIdentity: string[];
  keywords: string[];
  producedMana?: string[];
  layout?: string;
  rarity?: string;
  legalities: Record<string, string>;
  edhrecRank?: number;
  set: string;
  setName?: string;
  collectorNumber?: string;
  releasedAt?: string;
  imageSmall?: string;
  imageNormal?: string;
  imageLarge?: string;
  faces?: SlimCardFace[];
  usdPrice?: string;
  /** Cardmarket EUR price (for the EUR display-currency setting). */
  eurPrice?: string;
  isGameChanger?: boolean;
  /** Tokens/emblems this card creates (from Scryfall `all_parts`). Omitted when none. */
  tokens?: SlimTokenRef[];
}

export interface OfflineManifest {
  oracleVersion: string;
  oracleCardCount: number;
  oracleByteSize: number;
  oracleUpdatedAt: number;
  combosVersion: string;
  combosCount: number;
  combosByteSize: number;
  combosUpdatedAt: number;
}

export interface OfflineComboCard {
  oracleId: string;
  cardName: string;
  quantity: number;
  position: number;
}

export interface OfflineCombo {
  id: string;
  identity: string;
  produces: string[];
  prerequisites: { easy?: string; notable?: string } | null;
  description: string | null;
  manaNeeded: string | null;
  popularity: number;
  legalities: Record<string, string>;
  cardCount: number;
  bracket: number | null;
  /** Spellbook's bracket tag. Optional: a cache written before 2026-09-23 lacks it
   *  (the export's content hash changed, so clients re-download on next visit). */
  bracketTag?: string | null;
  spellbookBracket?: number | null;
  /** Unnamed-card requirements (Spellbook templates). Same optionality. */
  templates?: string[] | null;
  /** Each template's Scryfall query, aligned with `templates`. Same optionality. */
  templateQueries?: (string | null)[] | null;
  cards: OfflineComboCard[];
}
