import type { BuildAroundRow } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { normalizeCardName } from '@/deck-builder/services/deckBuilder/cardIdentity';

/** How many names a line shows before "and N more". */
const SHOWN = 4;

/** One key per card however a pool spelled it: EDHREC lists most double-faced
 *  cards under the front face alone, a deck under the full name. */
const cardKey = (name: string) => normalizeCardName(frontFaceName(name));

/**
 * What one build-around card did for the deck, in a sentence. `listedAbove` is
 * how many of its cards an earlier row already names; `row.broughtIn` then
 * holds only the rest.
 */
export function buildAroundLine(row: BuildAroundRow, listedAbove = 0): string {
  if (row.notSeated) return 'Not in the deck, so nothing was built around it.';
  if (row.noEdhrec) return 'This build had no EDHREC data, so it brought nothing with it.';
  if (row.noData) return 'Too few decks play this card to read what goes with it.';
  if (row.broughtIn.length === 0) {
    if (listedAbove === 1) return 'In the deck. The card it brought in is listed above.';
    if (listedAbove > 1)
      return `In the deck. The ${listedAbove} cards it brought in are listed above.`;
    return "In the deck. The cards that go with it didn't beat this commander's own picks.";
  }
  const shown = row.broughtIn.slice(0, SHOWN);
  const rest = row.broughtIn.length - shown.length;
  const line = `Brought in ${shown.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}.`;
  if (listedAbove === 0) return line;
  return `${line} ${listedAbove} ${listedAbove === 1 ? 'other is' : 'others are'} listed above.`;
}

/**
 * One line per row, each brought-in card named once: in the first row (in
 * display order) that shows it. A card an earlier row only counted in its
 * "and N more" is still named by the next row that brings it in, so no card
 * the seeds share goes unnamed because of the dedupe.
 */
export function buildAroundLines(rows: BuildAroundRow[]): string[] {
  const named = new Set<string>();
  return rows.map((row) => {
    const keys = new Map<string, string>();
    for (const name of row.broughtIn) if (!keys.has(cardKey(name))) keys.set(cardKey(name), name);
    const fresh = [...keys].filter(([key]) => !named.has(key));
    for (const [key] of fresh.slice(0, SHOWN)) named.add(key);
    return buildAroundLine(
      { ...row, broughtIn: fresh.map(([, name]) => name) },
      keys.size - fresh.length
    );
  });
}
