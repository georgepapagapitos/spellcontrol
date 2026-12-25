/**
 * Mana that needs something else first: a Verge land's second color, Shrine of
 * the Forsaken Gods' two mana, Spire of Industry's artifact, Mox Amber's
 * legend. Read from Oracle text for the deck page only (`./land-conditions.ts`);
 * no card carries a gate otherwise.
 */

import { KIND_BITS } from './reducers';
import type { LandFace, ManaCard, ManaMask } from './types';

/** "A basic land", as a bit beside the five basic land types in a gate's `types`. */
export const BASIC_LAND = 64;
/** "An artifact land", beside `BASIC_LAND` in a gate's `types`. */
export const ARTIFACT_LAND = 128;
/** Where the colors of the legends in play sit, above the other in-play bits. */
export const LEGEND_COLORS_AT = 9;
/** A legendary creature or planeswalker, and a Dragon, beside `KIND_BITS` in play. */
export const LEGEND_IN_PLAY = 128;
export const DRAGON_IN_PLAY = 256;

export interface ManaGate {
  /** What the land still makes while the condition is unmet. */
  off: readonly ManaMask[];
  /** Met by another land with one of these types (`BASIC_LAND` included); 0 = not asked. */
  types: ManaMask;
  /** Met on the turn the land entered. */
  fresh: boolean;
  /** Met with this many lands in play; 0 = not asked. */
  minLands: number;
  /** Met with one of these in play (`KIND_BITS`, `LEGEND_IN_PLAY`, `DRAGON_IN_PLAY`); 0 = not asked. */
  inPlay: number;
  /** Colors only among the legends in play (Plaza of Heroes, Mox Amber). */
  legend?: boolean;
  /** Every land makes any color once met (The World Tree). */
  tree?: boolean;
}

/** A gate that depends on which lands are dropped, not only on what is on the board. */
export const isDropGate = (g: ManaGate): boolean => g.types !== 0 || g.fresh;

/** A drop gate the board already meets without a land: a rock for "control an artifact". */
export const metInPlay = (g: ManaGate, inPlay: number): boolean =>
  g.inPlay !== 0 && (inPlay & g.inPlay) !== 0;

/** `mask` kept to what a legend-color source can name: `off` and the legends' colors. */
export const legendMask = (g: ManaGate, mask: ManaMask, inPlay: number): ManaMask =>
  g.legend ? mask & (offMask(g) | ((inPlay >> LEGEND_COLORS_AT) & 31)) : mask;

export const landTypes = (f: LandFace): ManaMask =>
  f.types | (f.basic ? BASIC_LAND : 0) | (f.artifact ? ARTIFACT_LAND : 0);

/** The mana types of a gate's `off` units. */
export const offMask = (g: ManaGate): ManaMask => g.off.reduce((m, u) => m | u, 0);

/** Whether a board gate (lands in play, a permanent) is met. */
export const boardMet = (g: ManaGate, lands: number, inPlay: number): boolean =>
  (g.minLands === 0 || lands >= g.minLands) && (g.inPlay === 0 || (inPlay & g.inPlay) !== 0);

/**
 * A land's units as the board stands: all of them once its gate is met, else
 * what it makes without. `typed` = another land down has a type it asks for,
 * or the land entered this turn.
 */
export function gatedUnits(
  face: LandFace,
  units: readonly ManaMask[],
  lands: number,
  inPlay: number,
  typed: boolean
): readonly ManaMask[] {
  const g = face.gate;
  if (!g) return units;
  if (isDropGate(g))
    return typed || metInPlay(g, inPlay) ? units : units.map((u) => u & offMask(g));
  if (!boardMet(g, lands, inPlay)) return g.off;
  return g.legend ? units.map((u) => legendMask(g, u, inPlay)) : units;
}

/** What a permanent adds to the in-play bits once cast or played. */
export function inPlayBits(card: ManaCard): number {
  if (card.cost && card.kinds & (KIND_BITS.instant | KIND_BITS.sorcery)) return 0;
  let bits = card.kinds;
  if (card.legendary && card.kinds & (KIND_BITS.creature | KIND_BITS.planeswalker))
    bits |= LEGEND_IN_PLAY | (card.colors << LEGEND_COLORS_AT);
  if (card.tribes.includes('dragon') || card.tribes.includes('*')) bits |= DRAGON_IN_PLAY;
  return bits;
}
