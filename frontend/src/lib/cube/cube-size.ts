// What size a cube IS, for display and for judging its shape. `size` on a saved
// cube is the size it was built or imported toward, which can differ from the
// cards it holds (a pasted list used to snap to the closest offered size, and
// edits never move it), so every count shown comes from the picks.

import type { GeneratedCube } from './generate';

/** A pick reason only a pasted list's cards carry (see build-my-version). */
export const PASTED_REASON = 'From your pasted list';

/** The size colour targets are measured against: the size the cube was built
 *  toward, or its real card count when it holds more, or came from a pasted
 *  list (which was never built toward a size). */
export function intendedSize(cube: GeneratedCube): number {
  const count = cube.picks.length;
  if (cube.picks.some((p) => p.reason === PASTED_REASON)) return count;
  return Math.max(cube.size, count);
}
