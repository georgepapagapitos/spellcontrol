import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  measureElement,
  type VirtualItem,
  type Virtualizer,
  type VirtualizerOptions,
} from '@tanstack/react-virtual';

/**
 * Row heights a virtualized list had measured, kept per history entry and list
 * order. Without them a list you come Back to is laid out from estimates again,
 * so the restored scroll offset points at different rows (E1198): 4,000 px
 * further down the collection at 320px with large text.
 *
 * A remembered height can be wrong: the rows were edited while the list was
 * away, or the text size changed while it was on screen. The virtualizer
 * corrects the scroll position when a row's first measurement differs from its
 * estimate, but not when a measured height changes while you scroll up, so
 * stale heights made the rows jump. So a remembered height that proves wrong is
 * forgotten just before the virtualizer takes the new one, which makes that a
 * first measurement again. The row count, viewport width, text size and type
 * set are checked too, so heights known to be for another layout are not used.
 *
 * Do not reach for `shouldAdjustScrollPositionOnItemSizeChange` instead: while
 * it is set, the virtualizer walks the whole list for every row that changes.
 *
 * Spread `useMeasuredRows` into the virtualizer's options and hand the
 * virtualizer to `useKeepMeasurements`.
 */
type Sizes = Array<[key: VirtualItem['key'], size: number]>;
type Seeded = Partial<
  Pick<VirtualizerOptions<HTMLElement, Element>, 'initialMeasurementsCache' | 'measureElement'>
>;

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

function seeded(sizes: Sizes): Seeded {
  // Remembered rows that no measurement has confirmed or replaced yet.
  const unchecked = new Set(sizes.map(([key]) => key));
  return {
    // The virtualizer reads only key and size from a seed; it lays rows out itself.
    initialMeasurementsCache: sizes.map(([key, size]) => ({
      key,
      size,
      index: Number(key),
      start: 0,
      end: size,
      lane: 0,
    })),
    measureElement: (element, entry, list) => {
      const size = measureElement(element, entry, list);
      const key = list.options.getItemKey(list.indexFromElement(element));
      if (!unchecked.has(key)) return size;
      // Without an entry the answer is only the remembered height read back.
      const wrong = size !== list.itemSizeCache.get(key);
      if (wrong) list.itemSizeCache.delete(key);
      if (wrong || entry) unchecked.delete(key);
      return size;
    },
  };
}

/** Read once, on mount: the only time the virtualizer takes a seed. */
export function useMeasuredRows(id: string, count: number): Seeded {
  const [options] = useState(() => {
    const entry = saved.get(id);
    return entry && entry.layout === layoutOf(count) ? seeded(entry.sizes) : {};
  });
  return options;
}

export function useKeepMeasurements(
  virtualizer: Virtualizer<HTMLElement, Element>,
  id: string,
  count: number
): void {
  const latest = useRef({ virtualizer, id, count });
  useLayoutEffect(() => {
    latest.current = { virtualizer, id, count };
  });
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
