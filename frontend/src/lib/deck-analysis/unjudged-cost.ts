/**
 * Spells whose odds of being cast on time can't be judged: what you pay isn't
 * fixed. X, a cost creatures or other cards pay part of, and a cost that shrinks
 * with the board. A card with another way to be cast (evoke, ninjutsu, a free
 * cast) is scored at its printed cost like any other.
 */

import type { ScryfallCard } from '@/deck-builder/types';

const KEYWORDS = new Set(['affinity', 'convoke', 'delve', 'improvise', 'undaunted']);

/** "Costs {1} less to cast for each …" and "{X} less, where X is …" (The Great Henge, Ghalta). */
const SHRINKS = /this spell costs \{[^}]*\} less to cast,? (?:for each|where x is)/i;

export function unjudgedCost(card: ScryfallCard): boolean {
  const front = card.card_faces?.[0];
  const cost = front?.mana_cost ?? card.mana_cost ?? '';
  if (/\{X\}/i.test(cost)) return true;
  // No printed cost at all (Ancestral Vision): only the other way exists.
  if (!cost && (card.keywords ?? []).includes('Suspend')) return true;
  if ((card.keywords ?? []).some((k) => KEYWORDS.has(k.toLowerCase()))) return true;
  return SHRINKS.test(front?.oracle_text ?? card.oracle_text ?? '');
}
