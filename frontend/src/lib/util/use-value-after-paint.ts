import { useEffect, useRef, useState } from 'react';

/** Runs `run` once the current frame has been painted. A frame callback runs
 *  before its paint, so the work goes in a task queued from inside it. A hidden
 *  tab fires no frames, hence the timer. Returns a cancel. */
function afterPaint(run: () => void): () => void {
  let done = false;
  let task = 0;
  const once = () => {
    if (done) return;
    done = true;
    cancel();
    run();
  };
  const frame = requestAnimationFrame(() => {
    task = window.setTimeout(once, 0);
  });
  const fallback = window.setTimeout(once, 200);
  const cancel = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(task);
    window.clearTimeout(fallback);
  };
  return cancel;
}

/**
 * `value`, one painted frame late, so work derived from it stays out of the
 * render that shows the change. `immediate` gets the value still being shown
 * and returns true when it must not be used: the new one is then returned in
 * this same render.
 *
 * A flush already waiting is never pushed back by a newer value, it just takes
 * the newest, so a run of fast changes can't starve it.
 */
export function useValueAfterPaint<T extends object>(
  value: T,
  immediate: (shown: T) => boolean
): T {
  const [shown, setShown] = useState(value);
  const now = shown !== value && immediate(shown) ? value : shown;

  const latest = useRef(value);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    // `shown` catches up here even when this render already returned `value`,
    // never by setting state during render, which an input with a new identity
    // on every render would turn into a loop.
    latest.current = value;
    if (shown === value || cancel.current) return;
    cancel.current = afterPaint(() => {
      cancel.current = null;
      setShown(latest.current);
    });
  });
  useEffect(
    () => () => {
      cancel.current?.();
      cancel.current = null;
    },
    []
  );
  return now;
}
