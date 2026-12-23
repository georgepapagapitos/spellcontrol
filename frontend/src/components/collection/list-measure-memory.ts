import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import type { VirtualItem } from '@tanstack/react-virtual';

/**
 * Row heights a virtualized list had measured, kept per history entry and list
 * order. Without them a list you come Back to is laid out from estimates again,
 * so the restored scroll offset points at different rows (E1198): 4,000 rows
 * further down the collection at 320px with large text.
 *
 * Seed the virtualizer's `initialMeasurementsCache` with `measuredRows(id)` and
 * hand the virtualizer to `useKeepMeasurements`, which saves on unmount.
 */
const saved = new Map<string, VirtualItem[]>();

export const measuredRows = (id: string): VirtualItem[] | undefined => saved.get(id);

export function useMeasureId(order: string): string {
  return `${useLocation().key}|${order}`;
}

export function useKeepMeasurements(
  virtualizer: { takeSnapshot?: () => VirtualItem[] },
  id: string
): void {
  const latest = useRef({ virtualizer, id });
  useLayoutEffect(() => {
    latest.current = { virtualizer, id };
  });
  useLayoutEffect(
    () => () => {
      const measured = latest.current.virtualizer.takeSnapshot?.();
      if (measured?.length) saved.set(latest.current.id, measured);
    },
    []
  );
}
