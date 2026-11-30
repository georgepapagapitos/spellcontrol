// Salt tolerance applied to the commander's EDHREC page, as a COPY (E1128).
//
// It used to edit the page in place. The page is the EDHREC client's cached
// object and the generation cache's, so the edit leaked into every later build
// of that commander within the cache's life: an "Unsalted" build's trimmed lists
// stayed trimmed for the next "Neutral" one, and the "Extra" bump stacked, once
// per build. It also ran twice per build: a non-land card sits in its type list
// and in `allNonLand` as ONE object, and the loop bumped every list it was in.
// Now each build reads the page as fetched and gets its own salted view.
import type { EDHRECCard, EDHRECCommanderData } from '@/deck-builder/types';

type Cardlists = EDHRECCommanderData['cardlists'];

/** The page with salty cards dropped (tolerance 0/1, by `isSaltBlocked`) or
 *  bumped (3, +20 per salt point over 1, at most +60). 2 is the page itself. */
export function saltedPool(
  page: EDHRECCommanderData,
  saltTolerance: number,
  saltFor: (name: string) => number | undefined,
  isSaltBlocked: ((name: string) => boolean) | undefined
): { page: EDHRECCommanderData; trimmed: number } {
  if (saltTolerance === 2) return { page, trimmed: 0 };
  let trimmed = 0;
  // One copy per card object, so a card shared by two lists stays one object.
  const bumped = new Map<EDHRECCard, EDHRECCard>();
  const bump = (card: EDHRECCard): EDHRECCard => {
    const salt = saltFor(card.name);
    if (salt === undefined || salt <= 1.0) return card;
    let copy = bumped.get(card);
    if (!copy) {
      copy = { ...card, inclusion: (card.inclusion ?? 0) + Math.min(60, salt * 20) };
      bumped.set(card, copy);
    }
    return copy;
  };
  const view = (list: EDHRECCard[]): EDHRECCard[] => {
    if (saltTolerance === 3) return list.map(bump);
    const next = list.filter((card) => !isSaltBlocked?.(card.name));
    trimmed += list.length - next.length;
    return next;
  };
  const cardlists = Object.fromEntries(
    Object.entries(page.cardlists).map(([key, list]) => [key, view(list)])
  ) as Cardlists;
  return { page: { ...page, cardlists }, trimmed };
}
