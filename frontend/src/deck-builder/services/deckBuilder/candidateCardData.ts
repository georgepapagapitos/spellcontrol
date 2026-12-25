/**
 * Card data for the cards the manual-deck analysis suggests, resolved once
 * from Scryfall (batched, cache-backed) and kept on the persisted rows.
 *
 * EDHREC cardlist rows carry no price, mana value, type or rarity (E126
 * dropped their prices). Two consumers need them long after the analysis ran:
 *  - the Cost and Optimize engines (`enrichRecommendationPrices`), which price
 *    and type the recommendation pool;
 *  - Coach's settings check (lib/coach/deck-settings-fit.ts), which hides a
 *    move that breaks the deck's price cap, budget or rarity cap and so needs
 *    the incoming card's price and rarity at render time
 *    (`stampCandidateCardData`). Gap rows reached the feed with `price: null`
 *    and no rarity; a one-away combo's missing piece had nothing at all.
 *
 * Prices are stamped in the deck's currency (the one its cap and budget were set
 * in), and each row says which. In euros a card with no euro figure carries no
 * price: never its dollar one.
 *
 * Best-effort throughout: a card that doesn't resolve keeps what it had (in
 * euros, no price), and the settings check decides what an unknown price means.
 */
import { dropExcluded } from './coachExclusions';
import { notLegalForFormat } from './deckFilters';
import type { GapAnalysisCard, HiddenGemRow, ScryfallCard } from '@/deck-builder/types';
import type { SynergySuggestion } from '@/deck-builder/services/synergy/suggest';
import {
  getCardPrice,
  getCardsByNames,
  getFrontFaceTypeLine,
} from '@/deck-builder/services/scryfall/client';
import { getOwnPrice } from '@/lib/collection/printing-prices';
import type { Currency } from '@/lib/collection/currency';
import { frontFaceName } from '@/lib/cards/card-text';
import { logger } from '@/lib/util/logger';
import { alwaysProducedMana } from '@/lib/mana-sim/unconditional-mana';
import type { OptimizeCard, RecommendedCard } from './deckAnalyzer';

const RECOMMENDATION_SUPERTYPE = /^(Legendary|Basic|Snow|Tribal|Kindred|World|Ongoing)\s+/i;

/** First non-supertype word of a front-face type line ("Creature", "Land", …). */
function derivePrimaryType(typeLine: string): string {
  let t = typeLine.split('—')[0].trim();
  while (RECOMMENDATION_SUPERTYPE.test(t)) t = t.replace(RECOMMENDATION_SUPERTYPE, '');
  return t.split(/\s+/)[0] ?? '';
}

/** Name → card, by full name and by front face, lowercased. */
function byLowerName(cards: Map<string, ScryfallCard>): Map<string, ScryfallCard> {
  const out = new Map<string, ScryfallCard>();
  for (const c of cards.values()) {
    out.set(c.name.toLowerCase(), c);
    if (c.name.includes(' // ')) out.set(frontFaceName(c.name).toLowerCase(), c);
  }
  return out;
}

/**
 * EDHREC cardlist cards carry no price / cmc / primary_type — Scryfall fills
 * those only in the generator path, never in the manual-editor analysis. Left
 * unenriched, the Cost optimizer's candidate pool has no prices (→ zero swap
 * rows) and Optimize's curve-fill + cost confidence bands degrade (cmc
 * undefined → cmcDelta = Infinity). Backfill the gaps from Scryfall in place —
 * one batched, cache-backed `/cards/collection` call. Best-effort: on failure
 * the recommendations are left as-is (the prior behavior).
 */
export async function enrichRecommendationPrices(
  recs: RecommendedCard[],
  onUnanswered?: () => void,
  currency: Currency = 'USD'
): Promise<void> {
  // The page's own figures are dollars: in euros every row is priced afresh.
  if (currency === 'EUR') for (const r of recs) r.price = undefined;
  const need = recs.filter(
    (r) =>
      r.price == null ||
      r.cmc == null ||
      !r.primaryType ||
      r.primaryType === 'Unknown' ||
      // Lands need producedColors so the budget land-fixing floor can compare
      // candidates (the EDHREC pool doesn't carry it).
      (!r.producedColors && (r.primaryType ?? '').includes('Land'))
  );
  if (need.length === 0) return;
  try {
    const byName = byLowerName(
      await getCardsByNames(
        need.map((r) => r.name),
        undefined,
        undefined,
        { priceTail: false, onUnanswered }
      )
    );
    for (const r of recs) {
      const c = byName.get(r.name.toLowerCase());
      if (!c) continue;
      if (r.cmc == null && c.cmc != null) r.cmc = c.cmc;
      if (!r.primaryType || r.primaryType === 'Unknown') {
        const pt = derivePrimaryType(getFrontFaceTypeLine(c));
        if (pt) r.primaryType = pt;
      }
      if (r.price == null) {
        const price =
          currency === 'EUR' ? getOwnPrice(c, 'EUR') : (c.prices?.usd ?? c.prices?.usd_foil);
        if (price) r.price = price;
      }
      // Backfill land color-fixing for the budget land-swap floor. A land whose
      // produced_mana is known and colorless (Karn's Bastion) records [] rather
      // than nothing: "unknown" passes the floor, so it was offered as the
      // cheaper swap for a tri-land.
      if (!r.producedColors && getFrontFaceTypeLine(c).toLowerCase().includes('land')) {
        const made = alwaysProducedMana(c.oracle_text, c.produced_mana);
        const colors = [...new Set((made ?? []).filter((m) => 'WUBRG'.includes(m)))];
        if (colors.length > 0 || made) r.producedColors = colors;
      }
    }
  } catch (err) {
    onUnanswered?.();
    logger.warn('[CommanderDeckAnalysis] Recommendation price enrichment failed:', err);
  }
}

