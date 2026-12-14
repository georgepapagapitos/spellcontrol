// A HARD invariant finding as a pin key, shared by every suite that pins
// findings (the settings and pairwise matrices, the golden test): its check
// and its detail with every number blanked, so "Forest is banned (34x in
// deck)" pins as "banned: Forest is banned (Nx in deck)". A card name's own
// digits (Creature_10, after the "_") stay, so a pin still names its card.
import type { InvariantViolation } from '../deckInvariants';

export function findingKey(v: InvariantViolation): string {
  return `${v.check}: ${v.detail.replace(/(?<![\w.])\d+(?:\.\d+)?/g, 'N')}`;
}

/**
 * The same finding as a coarse key, for grouping a live run's findings and
 * diffing one run against the last (E1141 live matrix): findingKey with URLs,
 * quoted text and every name in `names` (the deck's cards, the row's card
 * lists, the commanders) blanked. Live data moves card names between weeks, so
 * "Island is banned" and "Forest is banned" are one defect, and a fuzz row that
 * lands on a new commander is not a new finding. findingKey stays the pin key.
 */
export function coarseFindingKey(v: InvariantViolation, names: Iterable<string> = []): string {
  let detail = v.detail
    .split('\n')[0]
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/"[^"]*"|“[^”]*”/g, '"<name>"');
  const sorted = [...new Set(names)]
    .filter((n) => n.length > 2)
    .sort((a, b) => b.length - a.length);
  for (const name of sorted) detail = detail.split(name).join('<card>');
  return findingKey({ ...v, detail });
}
