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
}

/** A gate that depends on which lands are dropped, not only on what is on the board. */
export const isDropGate = (g: ManaGate): boolean => g.types !== 0 || g.fresh;

export const landTypes = (f: LandFace): ManaMask => f.types | (f.basic ? BASIC_LAND : 0);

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
  if (isDropGate(g)) return typed ? units : units.map((u) => u & offMask(g));
  return boardMet(g, lands, inPlay) ? units : g.off;
}

/** What a permanent adds to the in-play bits once cast or played. */
export function inPlayBits(card: ManaCard): number {
  if (card.cost && card.kinds & (KIND_BITS.instant | KIND_BITS.sorcery)) return 0;
  let bits = card.kinds;
  if (card.legendary && card.kinds & (KIND_BITS.creature | KIND_BITS.planeswalker))
    bits |= LEGEND_IN_PLAY;
  if (card.tribes.includes('dragon') || card.tribes.includes('*')) bits |= DRAGON_IN_PLAY;
  return bits;
}
