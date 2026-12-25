/**
 * Work too long for one frame, run from a generator in short slices: the page
 * answers taps in between, and a newer job drops the one before it.
 */
import { useEffect, useMemo, useState } from 'react';

/** How long a slice runs before it lets the page paint. */
export const SLICE_MS = 30;
/** Steps a slice always takes, so short work never waits for a timer. */
export const MIN_STEPS = 8;

function advance<T>(steps: Generator<void, T>): IteratorResult<void, T> {
  const started = performance.now();
  for (let taken = 1; ; taken++) {
    const next = steps.next();
    if (next.done || (taken >= MIN_STEPS && performance.now() - started >= SLICE_MS)) return next;
  }
}

/**
 * The result of `start()`'s generator. Its first slice runs with the render
 * that asked, so short work lands with the change behind it. While longer work
 * runs, `pending` is true and `value` is the last one finished (absent for the
 * first). Pass the same `start` for the same work; null asks for none.
 */
export function useStepped<T>(start: (() => Generator<void, T>) | null): {
  value: T | undefined;
  pending: boolean;
} {
  const run = useMemo(() => {
    if (!start) return null;
    const steps = start();
    return { steps, first: advance(steps) };
  }, [start]);
  const [later, setLater] = useState<{ of: unknown; value?: T; error?: unknown } | null>(null);
  useEffect(() => {
    if (!run || run.first.done) return;
    let timer = window.setTimeout(function step() {
      try {
        const next = advance(run.steps);
        if (next.done) setLater({ of: run, value: next.value });
        else timer = window.setTimeout(step, 0);
      } catch (error) {
        setLater({ of: run, error });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [run]);
  // Thrown in render, where an error boundary can see it.
  if (later && later.of === run && 'error' in later) throw later.error;

  const value = !run
    ? undefined
    : run.first.done
      ? run.first.value
      : later?.of === run
        ? later.value
        : undefined;
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) setLast(() => value);
  const pending = !!run && value === undefined;
  return { value: pending ? last : value, pending };
}
