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
 * Publishes the lane on the banners as `--pt-lane-l`, `--pt-lane-r` and
 * `--pt-stacks-b`; playtest.css keeps the banners clear of both stacks with
 * them. The stacks are text: at 200% text the life panel is 218px wide and
 * the hint ran under it, and under the menu stack's turn chip, in every
 * landscape and tablet layout (E1167). A fixed offset can't follow them.
 */
export function useBannerLane(bannersRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const banners = bannersRef.current;
    const table = banners?.parentElement;
    if (!banners || !table || typeof ResizeObserver === 'undefined') return;
    const start = () => table.querySelector<HTMLElement>(':scope > .playtest-trackers--corner');
    const end = () => table.querySelector<HTMLElement>(':scope > .playtest-corner--tr');
    const publish = () => {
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
    const watch = () => {
      ro.disconnect();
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
      for (const p of ['--pt-lane-l', '--pt-lane-r', '--pt-stacks-b'])
        banners.style.removeProperty(p);
    };
  }, [bannersRef]);
}
