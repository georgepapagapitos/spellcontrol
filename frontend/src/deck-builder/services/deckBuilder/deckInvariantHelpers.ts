// The card and deck readers the invariant checks share (deckInvariants.ts and
// deckInvariantsSettings.ts). A leaf: it imports neither checker, so both can
// value-import it without a cycle.
import type { DeckCategory, GeneratedDeck, ScryfallCard } from '@/deck-builder/types';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { frontFaceName } from '@/lib/cards/card-text';

export function faceNames(card: ScryfallCard): string[] {
  if (card.card_faces && card.card_faces.length >= 2) return card.card_faces.map((f) => f.name);
  return card.name.split(' // ');
}

export function frontTypeLine(card: ScryfallCard): string {
  if (card.card_faces && card.card_faces.length >= 2 && card.card_faces[0]?.type_line) {
    return card.card_faces[0].type_line;
  }
  return card.type_line || '';
}

export function isBasic(card: ScryfallCard): boolean {
  return /\bBasic\b/.test(frontTypeLine(card));
}

export function frontIsLand(card: ScryfallCard): boolean {
  return /\bLand\b/.test(frontTypeLine(card));
}

/** Any face is a land (an MDFC spell // land counts). */
export function anyFaceIsLand(card: ScryfallCard): boolean {
  if (card.card_faces && card.card_faces.length >= 2) {
    return card.card_faces.some((f) => /\bLand\b/.test(f.type_line ?? ''));
  }
  return /\bLand\b/.test(card.type_line || '');
}

export interface Seated {
  card: ScryfallCard;
  category: DeckCategory;
}

export function seatedCards(deck: GeneratedDeck): Seated[] {
  const out: Seated[] = [];
  for (const [category, cards] of Object.entries(deck.categories) as [
    DeckCategory,
    ScryfallCard[],
  ][]) {
    for (const card of cards) out.push({ card, category });
  }
  return out;
}

export function priceOf(card: ScryfallCard, currency: 'USD' | 'EUR'): number | null {
  const raw = getCardPrice(card, currency);
  if (!raw) return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : null;
}

export function isUserForced(card: ScryfallCard): boolean {
  return (
    !!card.isMustInclude &&
    (card.mustIncludeSource === 'user' ||
      card.mustIncludeSource === 'deck' ||
      card.mustIncludeSource === undefined)
  );
}

/** A note names the card (full name or front face). */
export function noteNames(note: string | undefined, card: ScryfallCard): boolean {
  if (!note) return false;
  return note.includes(card.name) || note.includes(frontFaceName(card.name));
}

/**
 * The skip note names this card. The generator writes it as a headline, then
 * one `${name}: ${reason}.` entry per card, each after ". " (deckGenerator.ts,
 * the must-include disclosure), so an entry is matched at that boundary: a
 * plain substring test would read "Island" inside "Snow-Covered Island: …".
 */
export function skipNoteNames(note: string | undefined, name: string): boolean {
  return !!note && note.includes(`. ${name}: `);
}

/**
 * The deck's own disclosure of a land count off its plan: the land note's
 * "Delivered N", the pool-exhaustion note, or a collection or filter
 * shortfall (E529). Shared by the land-count and land-range checks. The number
 * is matched whole: "Delivered 30" does not disclose 3 lands.
 */
export function landDeliveryDisclosed(deck: GeneratedDeck, delivered: number): boolean {
  return (
    new RegExp(`\\bDelivered ${delivered}\\b`).test(deck.landCountNote ?? '') ||
    !!deck.poolExhaustionNote ||
    (deck.collectionShortfall ?? 0) > 0 ||
    (deck.filterShortfall ?? 0) > 0
  );
}
