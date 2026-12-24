/**
 * Binder materialization lives in the isomorphic `@spellcontrol/binder-routing`
 * package (single source of truth, shared with the backend's shared-binder
 * projections). This shim keeps the import path stable and adds ONE thing the
 * package deliberately doesn't: a small identity-keyed memo.
 *
 * Every surface that needs "which binder holds this copy" (deck editor badges,
 * card locations, the review queue, pull lists, the binder editor's landing
 * count…) materializes the whole collection — ~11.5k cards sorted per binder,
 * ~100 ms on a desktop and 4× that on a phone (E276). The store arrays are
 * immutable (Zustand replaces the reference on every mutation), so a call with
 * the same `cards` / `defs` references and the same option values is the same
 * answer; re-mounting a page, or two surfaces asking in the same render, now
 * recomputes nothing. Results are treated as read-only by every caller.
 */
import { getCurrency } from '@/lib/collection/currency';
import {
  materializeBinders as compute,
  routeBinders as route,
  type MaterializeOptions,
  type RoutedBinder,
} from '@spellcontrol/binder-routing';

export type { MaterializeOptions, RoutedBinder } from '@spellcontrol/binder-routing';

type Args = Parameters<typeof compute>;
type Result = ReturnType<typeof compute>;
interface Entry {
  cards: Args[0];
  defs: Args[1];
  opts: MaterializeOptions;
  result: Result;
}

const OPTION_KEYS: (keyof MaterializeOptions)[] = [
  'search',
  'uncategorizedSorts',
  'allocatedCopyIds',
  'setMap',
  'qtyByPrintingKey',
  'currency',
];
/** Most-recent-first; a handful covers every surface mounted at once. */
const recent: Entry[] = [];
const LIMIT = 4;

// Only a binder with `hideDeckAllocated === false` reads the allocated ids.
// Without one they change nothing, so they stay out of the key: every deck
// edit rebuilds the allocation map, and each one re-laid the whole collection
// out for an identical answer (E1049).
const readsAllocations = (defs: Args[1]) => defs.some((d) => d.hideDeckAllocated === false);

export function materializeBinders(cards: Args[0], defs: Args[1], given: Args[2]): Result {
  // Every screen's cards are priced in the display currency (`applyPrices`).
  const priced = { currency: getCurrency(), ...given };
  const opts = readsAllocations(defs) ? priced : { ...priced, allocatedCopyIds: undefined };
  const hit = recent.find(
    (e) => e.cards === cards && e.defs === defs && OPTION_KEYS.every((k) => e.opts[k] === opts[k])
  );
  if (hit) return hit.result;
  const result = compute(cards, defs, opts);
  recent.unshift({ cards, defs, opts: { ...opts }, result });
  if (recent.length > LIMIT) recent.length = LIMIT;
  return result;
}

interface Route {
  cards: Args[0];
  defs: Args[1];
  allocated: MaterializeOptions['allocatedCopyIds'];
  result: RoutedBinder[];
}
const recentRoutes: Route[] = [];

/**
 * `routeBinders`, memoized the same way. A full layout already held for the same
 * inputs answers it too (sorts, pages and the set map never move a card between
 * binders), so arriving from a binder page routes nothing.
 */
export function routeBinders(
  cards: Args[0],
  defs: Args[1],
  given?: ReadonlySet<string>
): RoutedBinder[] {
  const allocated = readsAllocations(defs) ? given : undefined;
  const same = (e: { cards: Args[0]; defs: Args[1] }) => e.cards === cards && e.defs === defs;
  const hit = recentRoutes.find((e) => same(e) && e.allocated === allocated);
  if (hit) return hit.result;
  const laidOut = recent.find(
    (e) =>
      same(e) && e.opts.allocatedCopyIds === allocated && !e.opts.search && !e.opts.qtyByPrintingKey
  );
  const result = laidOut
    ? laidOut.result.binders.map((b) => ({ def: b.def, cards: b.sections.flatMap((s) => s.cards) }))
    : route(cards, defs, allocated);
  recentRoutes.unshift({ cards, defs, allocated, result });
  if (recentRoutes.length > LIMIT) recentRoutes.length = LIMIT;
  return result;
}

export const __testing = { recent, recentRoutes };
