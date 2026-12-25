import { useMemo } from 'react';
import type { Archetype, ScryfallCard } from '@/deck-builder/types';
import { getCardTags, useCardTagsReady } from '@/lib/cards/card-tags';
import {
  archetypeChecks,
  hasArchetypeChecks,
  MIN_MAINBOARD,
  type ArchetypeCheckFinding,
} from '@/deck-builder/services/deckBuilder/archetypeChecks';

/**
 * The archetype checks with something to say (`archetypeChecks.ts`): counts
 * under what real decks of the deck's archetype run, each with its sample. A
 * deck at or over every floor gets none. The oracle-tag index is a large file:
 * it loads only for a finished list in an archetype that has checks.
 */
export function useArchetypeChecks(
  cards: readonly ScryfallCard[],
  commanders: readonly ScryfallCard[],
  archetype: Archetype | undefined
): ArchetypeCheckFinding[] {
  const wanted = hasArchetypeChecks(archetype) && cards.length >= MIN_MAINBOARD;
  const ready = useCardTagsReady(wanted);
  return useMemo(
    () =>
      wanted && ready
        ? archetypeChecks({ archetype, mainboard: cards, commanders, tagsOf: getCardTags })
        : [],
    [wanted, ready, archetype, cards, commanders]
  );
}
