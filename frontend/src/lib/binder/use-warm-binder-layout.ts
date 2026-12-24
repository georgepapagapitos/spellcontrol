import { useEffect, useRef } from 'react';
import { materializeBinders } from './materialize';
import type { BinderLayoutInputs } from './use-binder-layout-inputs';

/** How long the inputs must sit still first, so it never lands on a load or a
 *  save that is still moving them. */
export const WARM_QUIET_MS = 1000;

/**
 * Lays the binders out once per mount (once more if the set map only arrives
 * afterwards), when the browser is idle, so the Binders
 * index finds the answer already memoized instead of working it out in its own
 * render (E1209). Collection only routes, which the index can't use.
 *
 * ⚠️ The arguments must stay exactly the ones `BindersIndexPage` passes: the
 * memo is keyed on their identity.
 */
export function useWarmBinderLayout(
  { cards, binders, allocatedCopyIds, setMap, settled }: BinderLayoutInputs,
  quiet: boolean
): void {
  // Whether the layout warmed had the set map; null until one is.
  const warmed = useRef<'with-sets' | 'without-sets' | null>(null);
  useEffect(() => {
    if (warmed.current === 'with-sets' || (warmed.current && !setMap)) return;
    if (!quiet || !settled) return;
    if (cards.length === 0 || binders.length === 0) return;
    let idle: number | undefined;
    const warm = () => {
      warmed.current = setMap ? 'with-sets' : 'without-sets';
      materializeBinders(cards, binders, { search: '', allocatedCopyIds, setMap });
    };
    const wait = window.setTimeout(() => {
      // Safari has no requestIdleCallback: the quiet spell is the gap there.
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(warm);
      } else {
        warm();
      }
    }, WARM_QUIET_MS);
    return () => {
      window.clearTimeout(wait);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, [cards, binders, allocatedCopyIds, setMap, settled, quiet]);
}
