import { useLayoutEffect, useRef } from 'react';

/** Content height of each row, by list and width and text size, for this visit. */
const memory = new Map<string, number[]>();

/**
 * Rows off screen are not laid out (`content-visibility`), so a list mounted
 * again is sized from guesses, and the scroll position saved against the old
 * list lands on a different card (E1198). This records the heights as the list
 * goes away and hands them back to the next one, before scroll is restored.
 *
 * The key is read off `data-height-key` on the root, so what is recorded always
 * names the rows actually there.
 */
export function useRowHeightMemory() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const rows = () => root.querySelectorAll<HTMLElement>('.collection-list-row');
    const key = () =>
      `${root.dataset.heightKey}|${root.clientWidth}|${getComputedStyle(document.documentElement).fontSize}`;

    const kept = memory.get(key());
    const now = rows();
    if (kept?.length === now.length) {
      now.forEach((row, i) => (row.style.containIntrinsicBlockSize = `auto ${kept[i]}px`));
    }

    return () => {
      const leaving = rows();
      if (leaving.length === 0) return;
      const box = getComputedStyle(leaving[0]);
      const edges = [
        box.paddingTop,
        box.paddingBottom,
        box.borderTopWidth,
        box.borderBottomWidth,
      ].reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
      memory.set(
        key(),
        Array.from(leaving, (row) => row.offsetHeight - edges)
      );
    };
  }, []);
  return ref;
}
