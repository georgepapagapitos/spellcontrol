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
