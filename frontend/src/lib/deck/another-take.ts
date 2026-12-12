import type { Deck } from '@/store/decks';
import { builtForCommanders } from './regenerate-edits';

type TakeSource = Pick<Deck, 'cards' | 'commander' | 'partnerCommander' | 'generationContext'>;

const LAND = /\bLand\b/;
const frontType = (typeLine: string | undefined) => (typeLine ?? '').split(' // ')[0];

/**
 * The last build's picks a regenerate's "Another take" works from (E1116):
 * the nonland cards the generator seated that are still in the main deck.
 * Cards the player added are edits and never appear here; lands never do
 * either, since the land step sets those. The generator decides which of these
 * it demotes (deckGeneration/anotherTake.ts): never a locked or build-around
 * card, a staple or a whole combo. Empty for a deck saved before the build's
 * list was recorded, and for one whose commander was swapped since (the list
 * was built around someone else), which leaves the take nothing to work from.
 */
export function lastBuildNames(deck: TakeSource): string[] {
  const list = deck.generationContext?.generatedList?.cards;
  if (!list?.length || !builtForCommanders(deck)) return [];
  const built = new Set(list);
  return [
    ...new Set(
      deck.cards
        .filter((c) => built.has(c.card.name) && !LAND.test(frontType(c.card.type_line)))
        .map((c) => c.card.name)
    ),
  ];
}
