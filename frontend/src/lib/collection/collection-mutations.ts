import { printingFinishKey } from '@spellcontrol/binder-routing';
import type { EnrichedCard } from '@/types/index';
import { copiesToRemove, type CopyClaims } from './removal-order';

/**
 * Stable key for a printing + finish — the same grouping the collection table
 * uses to roll duplicate copies into one row. Canonical implementation lives
 * in the routing package (materializeBinders' sticky price retention reads
 * `lastReviewedSnapshot.keys` captured with it); re-exported here so the two
 * can't drift.
 */
export { printingFinishKey };

export interface RemoveCopiesResult {
  /** The collection with the chosen copies removed. */
  next: EnrichedCard[];
  /** The exact copies that were removed (copyIds preserved, for undo). */
  removed: EnrichedCard[];
}

/**
 * Remove up to `count` physical copies of a single printing+finish from the
 * collection.
 *
 * The plainest copies go first (`copiesToRemove`), so deleting spares never
 * takes a copy with a note, a price or a deck's claim while a plain one exists.
 */
export function removeCopiesOfPrinting(
  allCards: EnrichedCard[],
  key: string,
  count: number,
  claims: CopyClaims
): RemoveCopiesResult {
  const matching = allCards.filter((c) => printingFinishKey(c) === key);
  const removed = copiesToRemove(matching, count, claims);
  if (removed.length === 0) return { next: allCards, removed };
  const removedIds = new Set(removed.map((c) => c.copyId));
  const next = allCards.filter((c) => !removedIds.has(c.copyId));
  return { next, removed };
}
