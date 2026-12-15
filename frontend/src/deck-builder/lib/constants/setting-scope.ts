import type { Customization } from '@/deck-builder/types';

/**
 * Who owns each generator setting, which decides what a fresh build starts
 * from. Typed against every key of Customization, optional ones included, so
 * a new field fails to compile until it is classified here.
 *
 * - `setting`: the player's choice for one build. A fresh visit to the
 *   generator and the Reset button put it back to its default, so a
 *   Regenerate's replayed settings never carry into the next new deck.
 * - `preference`: app-wide and saved across visits (display currency, the
 *   saved excluded cards and ban lists, applied user lists, Arena only). Kept
 *   by both.
 * - `format`: the page's format owns it (FORMAT_OWNED_SETTINGS). A fresh visit
 *   defaults it and the page stamps its own format; Reset restores the
 *   format's own sizes.
 * - `oneShot`: lists for the next build only (a Regenerate's carried cuts,
 *   Another take, combo picks). A fresh visit or a new commander clears them;
 *   Reset leaves them to their own switches on the page.
 *
 * `withDefaults` (deck-builder/store) and `regenerateSettings`
 * (lib/deck/regenerate-edits) are built from this. A leaf (types only), so the
 * decks index reads it through Regenerate without loading the store.
 */
export type SettingScope = 'setting' | 'preference' | 'format' | 'oneShot';

export const SETTING_SCOPE: Record<keyof Customization, SettingScope> = {
  mtgFormat: 'format',
  deckFormat: 'format',
  landCount: 'format',
  nonBasicLandCount: 'format',
  landsExplicit: 'format',
  currency: 'preference',
  bannedCards: 'preference',
  banLists: 'preference',
  appliedExcludeLists: 'preference',
  appliedIncludeLists: 'preference',
  arenaOnly: 'preference',
  tempBannedCards: 'oneShot',
  tempMustIncludeCards: 'oneShot',
  tempDemotedCards: 'oneShot',
  tempEarlierTakes: 'oneShot',
  tempTakeLands: 'oneShot',
  mustIncludeCards: 'setting',
  lockedCards: 'setting',
  buildAroundCards: 'setting',
  maxCardPrice: 'setting',
  deckBudget: 'setting',
  budgetOption: 'setting',
  gameChangerLimit: 'setting',
  targetBracket: 'setting',
  maxRarity: 'setting',
  tinyLeaders: 'setting',
  collectionMode: 'setting',
  collectionStrategy: 'setting',
  collectionOwnedPercent: 'setting',
  scryfallQuery: 'setting',
  comboCount: 'setting',
  balancedRoles: 'setting',
  priceSanity: 'setting',
  archetypeBlend: 'setting',
  wholeDeckSearch: 'setting',
  discoveryPicks: 'setting',
  manaPhilosophy: 'setting',
  ignoreOwnedBudget: 'setting',
  ignoreOwnedRarity: 'setting',
  tempoAutoDetect: 'setting',
  tempoPacing: 'setting',
  saltTolerance: 'setting',
  generationMode: 'setting',
  artThemeTag: 'setting',
  historicalYear: 'setting',
  permanentsOnly: 'setting',
  brewLevel: 'setting',
};
