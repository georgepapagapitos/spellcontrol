import { useCallback, useEffect, useRef, useState, type AnimationEvent } from 'react';
import type { Change } from '@/lib/coach/deck-change';

/**
 * A Coach row's leave: animate, THEN apply. The persisted analyses don't
 * recompute synchronously, and a cut mutates the store synchronously, so "apply
 * first, animate the survivor" either snaps the row back (adds) or never shows
 * the animation at all (cuts). Instead, clicking Apply marks the row leaving and
 * parks the Change; the apply fires on animationend (or at once under reduced
 * motion / on unmount, so a mid-animation tab switch can't lose the click).
 * After the apply the id sits in `departedIds` to bridge any async gap before
 * the deck update drops the row from the data; the feed prunes departed ids
 * once the data no longer holds them, so an UNDONE apply brings its row back.
 * An apply that resolves false changed nothing, so its row comes straight back.
 */
export function useRowLeave(onApply: (change: Change) => void | Promise<boolean | void>) {
  const [leavingIds, setLeavingIds] = useState<Set<string>>(new Set());
  const [departedIds, setDepartedIds] = useState<Set<string>>(new Set());
  const pendingApplyRef = useRef(new Map<string, Change>());
  const onApplyRef = useRef(onApply);
  useEffect(() => {
    onApplyRef.current = onApply;
  }, [onApply]);

  const prefersReducedMotion = useCallback(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
    []
  );

  const handleApplyWithLeave = useCallback(
    (change: Change) => {
      if (prefersReducedMotion()) {
        void onApplyRef.current(change);
        return;
      }
      pendingApplyRef.current.set(change.id, change);
      setLeavingIds((prev) => new Set([...prev, change.id]));
    },
    [prefersReducedMotion]
  );

  const handleLeavingAnimationEnd = useCallback((id: string, e: AnimationEvent) => {
    if (e.animationName !== 'coach-row-leave') return;
    const change = pendingApplyRef.current.get(id);
    pendingApplyRef.current.delete(id);
    const applied = change ? Promise.resolve(onApplyRef.current(change)) : undefined;
    setLeavingIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    // Hide the row while the (possibly async) apply propagates to the deck.
    setDepartedIds((prev) => new Set([...prev, id]));
    void applied?.then((landed) => {
      if (landed !== false) return;
      setDepartedIds((prev) => new Set([...prev].filter((x) => x !== id)));
    });
  }, []);

  // A mid-animation unmount must not swallow the click: flush pending applies.
  useEffect(
    () => () => {
      for (const change of pendingApplyRef.current.values()) void onApplyRef.current(change);
      pendingApplyRef.current.clear();
    },
    []
  );

  return {
    leavingIds,
    departedIds,
    setDepartedIds,
    handleApplyWithLeave,
    handleLeavingAnimationEnd,
  };
}
