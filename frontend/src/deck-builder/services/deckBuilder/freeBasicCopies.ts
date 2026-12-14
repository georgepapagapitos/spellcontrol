// The one answer to "how many free copies of this basic may a build seat",
// read by every path that seats or reports a basic. A leaf: the report panel
// reaches it through targetMisses, so it imports nothing of the generator.
import { BASIC_LAND_NAMES } from '@/lib/collection/allocations';
import type { CollectionStrategy } from '@/deck-builder/types';

/**
 * How many free copies of a basic an "Only mine" build may seat: the one
 * answer every path that seats a basic reads (the land generator, the land
 * top-up, the owned-land sweep, the shortfall report).
 *  - undefined: no free-copy limit (another strategy, or no collection passed);
 *  - a function: the collection lists a basic, so it is taken at its word and a
 *    basic it does not list has no free copy;
 *  - 'untracked': the collection lists no basic at all. That reads as "basics
 *    not tracked", not "owns none": capping every basic at zero ships a deck
 *    short of lands (E1005, a 43-card deck), and most imports leave basics
 *    out. The land generator seats owned nonbasics in the basic slots first
 *    and the top-up pads basics after, unbounded.
 * ponytail: a collection that tracks its basics and has every copy committed
 * reads as untracked; tell the two apart when the import keeps a basics flag.
 */
export type FreeBasicCopies = ((name: string) => number) | 'untracked' | undefined;

export function freeBasicCopies(
  collectionStrategy: CollectionStrategy,
  availableCounts: ReadonlyMap<string, number> | undefined
): FreeBasicCopies {
  if (collectionStrategy !== 'available' || !availableCounts) return undefined;
  const tracked = [...BASIC_LAND_NAMES].some((n) => (availableCounts.get(n) ?? 0) > 0);
  return tracked ? (name) => availableCounts.get(name) ?? 0 : 'untracked';
}

/** The free-copy count, when the collection tracks basics: what caps a basic. */
export function trackedBasicCopies(free: FreeBasicCopies): ((name: string) => number) | undefined {
  return typeof free === 'function' ? free : undefined;
}
