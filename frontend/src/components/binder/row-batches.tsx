/**
 * Mounts a long list a batch at a time, so no single task builds thousands of
 * rows (E1198). Unlike windowing, every row does end up in the page, so find in
 * page, the keyboard and screen readers reach all of them.
 */
import { memo, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

const FIRST_BATCH = 40;
const BATCH = 100;

interface Ramp {
  subscribe: (listener: () => void) => () => void;
  /** Rows before this index are mounted. */
  limit: () => number;
  grow: () => void;
}

function createRamp(): Ramp {
  let limit = FIRST_BATCH;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    limit: () => limit,
    grow() {
      limit += BATCH;
      listeners.forEach((listener) => listener());
    },
  };
}

/** One ramp for a list of `total` rows, one batch per task until all are in. */
export function useRowRamp(total: number): Ramp {
  const [ramp] = useState(createRamp);
  useEffect(() => {
    let timer = 0;
    const step = () => {
      if (ramp.limit() >= total) return;
      ramp.grow();
      timer = window.setTimeout(step, 0);
    };
    timer = window.setTimeout(step, 0);
    return () => window.clearTimeout(timer);
  }, [ramp, total]);
  return ramp;
}

interface BatchProps<T> {
  ramp: Ramp;
  rows: T[];
  from: number;
  /** Rows in the list before `rows[0]`. */
  offset: number;
  renderRow: (row: T, index: number) => ReactNode;
}

// Memoized, and told only whether its turn has come: a batch already mounted
// is not rendered again when the next one arrives.
function Batch<T>({ ramp, rows, from, offset, renderRow }: BatchProps<T>) {
  const due = useSyncExternalStore(ramp.subscribe, () => ramp.limit() > offset + from);
  if (!due) return null;
  return rows.slice(from, from + BATCH).map((row, i) => renderRow(row, from + i));
}
const MemoBatch = memo(Batch) as typeof Batch;

/** `rows.map(renderRow)`, mounted as the ramp reaches them. */
export function RowBatches<T>(props: Omit<BatchProps<T>, 'from'>) {
  const batches = [];
  for (let from = 0; from < props.rows.length; from += BATCH) {
    batches.push(<MemoBatch<T> key={from} from={from} {...props} />);
  }
  return batches;
}
