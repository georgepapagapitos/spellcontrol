import { onSettleLayout } from '@/lib/util/settle-layout';

/**
 * The "more symbols" cue for a mana cost cut at its cell (board E1169).
 *
 * A row's cost cell (`.mana-cost-row` in CardRow.css) is one line tall and
 * its symbols wrap: the ones that don't fit move to a hidden second line.
 * Dropping whole symbols keeps every visible pip honest, but nothing said
 * symbols were gone: Progenitus read as 4 of its 10, and "Fire // Ice" as
 * "1R". This marks such a cell `.is-clipped` and puts the ellipsis right
 * after the last symbol still on the line (`--cost-cue-x`); a cost that fits
 * is never touched, so it lays out exactly as before.
 *
 * One ResizeObserver serves every cell, and it runs before paint, so the cue
 * is in the first frame a row is drawn in (no layout shift). Each callback
 * reads and writes in batches: one layout for the whole set of changed cells,
 * not one per cell.
 */

const CLIPPED = 'is-clipped';
const CUE_X = '--cost-cue-x';

/** The symbols and separators of a cost, in reading order. */
function leaves(cell: Element): HTMLElement[] {
  return [...cell.querySelectorAll<HTMLElement>('.ms, .mana-cost-sep')];
}

/**
 * Whether the cell hides part of its cost: its last symbol wrapped below its
 * first. Read with the cue's room taken off (no `.is-clipped`), so a cell
 * that has since grown enough to hold its cost is seen to fit.
 */
export function costIsClipped(cell: Element): boolean {
  const all = leaves(cell);
  if (all.length < 2) return false;
  const first = all[0].getBoundingClientRect();
  const last = all[all.length - 1].getBoundingClientRect();
  return last.top >= first.bottom;
}

/**
 * Where the cue goes: the end of the last symbol still on the first line,
 * measured from the cell's inline-start edge (its left, or its right in a
 * right-to-left cell), as the cue's `inset-inline-start` reads it.
 */
export function cueOffset(cell: Element): number {
  const all = leaves(cell);
  if (all.length === 0) return 0;
  const box = cell.getBoundingClientRect();
  const rtl = getComputedStyle(cell).direction === 'rtl';
  const line = all[0].getBoundingClientRect().bottom;
  let end = 0;
  for (const leaf of all) {
    const r = leaf.getBoundingClientRect();
    if (r.top >= line) continue;
    const reach = rtl ? box.right - r.left : r.right - box.left;
    if (reach <= box.width + 0.5) end = Math.max(end, reach);
  }
  return end;
}

/** Measure a batch of cells and set or clear their cue. */
export function updateCostClip(cells: readonly HTMLElement[]): void {
  // Writes, then reads, then writes: each phase costs at most one layout.
  for (const cell of cells) cell.classList.remove(CLIPPED);
  const clipped = cells.filter(costIsClipped);
  const fits = new Set(cells);
  for (const cell of clipped) fits.delete(cell);
  for (const cell of fits) cell.style.removeProperty(CUE_X);
  for (const cell of clipped) cell.classList.add(CLIPPED);
  const offsets = clipped.map(cueOffset);
  clipped.forEach((cell, i) => cell.style.setProperty(CUE_X, `${offsets[i]}px`));
}

let observer: ResizeObserver | null = null;
/** Cells observed but not yet measured. */
const pending = new Set<HTMLElement>();
/** Cells `settleCostClip` measured, so the observer's first report is skipped. */
const settled = new WeakSet<Element>();

function shared(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null;
  observer ??= new ResizeObserver((entries) => {
    const cells = entries.map((e) => e.target as HTMLElement).filter((c) => !settled.delete(c));
    cells.forEach((cell) => pending.delete(cell));
    updateCostClip(cells);
  });
  return observer;
}

/**
 * Ref callback for a cost cell: watch it while it's mounted. `observe` always
 * reports a cell once, so a new cell (or a new cost in a reused one) is
 * measured before its first paint.
 */
export function observeCostClip(cell: HTMLElement | null): (() => void) | undefined {
  const ro = shared();
  if (!cell || !ro) return undefined;
  pending.add(cell);
  ro.observe(cell, { box: 'border-box' });
  return () => {
    pending.delete(cell);
    ro.unobserve(cell);
  };
}

/**
 * Measure the cells still waiting for their first report, now. The cue takes
 * room, which can wrap the line beside it and make a row taller, so a list is
 * not its final height until this has run. Scroll restore calls it first: the
 * observer reports after that, and on a phone 1,100 rows then grew under a
 * position that had already been restored (E1198).
 */
export function settleCostClip(): void {
  if (pending.size === 0) return;
  const cells = [...pending];
  pending.clear();
  cells.forEach((cell) => settled.add(cell));
  updateCostClip(cells);
}

onSettleLayout(settleCostClip);
