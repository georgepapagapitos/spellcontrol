import { useLayoutEffect, type RefObject } from 'react';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>;

/**
 * Where the table's top banners may stand, measured off the two corner
 * stacks: the life panel at the top start and the menu stack at the top end.
 * `left`/`right` are each stack's far edge from its own side of the table,
 * `bottom` the lower of the two from the table's top. A missing or empty
 * stack is 0.
 */
export function bannerLane(
  table: Box,
  start: Box | null,
  end: Box | null
): { left: number; right: number; bottom: number } {
  const there = (b: Box | null): b is Box => !!b && b.width > 0;
  return {
    left: there(start) ? Math.round(start.right - table.left) : 0,
    right: there(end) ? Math.round(table.right - end.left) : 0,
    bottom: Math.round(
      Math.max(there(start) ? start.bottom - table.top : 0, there(end) ? end.bottom - table.top : 0)
    ),
  };
}

/**
 * Whether the two corner stacks fit side by side on the top row: the life
 * panel's width, the stacks' gap and the menu stack's width as a column,
 * against the span from the life panel's start edge to the menu stack's end
 * edge. Neither edge moves when the stacks stack, and the column width is the
 * one measured before they did, so the answer never flips on its own result.
 */
export function cornersFit(
  start: Box,
  startWidth: number,
  end: Box,
  endColumnWidth: number,
  gap: number
): boolean {
  return start.left + startWidth + gap + endColumnWidth <= end.right + 0.5;
}

/**
 * The life panel's own width, in fractions of a pixel. `scrollWidth` is a
 * whole number, so it only counts where the row runs out of the panel.
 */
function panelWidth(panel: HTMLElement): number {
  const over = panel.scrollWidth - panel.clientWidth;
  return panel.getBoundingClientRect().width + (over > 1 ? over : 0);
}

/** What the running change adds to the life row: its box, margin and gap. */
function deltaCost(el: HTMLElement | null): number {
  if (!el?.parentElement) return 0;
  const gap = parseFloat(getComputedStyle(el.parentElement).columnGap) || 0;
  const margin = parseFloat(getComputedStyle(el).marginLeft) || 0;
  return el.getBoundingClientRect().width + margin + gap;
}

/**
 * Publishes the lane on the banners as `--pt-lane-l`, `--pt-lane-r` and
 * `--pt-stacks-b`; playtest.css keeps the banners clear of both stacks with
 * them. The stacks are text: at 200% text the life panel is 218px wide and
 * the hint ran under it, and under the menu stack's turn chip, in every
 * landscape and tablet layout (E1167). A fixed offset can't follow them.
 *
 * Where the two stacks don't fit side by side (a 320 to 390px phone at 200%
 * text: the life panel is 194px and the menu stack 88px), it marks the table
 * `data-corners="stacked"` and publishes the menu stack's foot as
 * `--pt-end-b`; playtest.css then lays the menu stack out as one row and
 * stands the life panel under it (E1172). Before, the life panel's + ran
 * under the Game menu.
 *
 * The running change (−3) is left out of that decision, or a tap on − could
 * restack the table for a second. It stays in the row wherever the row still
 * fits with it; stacked, or out of room, `data-delta="float"` lifts it onto
 * the panel's top edge. Once it floats it floats until it clears: its text
 * changes width with every tap, and a pill that hopped back into the row and
 * out again shook the panel (E1172).
 */
export function useBannerLane(bannersRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const banners = bannersRef.current;
    const table = banners?.parentElement;
    if (!banners || !table || typeof ResizeObserver === 'undefined') return;
    const start = () => table.querySelector<HTMLElement>(':scope > .playtest-trackers--corner');
    const end = () => table.querySelector<HTMLElement>(':scope > .playtest-corner--tr');
    const setFlag = (name: string, value: string | null) => {
      if (value === null) table.removeAttribute(name);
      else table.setAttribute(name, value);
    };
    let endColumn = 0;
    // The change that has floated. React mounts one element per change, so
    // the next change starts in the row again.
    let floated: HTMLElement | null = null;
    const publish = () => {
      const s = start();
      const e = end();
      const tableBox = table.getBoundingClientRect();
      const sb = s?.getBoundingClientRect();
      const eb = e?.getBoundingClientRect();
      const stacked = table.getAttribute('data-corners') === 'stacked';
      if (eb && !stacked) endColumn = eb.width;
      let stack = false;
      let float = false;
      if (s && sb && e && eb && sb.width > 0 && eb.width > 0) {
        const gap = parseFloat(getComputedStyle(e).columnGap) || 0;
        const delta = s.querySelector<HTMLElement>('.playtest-life-table__delta');
        const inRow = delta !== null && getComputedStyle(delta).position !== 'absolute';
        const cost = deltaCost(delta);
        const width = panelWidth(s);
        const bare = inRow ? width - cost : width;
        stack = !cornersFit(sb, bare, eb, endColumn, gap);
        if (delta && (stack || !cornersFit(sb, bare + cost, eb, endColumn, gap))) floated = delta;
        float = stack || (delta !== null && floated === delta);
      }
      setFlag('data-corners', stack ? 'stacked' : null);
      setFlag('data-delta', float ? 'float' : null);
      if (stack && e) {
        // Read after stacking: the menu stack is a row now.
        const foot = e.getBoundingClientRect().bottom - tableBox.top;
        table.style.setProperty('--pt-end-b', `${Math.round(foot)}px`);
      } else {
        table.style.removeProperty('--pt-end-b');
      }
      // Read again: stacking moved the menu stack.
      const lane = bannerLane(
        table.getBoundingClientRect(),
        start()?.getBoundingClientRect() ?? null,
        end()?.getBoundingClientRect() ?? null
      );
      banners.style.setProperty('--pt-lane-l', `${lane.left}px`);
      banners.style.setProperty('--pt-lane-r', `${lane.right}px`);
      banners.style.setProperty('--pt-stacks-b', `${lane.bottom}px`);
    };
    const ro = new ResizeObserver(publish);
    // A floated change comes, goes and turns from −9 to −10 without resizing
    // the panel, so the ResizeObserver alone would leave the last answer up.
    const deltaMo = new MutationObserver(publish);
    const watch = () => {
      ro.disconnect();
      deltaMo.disconnect();
      const panel = start();
      if (panel) deltaMo.observe(panel, { childList: true, characterData: true, subtree: true });
      ro.observe(table);
      for (const el of [start(), end()]) if (el) ro.observe(el);
    };
    watch();
    publish();
    // A stack can mount or unmount after the banners do.
    const mo = new MutationObserver(() => {
      watch();
      publish();
    });
    mo.observe(table, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      deltaMo.disconnect();
      for (const p of ['--pt-lane-l', '--pt-lane-r', '--pt-stacks-b'])
        banners.style.removeProperty(p);
      setFlag('data-corners', null);
      setFlag('data-delta', null);
      table.style.removeProperty('--pt-end-b');
    };
  }, [bannersRef]);
}
