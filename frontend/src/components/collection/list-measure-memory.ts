import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';

/**
 * Row heights a virtualized list had measured, kept per history entry and list
 * order. Without them a list you come Back to is laid out from estimates again,
 * so the restored scroll offset points at different rows (E1198): 4,000 px
 * further down the collection at 320px with large text.
 *
 * A remembered height can be wrong: the rows were edited while the list was
 * away, or the text size changed while it was on screen. The virtualizer
 * corrects the scroll position when an estimate turns out wrong, but not when a
 * measured height changes while you scroll up, so stale heights made the rows
 * jump. So until a remembered row has been measured again, it is corrected the
 * way an estimate is, whatever made it stale. The row count, viewport width,
 * text size and type set are checked too, so heights known to be for another
 * layout are not used at all.
 *
 * Call `useMeasuredRows` for the virtualizer's `initialMeasurementsCache`, then
 * hand the virtualizer and those rows to `useKeepMeasurements`.
 */
type Sizes = Array<[key: VirtualItem['key'], size: number]>;

const saved = new Map<string, { layout: string; sizes: Sizes }>();

// ponytail: only the last 8 lists left are remembered (each holds one pair per
// row it measured); raise it if Back further than that should still match.
const KEPT = 8;

const layoutOf = (count: number) => {
  const root = document.documentElement;
  return `${count}|${window.innerWidth}|${getComputedStyle(root).fontSize}|${root.dataset.typeset}`;
};

export function useMeasureId(order: string): string {
  return `${useLocation().key}|${order}`;
}

/** Read once, on mount: the only time the virtualizer takes a seed. */
export function useMeasuredRows(id: string, count: number): VirtualItem[] | undefined {
  const [rows] = useState(() => {
    const entry = saved.get(id);
    if (!entry || entry.layout !== layoutOf(count)) return undefined;
    // The virtualizer reads only key and size from a seed; it lays rows out itself.
    return entry.sizes.map(([key, size]) => ({
      key,
      size,
      index: Number(key),
      start: 0,
      end: size,
      lane: 0,
    }));
  });
  return rows;
}

export function useKeepMeasurements(
  virtualizer: Virtualizer<HTMLElement, Element>,
  id: string,
  count: number,
  seed: VirtualItem[] | undefined
): void {
  // Seeded rows that have not been measured on this visit.
  const [unchecked] = useState(() => new Set(seed?.map((row) => row.key)));
  const latest = useRef({ virtualizer, id, count });
  useLayoutEffect(() => {
    latest.current = { virtualizer, id, count };
  });
  // In an effect is early enough: the rows that attach before it do so at the
  // top of the list, and the restored offset is set after it.
  useLayoutEffect(() => {
    if (!seed) return;
    latest.current.virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (row, _delta, list) => {
      const offset = list.scrollOffset ?? 0;
      // The virtualizer's own rule, with a seeded row counted as unmeasured.
      return unchecked.delete(row.key) || !list.itemSizeCache.has(row.key)
        ? row.start < offset
        : row.start + row.size <= offset && list.scrollDirection !== 'backward';
    };
  }, [seed, unchecked]);
  useLayoutEffect(
    () => () => {
      const { virtualizer, id, count } = latest.current;
      // The measured rows only: `takeSnapshot` would build every row to find them.
      // Optional: tests that stand in for the virtualizer have no size cache.
      if (!count || !virtualizer.itemSizeCache?.size) return;
      saved.delete(id); // re-inserted below, so the first key is the oldest
      saved.set(id, { layout: layoutOf(count), sizes: [...virtualizer.itemSizeCache] });
      if (saved.size > KEPT) saved.delete(saved.keys().next().value!);
    },
    []
  );
}
