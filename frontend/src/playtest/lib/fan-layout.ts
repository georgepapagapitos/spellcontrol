/**
 * Hand-fan geometry for the ≥1024px table (see `components/Hand.tsx`). Pure
 * arithmetic, kept out of the component so it can be tested directly and so
 * the component file stays components-only.
 */

/** Ceiling however wide the container gets: a fan past this stops reading as a
 *  hand and starts reading as a second battlefield row. */
const MAX_FAN_VW = 0.52;

/** Each tile is a card plus its 6px padding and hairline; the Hand button
 *  (`--pt-hand-btn-w`, 5.5rem) and four tiles, four gaps, and the row's right
 *  inset. Mirrors `.playtest-piles` in playtest.css. */
const PILE_CHROME = 13;
const HAND_BUTTON = 88;
const PILES_GAP = 8;
const PILES_INSET = 12;

/** How wide the zone-pile row is at a given card width. The fan is centered in
 *  what the row leaves free (`.playtest-hand--fan` reads the same number off
 *  `--pt-card-w`), and the two must agree or the fan drifts under the piles. */
export function pilesWidth(cardW: number): number {
  return HAND_BUTTON + 4 * (cardW + PILE_CHROME) + 4 * PILES_GAP + PILES_INSET;
}

/**
 * Overlap bounds. The floor is "effectively side by side"; the ceiling is how
 * far a big hand may tuck before the cards stop being findable at all, even
 * with the hover lift and the full-size preview doing the reading.
 */
export const MIN_FAN_OVERLAP = 0.12;
export const MAX_FAN_OVERLAP = 0.6;
/** A hand on a row of its own has nowhere further to go: past MAX_FAN_OVERLAP
 *  at its smallest it tucks tighter rather than run off the screen (23 cards
 *  on an upright phone put four past its edges). The hover lift and the
 *  preview still read each card. */
export const MAX_OWN_ROW_OVERLAP = 0.8;

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** The width the fan may spread across: what the pile row leaves, capped.
 *  `piles` is the row's width when the stylesheet states it
 *  (`--pt-pile-span`, below 1024px, where the row is two or four tiles at
 *  the table's card size, not the hand's); otherwise the desk row's sum.
 *  0 is no row beside the fan at all (an upright phone stands the piles
 *  above it): the hand has the whole edge, and no felt beside it to be
 *  mistaken for, so the cap does not apply. The swing of the end cards comes
 *  off it either way: each turns up to MAX_EDGE_DEG about its foot, and its
 *  top corner goes out with it, toward the screen's edge or the Hand button
 *  (at 200% text a 20-card desk fan ran 12px off the left edge on it). */
function fanRoom(cardW: number, containerW: number, piles = pilesWidth(cardW)): number {
  const band = containerW - piles - 2 * PILES_INSET - edgeSwing(cardW);
  if (piles === 0) return band;
  return Math.min(containerW * MAX_FAN_VW, Math.max(cardW, band));
}

/** How far the two end cards' top corners reach past the row they stand in. */
function edgeSwing(cardW: number): number {
  return 2 * cardW * 1.4 * Math.sin((MAX_EDGE_DEG * Math.PI) / 180);
}

/**
 * How much of a card the next one covers, as a fraction of the card's width.
 * Spread to fill the width the table actually has left of the pile row, so a
 * normal hand sits nearly side by side where there is room and a big one
 * tucks tighter instead of running under the piles. `cardW` is the table's
 * card size (the piles are drawn at it); `handW` is the hand's, which
 * `fanCardWidth` shrinks for a big hand.
 */
export function fanOverlap(
  count: number,
  cardW: number,
  containerW: number,
  handW = cardW,
  piles?: number
): number {
  if (count < 2 || handW <= 0) return MIN_FAN_OVERLAP;
  const room = fanRoom(cardW, containerW, piles);
  const most = piles === 0 ? MAX_OWN_ROW_OVERLAP : MAX_FAN_OVERLAP;
  return clamp(1 - (room - handW) / (handW * (count - 1)), MIN_FAN_OVERLAP, most);
}

/** The smallest a big hand's cards get, as a share of the table's card size. */
const MIN_HAND_CARD_SCALE = 0.5;

/**
 * The hand's card width. The table's size until the fan, at its tightest
 * overlap, no longer fits the room it has; past that the cards shrink so it
 * does, as EDHPlay draws a big hand smaller rather than letting it run off
 * the screen (a 22-card hand ran 56px off the left edge at full size).
 */
export function fanCardWidth(
  count: number,
  cardW: number,
  containerW: number,
  piles = pilesWidth(cardW)
): number {
  // No band left of the pile row means there is no room figure to shrink
  // to, and a normal hand must not shrink to nothing.
  const band = containerW - piles - 2 * PILES_INSET;
  if (count < 2 || band <= cardW) return cardW;
  const fits = fanRoom(cardW, containerW, piles) / (1 + (count - 1) * (1 - MAX_FAN_OVERLAP));
  return Math.max(cardW * MIN_HAND_CARD_SCALE, Math.min(cardW, fits));
}

