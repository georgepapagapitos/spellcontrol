import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { VirtualItem } from '@tanstack/react-virtual';

/**
 * Row heights a virtualized list had measured, kept per history entry and list
 * order. Without them a list you come Back to is laid out from estimates again,
 * so the restored scroll offset points at different rows (E1198): 4,000 rows
 * further down the collection at 320px with large text.
 *
 * Heights are only right for the layout they were measured in, so they are
 * dropped if the row count, viewport width or text size changed while the list
 * was away: the virtualizer does not correct a remembered height while you
 * scroll up, so stale ones make the rows jump.
 *
 * Seed the virtualizer's `initialMeasurementsCache` with `useMeasuredRows` and
 * hand the virtualizer to `useKeepMeasurements`, which saves on unmount.
 */
const saved = new Map<string, { layout: string; rows: VirtualItem[] }>();

// ponytail: only the last 8 lists left are remembered (each holds one entry per
// row it measured); raise it if Back further than that should still match.
const KEPT = 8;

const layoutOf = (count: number) =>
  `${count}|${window.innerWidth}|${getComputedStyle(document.documentElement).fontSize}`;

export function useMeasureId(order: string): string {
  return `${useLocation().key}|${order}`;
}

/** Read once, on mount: the only time the virtualizer takes a seed. */
export function useMeasuredRows(id: string, count: number): VirtualItem[] | undefined {
  const [rows] = useState(() => {
    const entry = saved.get(id);
    return entry?.layout === layoutOf(count) ? entry.rows : undefined;
  });
  return rows;
}

export function useKeepMeasurements(
  virtualizer: { takeSnapshot?: () => VirtualItem[] },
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
      const rows = virtualizer.takeSnapshot?.();
      if (!rows?.length) return;
      saved.delete(id); // re-inserted below, so the first key is the oldest
      saved.set(id, { layout: layoutOf(count), rows });
      if (saved.size > KEPT) saved.delete(saved.keys().next().value!);
    },
    []
  );
}
