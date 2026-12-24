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

/** What is being shown: written from effects, read during render. */
class Shown<T> {
  private value: T;
  constructor(value: T) {
    this.value = value;
  }
  get(): T {
    return this.value;
  }
  set(value: T): void {
    this.value = value;
  }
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
  // A mutable object, not a state value: catching up on a value this render
  // already returned must not cost another render. Only a flush that changes
  // what is shown asks for one.
  const [shown] = useState(() => new Shown(value));
  const [, repaint] = useState(0);
  const now = immediate(shown.get()) ? value : shown.get();

  const latest = useRef(value);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = value;
    if (now === value) {
      shown.set(value);
      return;
    }
    if (cancel.current) return;
    cancel.current = afterPaint(() => {
      cancel.current = null;
      if (shown.get() === latest.current) return;
      shown.set(latest.current);
      repaint((n) => n + 1);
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
