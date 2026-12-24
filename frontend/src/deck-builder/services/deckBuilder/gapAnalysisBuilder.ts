import type { EDHRECCard, EDHRECCommanderData, GapAnalysisCard } from '@/deck-builder/types';
import { drawsOnlyLands, getCardRole } from '@/deck-builder/services/tagger/client';
import { isBasicLandName } from '@/lib/collection/allocations';
import { frontFaceName } from '@/lib/cards/card-text';

/** Default number of EDHREC-recommended cards to surface as "cards to consider". */
export const DEFAULT_GAP_LIMIT = 30;

/** A gap is worth a penalty when most decks of this commander play the card. */
export const HIGH_VALUE_GAP_INCLUSION = 50;

/** Real gaps in a "cards to consider" list. The list's length is its cap (30
 *  for almost every deck), so it never measured what a deck was missing. */
export function countHighValueGaps(gaps: ReadonlyArray<{ inclusion: number }>): number {
  return gaps.filter((g) => g.inclusion >= HIGH_VALUE_GAP_INCLUSION).length;
}

/** Display labels for functional roles (mirrors the generator's gap-analysis phase). */
const ROLE_LABELS: Record<string, string> = {
  ramp: 'Ramp',
  removal: 'Removal',
  boardwipe: 'Board wipes',
  cardDraw: 'Card advantage',
};

export interface BuildGapAnalysisOptions {
  /** Max number of suggestions to return (default 30). */
  limit?: number;
  /** Collection names — when provided, each suggestion is marked `isOwned`. */
  collectionNames?: Set<string>;
  /** EDHREC lift index (see liftSynergy.ts buildLiftIndex), lowercase name ->
   *  score/seeds. Pure lookup — this function never fetches. Undefined (the
   *  common case: no seeds fetched for this analysis) leaves ranking/output
   *  identical to before lift existed. */
  liftIndex?: Map<string, { clusterScore: number; liftedBy: string[] }>;
  /** The deck's settings (budget, owned-only, bracket ceilings) as a keep-or-drop
   *  test on a suggestion. Applied BEFORE the top-N cut: cutting first handed a
   *  budget or owned-only deck the 30 most-included cards, none of which fit, and
   *  the later settings filter left it "no gaps" while fitting cards ranked 31+. */
  fit?: (gap: GapAnalysisCard) => boolean;
}

// 2026-07-23 (E126): EDHRECCard.prices is always undefined now (cardlist
// cardviews dropped it — see services/edhrec/client.ts). Stub kept over the
// old field for the same reason as edhrecUtils.ts's twin.
function edhrecPrice(_card: EDHRECCard): string | null {
  return null;
}

function toNameSet(names: Set<string> | string[]): Set<string> {
  if (names instanceof Set) return names;
  return new Set(names);
}

/**
 * Build the "cards to consider" gap analysis for a commander deck: the top-N
 * EDHREC-recommended non-land cards that are NOT already in the deck, ranked by
 * inclusion %, each enriched with its functional role (from the tagger) and
 * `isOwned` when a collection is supplied.
 *
 * Pure and synchronous — all display data (price, image, cmc, type) comes from
 * the EDHREC card itself, so there's no Scryfall round-trip. Basic lands and
 * cards already in the deck are skipped; DFC front-face names are matched too.
 */
export function buildGapAnalysis(
  edhrecData: EDHRECCommanderData,
  deckCardNames: Set<string> | string[],
  opts: BuildGapAnalysisOptions = {}
): GapAnalysisCard[] {
  const { limit = DEFAULT_GAP_LIMIT, collectionNames, liftIndex, fit } = opts;
  if (limit <= 0) return [];

  // Expand the deck's names with DFC front-face variants so EDHREC's
  // front-face-only names dedupe correctly against double-faced cards.
  const inDeck = new Set<string>();
  for (const name of toNameSet(deckCardNames)) {
    inDeck.add(name);
    if (name.includes(' // ')) inDeck.add(frontFaceName(name));
  }

  const ranked = edhrecData.cardlists.allNonLand
    .filter((c) => !inDeck.has(c.name) && !isBasicLandName(c.name))
    .sort((a, b) => {
      const inclusionDiff = (b.inclusion ?? 0) - (a.inclusion ?? 0);
      if (inclusionDiff !== 0 || !liftIndex) return inclusionDiff;
      const la = liftIndex.get(a.name.toLowerCase())?.clusterScore ?? 0;
      const lb = liftIndex.get(b.name.toLowerCase())?.clusterScore ?? 0;
      return lb - la;
    });

  const out: GapAnalysisCard[] = [];
  for (const c of ranked) {
    if (out.length >= limit) break;
    // A land fills a land slot, not a spell role, and a land search isn't
    // card advantage (Elven Passage read as a "Card advantage staple").
    const tagged = /\bland\b/i.test(c.primary_type ?? '') ? null : getCardRole(c.name);
    const role = (tagged === 'cardDraw' && drawsOnlyLands(c.name) ? null : tagged) || undefined;
    const gap = {
      name: c.name,
      price: edhrecPrice(c),
      inclusion: c.inclusion,
      synergy: c.synergy ?? 0,
      typeLine: c.primary_type ?? '',
      cmc: c.cmc,
      imageUrl: c.image_uris?.[0]?.normal,
      isOwned: collectionNames ? collectionNames.has(c.name) : undefined,
      role,
      roleLabel: role ? ROLE_LABELS[role] : undefined,
      liftedBy: liftIndex?.get(c.name.toLowerCase())?.liftedBy,
    } satisfies GapAnalysisCard;
    if (!fit || fit(gap)) out.push(gap);
  }
  return out;
}
