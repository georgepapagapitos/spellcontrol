import type { BuildAroundRow } from '@/deck-builder/types';

/** "A", "A and B", "A, B and C". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Cards an earlier row already counts: how many, and under which named cards. */
interface CountedAbove {
  count: number;
  seeds: string[];
}

/** What one build-around card did for the deck, in a sentence. */
export function buildAroundLine(row: BuildAroundRow, above?: CountedAbove): string {
  if (row.notSeated) return 'Not in the deck, so nothing was built around it.';
  if (row.noEdhrec) return 'This build had no EDHREC data, so it brought nothing with it.';
  if (row.noData) return 'Too few decks play this card to read what goes with it.';
  const counted = above && above.count > 0 ? above : null;
  const under = counted ? `counted under ${joinNames(counted.seeds)} above` : '';
  if (row.broughtIn.length === 0) {
    if (counted) {
      return counted.count === 1
        ? `In the deck. The card it brought in is ${under}.`
        : `In the deck. The ${counted.count} cards it brought in are ${under}.`;
    }
    return "In the deck. The cards that go with it didn't beat this commander's own picks.";
  }
  const shown = row.broughtIn.slice(0, 4);
  const rest = row.broughtIn.length - shown.length;
  const plus = counted ? `, plus ${counted.count} ${under}` : '';
  return `Brought in ${shown.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}${plus}.`;
}

/**
 * One line per row, each brought-in card listed once: under the first named
 * card (in display order) that lifts it. A later row names only what it adds
 * and counts the rest against the rows above, so two seeds that share
 * partners don't repeat the same list.
 */
export function buildAroundLines(rows: BuildAroundRow[]): string[] {
  const listedUnder = new Map<string, string>();
  return rows.map((row) => {
    const fresh = row.broughtIn.filter((name) => !listedUnder.has(name));
    const shared = row.broughtIn.filter((name) => listedUnder.has(name));
    const seeds = [...new Set(shared.map((name) => listedUnder.get(name)!))];
    for (const name of fresh) listedUnder.set(name, row.seed);
    return buildAroundLine({ ...row, broughtIn: fresh }, { count: shared.length, seeds });
  });
}
