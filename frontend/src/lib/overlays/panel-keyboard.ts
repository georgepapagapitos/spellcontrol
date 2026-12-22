import { isTextInput } from '@/lib/util/keyboard';

/** How long after a field blurs the keyboard may still be scrolling the page. */
const KEYBOARD_SETTLE_MS = 1000;
/** A scroll this soon after a wheel or a drag is the user's. */
const USER_SCROLL_MS = 500;
/** A finger that moves less than this is a tap, not a drag (px). */
const DRAG_SLOP = 10;
/** Gap between a panel and the edge of what the keyboard leaves visible (px). */
const EDGE = 8;

/**
 * The band the keyboard leaves visible, in `getBoundingClientRect` coordinates.
 * The spec measures rects from the layout viewport; iOS Safari measures them
 * from the visual one while its keyboard is up. A fixed probe's own top says
 * which, so the sum below is right in both.
 */
function visibleBand(vv: VisualViewport): { top: number; bottom: number } {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;visibility:hidden';
  document.body.appendChild(probe);
  const top = probe.getBoundingClientRect().top + vv.offsetTop;
  probe.remove();
  return { top, bottom: top + vv.height };
}

/** Where a panel at `rect` has to move, and how tall it may be, to sit in `band`. */
export function fitToBand(
  rect: { top: number; bottom: number },
  band: { top: number; bottom: number }
): { shift: number; maxHeight: number | null } {
  const top = band.top + EDGE;
  const bottom = band.bottom - EDGE;
  const tooTall = rect.bottom - rect.top > bottom - top;
  let shift = Math.min(0, bottom - rect.bottom);
  if (rect.top + shift < top || tooTall) shift = top - rect.top;
  return { shift, maxHeight: tooTall ? bottom - top : null };
}

/**
 * What an anchored panel with a text field needs while the on-screen keyboard is
 * up. It tells a scroll the keyboard made from one the user made (iOS scrolls
 * the document about a second after a field is tapped, so the panel closed as
 * soon as it was touched), and it keeps the panel inside what the keyboard
 * leaves visible: the panel was placed once, before there was a keyboard.
 *
 * Touch devices only: a mouse has no keyboard to scroll for it.
 */
export function watchPanelKeyboard(
  panel: () => HTMLElement | null,
  isInside: (node: Node) => boolean
): {
  madeThisScroll: () => boolean;
  stop: () => void;
} {
  if (!window.matchMedia?.('(pointer: coarse)').matches) {
    return { madeThisScroll: () => false, stop: () => {} };
  }

  const isOwnField = (node: EventTarget | null): boolean =>
    node instanceof Element && isTextInput(node) && isInside(node);
  let leftFieldAt = -Infinity;
  let userScrolledAt = -Infinity;
  let touchY = 0;

  let fitted: { el: HTMLElement; maxHeight: string; overflowY: string } | null = null;
  const unfit = () => {
    if (!fitted) return;
    const { el, maxHeight, overflowY } = fitted;
    el.style.translate = '';
    el.style.maxHeight = maxHeight;
    el.style.overflowY = overflowY;
    fitted = null;
  };
  const fit = () => {
    unfit();
    const el = panel();
    const vv = window.visualViewport;
    if (!el || !vv || vv.scale > 1.01 || !isOwnField(document.activeElement)) return;
    const { shift, maxHeight } = fitToBand(el.getBoundingClientRect(), visibleBand(vv));
    if (!shift && maxHeight === null) return;
    fitted = { el, maxHeight: el.style.maxHeight, overflowY: el.style.overflowY };
    // `translate`, not `top`: the owner keeps writing its own coordinates.
    el.style.translate = `0 ${Math.round(shift)}px`;
    if (maxHeight === null) return;
    el.style.maxHeight = `${Math.floor(maxHeight)}px`;
    el.style.overflowY = 'auto';
  };
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);

  const listeners: [string, (e: Event) => void][] = [
    ['focusin', fit],
    [
      'focusout',
      (e) => {
        if (isOwnField(e.target)) leftFieldAt = performance.now();
      },
    ],
    [
      'wheel',
      () => {
        userScrolledAt = performance.now();
      },
    ],
    [
      'touchstart',
      (e) => {
        touchY = (e as TouchEvent).touches[0]?.clientY ?? 0;
      },
    ],
    [
      'touchmove',
      (e) => {
        const y = (e as TouchEvent).touches[0]?.clientY ?? touchY;
        if (Math.abs(y - touchY) > DRAG_SLOP) userScrolledAt = performance.now();
      },
    ],
  ];
  const options = { capture: true, passive: true };
  for (const [type, fn] of listeners) document.addEventListener(type, fn, options);

  return {
    madeThisScroll: () => {
      const now = performance.now();
      const keyboardInPlay =
        isOwnField(document.activeElement) || now - leftFieldAt < KEYBOARD_SETTLE_MS;
      return keyboardInPlay && now - userScrolledAt > USER_SCROLL_MS;
    },
    stop: () => {
      for (const [type, fn] of listeners) document.removeEventListener(type, fn, options);
      window.visualViewport?.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('scroll', fit);
      unfit();
    },
  };
}
