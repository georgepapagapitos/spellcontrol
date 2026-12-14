// A HARD invariant finding as a pin key, shared by every suite that pins
// findings (the settings and pairwise matrices, the golden test): its check
// and its detail with every number blanked, so "Forest is banned (34x in
// deck)" pins as "banned: Forest is banned (Nx in deck)". A card name's own
// digits (Creature_10, after the "_") stay, so a pin still names its card.
import type { InvariantViolation } from '../deckInvariants';

export function findingKey(v: InvariantViolation): string {
  return `${v.check}: ${v.detail.replace(/(?<![\w.])\d+(?:\.\d+)?/g, 'N')}`;
}
