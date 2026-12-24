/**
 * A commander page's numbers by card name. The generator reads
 * `buildInclusionIndex`; Coach reads the rest, which also see the lists
 * generation never pools (edhrec/unpooled.ts).
 */
import type { EDHRECCommanderData } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { isBasicLandName } from '@/lib/collection/allocations';

/** Index every EDHREC card (non-land + non-basic land) by name → inclusion %. */
export function buildInclusionIndex(edhrecData: EDHRECCommanderData): Map<string, number> {
  const index = new Map<string, number>();
  for (const c of edhrecData.cardlists.allNonLand) {
    index.set(c.name, c.inclusion);
  }
  for (const c of edhrecData.cardlists.lands) {
    if (!isBasicLandName(c.name)) index.set(c.name, c.inclusion);
  }
  return index;
}

/** Inclusion % for a card name, with a front-face fallback for DFCs. */
export function lookupInclusion(index: Map<string, number>, name: string): number | undefined {
  const direct = index.get(name);
  if (direct !== undefined) return direct;
  if (name.includes(' // ')) return index.get(frontFaceName(name));
  return undefined;
}

/**
 * Coach's play rates: the generator's index plus every list it never pools
 * (edhrec/unpooled.ts). Without them a commander's high-lift cards read as
 * unplayed and were offered as cuts.
 */
export function buildPlayRateIndex(edhrecData: EDHRECCommanderData): Map<string, number> {
  const index = buildInclusionIndex(edhrecData);
  for (const c of edhrecData.analysisOnly ?? []) {
    if (!index.has(c.name)) index.set(c.name, c.inclusion);
  }
  return index;
}

/**
 * Build the `cardName → EDHREC inclusion %` map analyzeDeck consumes.
 * Basic lands are skipped (they have no meaningful inclusion signal).
 * 0 means the page doesn't list the card, not a measured rate: say so
 * (`playRateReason`), never "0%".
 */
export function buildCardInclusionMap(
  edhrecData: EDHRECCommanderData,
  cardNames: string[]
): Record<string, number> {
  const index = buildPlayRateIndex(edhrecData);
  const map: Record<string, number> = {};
  for (const name of cardNames) {
    if (isBasicLandName(name)) continue;
    map[name] = lookupInclusion(index, name) ?? 0;
  }
  return map;
}

/**
 * Build a `cardName → EDHREC synergy` map (synergy ∈ roughly [-1, 1]) for the
 * cards in the deck. Feeds the PlanScore "card fit" dimension — a card with
 * negative synergy and low inclusion reads as a misfit. Basics are skipped.
 */
export function buildCardSynergyMap(
  edhrecData: EDHRECCommanderData,
  cardNames: string[]
): Record<string, number> {
  const index = new Map<string, number>();
  for (const c of [...edhrecData.cardlists.allNonLand, ...(edhrecData.analysisOnly ?? [])]) {
    if (c.synergy != null) index.set(c.name, c.synergy);
  }
  const map: Record<string, number> = {};
  for (const name of cardNames) {
    if (isBasicLandName(name)) continue;
    const direct = index.get(name);
    const val = direct ?? (name.includes(' // ') ? index.get(frontFaceName(name)) : undefined);
    if (val != null) map[name] = val;
  }
  return map;
}
