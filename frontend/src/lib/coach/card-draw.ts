/**
 * Whether a card's own text draws cards or puts them into a hand. The role tags
 * also count searchers that put a card onto the battlefield (Protean Hulk,
 * Birthing Ritual, Genesis Hydra), so the words "card draw" need this check.
 * Display only: ranking and role counts keep the tags.
 */
import type { ScryfallCard } from '@/deck-builder/types';

export function drawsCards(card: ScryfallCard): boolean {
  const text = [card.oracle_text ?? '', ...(card.card_faces ?? []).map((f) => f.oracle_text ?? '')]
    .join('\n')
    .toLowerCase()
    .replace(/\bopponents? (?:may )?draws?\b/g, '');
  return (
    /\bdraws?\b[^.\n]*\bcards?\b/.test(text) ||
    /\bputs?\b[^.\n]*\binto (?:your|their) hand\b/.test(text)
  );
}
