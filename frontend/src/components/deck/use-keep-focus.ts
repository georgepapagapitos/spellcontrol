import { useCallback, useEffect, useRef, type RefObject } from 'react';

/** How long after a key press the feed may still be re-building around it. */
const WINDOW_MS = 10_000;

/**
 * Keeps a keyboard user's place after they apply a row. The row's neighbor gets
 * focus at once, but an apply can swap the whole feed for its skeleton while the
 * deck is read again, which drops focus to the page. When the rows are back,
 * focus returns to that neighbor (else the first row of its section). Only ever
 * from the page body: focus the user moved somewhere is left alone.
 */
export function useKeepFocus(rootRef: RefObject<HTMLElement | null>) {
  const wanted = useRef<{ id: string; section: string; until: number } | null>(null);

  useEffect(() => {
    const want = wanted.current;
    const root = rootRef.current;
    if (!want || !root || document.activeElement !== document.body) return;
    if (Date.now() > want.until) {
      wanted.current = null;
      return;
    }
    const row =
      [...root.querySelectorAll<HTMLElement>('.coach-row')].find(
        (el) => el.dataset.changeId === want.id
      ) ?? root.querySelector(`[data-coach-focus="${want.section}"] .coach-row`);
    row?.querySelector<HTMLElement>('.coach-row-name button')?.focus({ preventScroll: true });
  });

  return useCallback((row: HTMLElement) => {
    row.querySelector<HTMLElement>('.coach-row-name button')?.focus({ preventScroll: true });
    wanted.current = {
      id: row.dataset.changeId ?? '',
      section: row.closest<HTMLElement>('[data-coach-focus]')?.dataset.coachFocus ?? '',
      until: Date.now() + WINDOW_MS,
    };
  }, []);
}
