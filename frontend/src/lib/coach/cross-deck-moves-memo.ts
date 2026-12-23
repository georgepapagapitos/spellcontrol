import type { Deck } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import type { AllocationInfo } from '@/lib/collection/allocations';
import { hasCardSimilar } from '@/deck-builder/services/deckBuilder/cardSimilar';
import { findCrossDeckMoves, type CrossDeckMove } from './cross-deck-moves';

/** Everything {@link findCrossDeckMoves} reads from one deck. */
const deckParts = (d: Deck): unknown[] => [
  d.id,
  d.name,
  d.color,
  d.cards,
  d.sideboard,
  d.commander,
  d.partnerCommander,
];

const sameItems = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The scan reads only which copies are taken, not by whom. */
const sameCopies = (a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>) => {
  if (a.size !== b.size) return false;
  for (const id of b.keys()) if (!a.has(id)) return false;
  return true;
};

/**
 * {@link findCrossDeckMoves} that keeps its last answer while nothing it reads
 * has changed. The deck page writes its analysis back onto the deck after an
 * edit, which replaces the deck list and the allocation map without changing a
 * card, and that rescanned every deck a second time (E1209).
 */
export function createCrossDeckMovesMemo() {
  let last: {
    parts: unknown[];
    allocations: ReadonlyMap<string, unknown>;
    moves: CrossDeckMove[];
  } | null = null;
  return (
    decks: Deck[],
    collection: EnrichedCard[],
    allocations: Map<string, AllocationInfo>,
    toDeckId: string,
    taggerReady: boolean
  ): CrossDeckMove[] => {
    const parts = [
      toDeckId,
      collection,
      taggerReady,
      hasCardSimilar(),
      ...decks.flatMap(deckParts),
    ];
    if (last && sameItems(last.parts, parts) && sameCopies(last.allocations, allocations)) {
      return last.moves;
    }
    const moves = findCrossDeckMoves(decks, collection, allocations, { toDeckId });
    last = { parts, allocations, moves };
    return moves;
  };
}