/**
 * Whether `count` cards fan out beside a pile row `piles` wide without
 * running under it. The hand shrinks only to MIN_HAND_CARD_SCALE and tucks
 * only to MAX_FAN_OVERLAP, so a big enough hand at large text still spills
 * past the room it was given: 20 cards on a phone on its side at 200% text
 * ran 126px under the Hand button. Such a hand takes a row of its own above
 * the piles instead (Hand.tsx, `data-fan-row="own"`).
 */
export function fanFitsBeside(
  count: number,
  cardW: number,
  containerW: number,
  piles: number
): boolean {
  if (count < 1) return true;
  const band = containerW - piles - 2 * PILES_INSET;
  if (band <= cardW) return false;
  const handW = fanCardWidth(count, cardW, containerW, piles);
  const step = handW * (1 - fanOverlap(count, cardW, containerW, handW, piles));
  return handW + (count - 1) * step <= band - edgeSwing(cardW) + 0.5;
}

/** Rotation per card away from the center, and the drop per squared step that
 *  arcs the fan. What a normal hand gets. */
const FAN_STEP_DEG = 2;
const FAN_ARC_PX = 1.2;
/** The most the OUTERMOST card may turn and drop. A fixed per-card step turned
 *  the end cards of a 22-card hand 21° and dropped them 130px, off the table
 *  edge. Capping the edge flattens a big hand the way EDHPlay's does; up to
 *  seven cards the caps never bind, so a normal hand keeps its curve. */
const MAX_EDGE_DEG = 6;
const MAX_EDGE_DROP_PX = 12;

/**
 * Where a card held over the hand would go: the number of the OTHER cards
 * whose center lies left of `x`. `centers` are those cards' resting centers,
 * in hand order, without the held card when it came from the hand itself. The
 * result indexes that list, which is what both `REORDER_HAND` (remove, then
 * insert) and `MOVE_TO_ZONE` (insert) take.
 */
export function fanInsertIndex(centers: readonly number[], x: number): number {
  let i = 0;
  while (i < centers.length && centers[i] < x) i++;
  return i;
}

/**
 * How far card `i` slides sideways while a card is held over the hand, so the
 * fan opens a gap where it would land. `step` is one card's footprint in the
 * fan (its width less the overlap). The cards either side of `insertAt` part
 * by half a step each; a card lifted out of this same hand (`source`) gives
 * its own step back first, so its empty box closes up instead of leaving a
 * second hole.
 *
 * One step and no more, on purpose: the fan is centered, so once the card
 * lands every other card is already where the new layout puts it.
 */
export function fanGapShift(
  i: number,
  insertAt: number,
  step: number,
  source: number | null = null
): number {
  if (i === source) return 0;
  const after = source !== null && i > source;
  const close = source === null ? 0 : step / 2 - (after ? step : 0);
  const idx = after ? i - 1 : i;
  return close + (idx < insertAt ? -step / 2 : step / 2);
}

/** Card `i` of `n`: how far it turns (degrees) and how far it drops (px). */
export function fanTilt(i: number, n: number): { deg: number; drop: number } {
  const off = i - (n - 1) / 2;
  const edge = Math.max((n - 1) / 2, 1);
  const step = Math.min(FAN_STEP_DEG, MAX_EDGE_DEG / edge);
  const arc = Math.min(FAN_ARC_PX, MAX_EDGE_DROP_PX / (edge * edge));
  return { deg: off * step, drop: off * off * arc };
}

/** A cost coin's width at the row's size, gap included: the coin is 1.5em of
 *  `.playtest-hand__mv`'s `--text-sm` (21px) plus its `--space-0-5` gap. A
 *  split card's " // " takes about one coin. Kept as a constant because the
 *  row's size does not change with the viewport. */
const COIN_PX = 23;
/** The clear air kept between one card's coins and the next card. */
const COST_CLEAR_PX = 8;

/**
 * Whether one card's full cost fits the slice of it the fan leaves showing
 * (`step`; the last card shows whole). On a 360px phone a card shows about
 * 39px, and "8 R" ran into the next card's "2" so neither cost could be read.
 * A card whose cost would overrun shows its mana value as one coin instead
 * (Hand.tsx); a card whose own cost fits keeps it.
 */
export function costFits(manaCost: string | undefined, step: number, last: boolean): boolean {
  if (last || !manaCost) return true;
  const coins = (manaCost.match(/\{/g)?.length ?? 1) + (manaCost.match(/ \/\/ /g)?.length ?? 0);
  return coins * COIN_PX <= step - COST_CLEAR_PX;
}