/** Price and rarity of a card Coach may suggest whose row carries neither. */
export interface SuggestionCardData {
  price: string | null;
  /** What `price` is in; absent means USD. */
  priceCurrency?: Currency;
  rarity?: string;
  /** Its play rate on this commander's EDHREC page; absent when it isn't there. */
  inclusion?: number;
}

interface StampableRow {
  price?: string | null;
  priceCurrency?: Currency;
  rarity?: string;
}

export interface CandidateSources {
  gaps?: GapAnalysisCard[];
  additions?: OptimizeCard[];
  synergy?: SynergySuggestion[];
  gems?: HiddenGemRow[];
  /** What the deck's cap and budget are in (default USD). */
  currency?: Currency;
  /** The deck's format: rows whose resolved card isn't legal in it are dropped
   *  in place (EDHREC lists Commander staples that Brawl and Pauper ban, E617).
   *  A card that doesn't resolve is kept, as everywhere else in this module. */
  mtgFormat?: string;
  /** Names with no row of their own to stamp (a one-away combo's missing piece). */
  loose?: readonly string[];
  /** This commander's page, for the loose names' play rate. */
  inclusionOf?: (name: string) => number | undefined;
}

/**
 * Stamp price and rarity onto every candidate row, in place, and return the
 * same data for the loose names (persisted as `suggestionCards`).
 */
export async function stampCandidateCardData(
  sources: CandidateSources,
  resolveCards: (names: string[]) => Promise<Map<string, ScryfallCard>>
): Promise<Record<string, SuggestionCardData>> {
  const entries: [string, StampableRow][] = [
    ...(sources.gaps ?? []).map((g): [string, StampableRow] => [g.name, g]),
    ...(sources.additions ?? []).map((a): [string, StampableRow] => [a.name, a]),
    ...(sources.synergy ?? []).map((s): [string, StampableRow] => [s.cardName, s]),
    // Gems carry the page's dollar figure already; only another currency restamps them.
    ...(sources.currency === 'EUR' ? (sources.gems ?? []) : []).map((g): [string, StampableRow] => [
      g.name,
      g,
    ]),
  ];
  const loose = [...new Set(sources.loose ?? [])];
  const names = [...new Set([...entries.map(([name]) => name), ...loose])];
  if (names.length === 0) return {};
  const cards = await resolveCards(names);
  const byName = byLowerName(cards);
  const find = (name: string) => cards.get(name) ?? byName.get(name.toLowerCase());
  const illegal = (name: string) => {
    const card = find(name);
    return !!card?.legalities && notLegalForFormat(card, sources.mtgFormat);
  };
  dropExcluded(sources.gaps, (g) => g.name, illegal);
  dropExcluded(sources.additions, (a) => a.name, illegal);
  dropExcluded(sources.synergy, (s) => s.cardName, illegal);
  const euros = sources.currency === 'EUR';
  for (const [name, row] of entries) {
    const card = find(name);
    if (euros) {
      row.price = card ? getOwnPrice(card, 'EUR') : null;
      row.priceCurrency = 'EUR';
    }
    if (!card || illegal(name)) continue;
    const price = euros ? null : getCardPrice(card, 'USD');
    if (row.price == null && price != null) row.price = price;
    if (card.rarity) row.rarity = card.rarity;
  }
  const out: Record<string, SuggestionCardData> = {};
  for (const name of loose) {
    const card = find(name);
    if (!card) continue;
    const inclusion = sources.inclusionOf?.(name);
    out[name] = euros
      ? { price: getOwnPrice(card, 'EUR'), priceCurrency: 'EUR', rarity: card.rarity }
      : { price: getCardPrice(card, 'USD'), rarity: card.rarity };
    if (inclusion !== undefined) out[name].inclusion = inclusion;
  }
  return out;
}

/** Gap candidates priced per lookup under a price cap or a budget. */
const PRICE_CHUNK = 100;

/**
 * Cut the ranked gap candidates to `keep` that fit the deck's money settings,
 * in place: they carry no price until resolved, so price them a chunk at a
 * time and stop once enough fit (E1003: the cut is over what fits).
 */
export async function cutGapsByPrice(
  gaps: GapAnalysisCard[],
  fits: (gap: GapAnalysisCard) => boolean,
  keep: number,
  mtgFormat: string | undefined,
  resolveCards: (names: string[]) => Promise<Map<string, ScryfallCard>>,
  currency?: Currency
): Promise<void> {
  const kept: GapAnalysisCard[] = [];
  for (let i = 0; i < gaps.length && kept.length < keep; i += PRICE_CHUNK) {
    const chunk = gaps.slice(i, i + PRICE_CHUNK);
    await stampCandidateCardData({ mtgFormat, gaps: chunk, currency }, resolveCards);
    kept.push(...chunk.filter(fits));
  }
  gaps.splice(0, gaps.length, ...kept.slice(0, keep));
}
