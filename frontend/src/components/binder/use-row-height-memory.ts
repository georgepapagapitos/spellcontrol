import { useLayoutEffect, useRef } from 'react';

/** Content height of each row, by list and width and text size, for this visit. */
const memory = new Map<string, number[]>();
/** Rows measured to guess the others' height. */
const SAMPLE = 48;
const QTY = ".collection-list-qty[aria-hidden='false']";

const rowsIn = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>('.collection-list-row'),
];

/** Every row's content height, fractions kept: rounding adds up over thousands. */
function contentHeights(rows: HTMLElement[]): number[] {
  if (rows.length === 0) return [];
  const box = getComputedStyle(rows[0]);
  const edges = [box.paddingTop, box.paddingBottom, box.borderTopWidth, box.borderBottomWidth]
    .map((value) => parseFloat(value) || 0)
    .reduce((sum, value) => sum + value, 0);
  return rows.map((row) => Math.max(0, row.getBoundingClientRect().height - edges));
}

const keyOf = (root: HTMLElement) =>
  `${root.dataset.heightKey}|${root.clientWidth}|${getComputedStyle(document.documentElement).fontSize}`;

/**
 * Lays out a spread of rows and sizes the unrendered ones by their average, per
 * kind (with or without a stacked quantity). Phone rows wrap differently at
 * every width and text size, which no size written in CSS can follow.
 */
function guessFromSample(root: HTMLElement, rows: HTMLElement[]): void {
  const step = Math.max(1, Math.floor(rows.length / SAMPLE));
  const sample = rows.filter((_, i) => i % step === 0);
  sample.forEach((row) => (row.style.contentVisibility = 'visible'));
  const heights = contentHeights(sample);
  sample.forEach((row) => (row.style.contentVisibility = ''));
  for (const [name, stacked] of [
    ['--binder-row-one', false],
    ['--binder-row-qty', true],
  ] as const) {
    const of = heights.filter((h, i) => h > 0 && !!sample[i].querySelector(QTY) === stacked);
    if (of.length > 0) {
      root.style.setProperty(name, `${of.reduce((a, b) => a + b, 0) / of.length}px`);
    }
  }
}

/**
 * Rows off screen are not laid out (`content-visibility`), so a list mounted
 * again is sized from guesses, and the scroll position saved against the old
 * list lands on a different card (E1198). This records the heights as the list
 * goes away and hands them back to the next one, before scroll is restored. A
 * list not seen before guesses from a sample of its own rows, again whenever
 * `layout` changes: list and compact rows are different sizes.
 *
 * The key is read off `data-height-key` on the root, so what is recorded always
 * names the rows actually there.
 */
export function useRowHeightMemory(layout: string) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let stale = false;
    const rows = rowsIn(root);
    const kept = memory.get(keyOf(root));
    rows.forEach((row) => (row.style.containIntrinsicBlockSize = ''));
    if (kept?.length === rows.length) {
      rows.forEach((row, i) => (row.style.containIntrinsicBlockSize = `auto ${kept[i]}px`));
    } else {
      guessFromSample(root, rows);
      // Rows wrap differently once the web fonts arrive; guess again then.
      if (document.fonts?.status === 'loading') {
        void document.fonts.ready.then(() => !stale && guessFromSample(root, rowsIn(root)));
      }
    }
    return () => {
      stale = true;
    };
  }, [layout]);

  // Only on the way out, while the rows are still the ones the key names.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    return () => {
      const leaving = rowsIn(root);
      if (leaving.length > 0) memory.set(keyOf(root), contentHeights(leaving));
    };
  }, []);

  return ref;
}
