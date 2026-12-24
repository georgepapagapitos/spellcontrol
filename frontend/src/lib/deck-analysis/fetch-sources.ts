/**
 * What a fetch land finds. A leaf module so the deck page's source count and
 * the deck builder's manabase math read one rule.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import { producedManaColors } from './mana-sources';

export type FetchColor = 'W' | 'U' | 'B' | 'R' | 'G';

const COLORS: readonly FetchColor[] = ['W', 'U', 'B', 'R', 'G'];

/** Basic land type word per color — also matches type lines ("Snow Land — Island"). */
export const BASIC_TYPE_COLORS: ReadonlyArray<[RegExp, FetchColor]> = [
  [/\bplains\b/, 'W'],
  [/\bisland\b/, 'U'],
  [/\bswamp\b/, 'B'],
  [/\bmountain\b/, 'R'],
  [/\bforest\b/, 'G'],
];

/**
 * What a fetch-type card's search clause asks for: any basic land ("basic land
 * card" — Evolving Wilds, Prismatic Vista) or specific basic types (Flooded
 * Strand: "Plains or Island card"). Null for non-fetch text. The single fetch
 * parser — the coherence audit and fetchableBasicColors both read it.
 */
export function fetchedBasicRequirement(
  card: ScryfallCard
): { anyBasic: boolean; colors: FetchColor[] } | null {
  const ot = (card.oracle_text ?? card.card_faces?.[0]?.oracle_text ?? '').toLowerCase();
  const m = ot.match(/search your library for [^.]*?card/);
  if (!m) return null;
  const clause = m[0];
  if (/\bbasic land\b/.test(clause)) return { anyBasic: true, colors: [...COLORS] };
  const colors = BASIC_TYPE_COLORS.filter(([re]) => re.test(clause)).map(([, c]) => c);
  return colors.length > 0 ? { anyBasic: false, colors } : null;
}

const typeOf = (c: ScryfallCard) =>
  (c.type_line || c.card_faces?.[0]?.type_line || '').toLowerCase();

/** The identity colors of the lands in `cards` that this fetch can find; empty
 *  for a card that fetches nothing, or finds nothing this deck holds. */
export function fetchedColorsInDeck(
  card: ScryfallCard,
  cards: readonly ScryfallCard[],
  identity: ReadonlySet<string>
): string[] {
  const req = fetchedBasicRequirement(card);
  if (!req) return [];
  const finds = (l: ScryfallCard) =>
    l !== card &&
    typeOf(l).includes('land') &&
    (req.anyBasic
      ? typeOf(l).includes('basic')
      : BASIC_TYPE_COLORS.some(([re, c]) => req.colors.includes(c) && re.test(typeOf(l))));
  return [...new Set(cards.filter(finds).flatMap((l) => producedManaColors(l, identity)))];
}
