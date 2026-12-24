/**
 * Spells whose odds of being cast on time can't be judged from the printed
 * cost: X, a cost other cards or creatures pay part of, a cost that shrinks
 * with the board, or a free or other cost the card is normally cast for. The
 * simulator pays printed costs, so these are left out rather than guessed.
 */

import type { ScryfallCard } from '@/deck-builder/types';

const KEYWORDS = new Set([
  'affinity',
  'commander ninjutsu',
  'convoke',
  'delve',
  'emerge',
  'evoke',
  'improvise',
  'miracle',
  'ninjutsu',
  'sneak',
  'suspend',
  'undaunted',
]);

/** Reminder text removed first: a keyword is read from `keywords`. */
const OTHER_COST =
  /rather than pay this spell's mana cost|cast this spell without paying its mana cost|this spell costs \{[^}]*\} less to cast for each/i;

export function unjudgedCost(card: ScryfallCard): boolean {
  const front = card.card_faces?.[0];
  if (/\{X\}/i.test(front?.mana_cost ?? card.mana_cost ?? '')) return true;
  if ((card.keywords ?? []).some((k) => KEYWORDS.has(k.toLowerCase()))) return true;
  const text = front?.oracle_text ?? card.oracle_text ?? '';
  return OTHER_COST.test(text.replace(/\([^)]*\)/g, ''));
}
