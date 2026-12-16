import { prefersReducedMotion } from '@/lib/util/use-list-flip';

/** A vertical span in viewport coordinates. */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * How far to scroll so `card` shows whole inside `view`, the part of the
 * scroller the sticky chrome leaves visible. Positive scrolls down.
 *
 * - Already whole on screen: 0. The strip that was tapped stays under the finger.
 * - Taller than the view: its top goes just under the chrome.
 * - Otherwise its top goes just under the chrome with `lead` px above it (the
 *   previous card's name strip), as much of that as the view has room for.
 */
export function revealDelta(card: Span, view: Span, lead = 0): number {
  // A pixel of slack: boxes land on fractions, and a card flush with the
  // chrome is already whole.
  if (card.top >= view.top - 1 && card.bottom <= view.bottom + 1) return 0;
  const spare = view.bottom - view.top - (card.bottom - card.top);
  return card.top - view.top - Math.max(0, Math.min(lead, spare));
}

export function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * The visible band of `scroller` below any sticky chrome above `el`: a sticky
 * element earlier in the tree (the editor's Deck / Power / Coach tabs) covers
 * the scroller's top edge down to its stuck position plus its height. The
 * scroller's own scroll-padding (room kept clear for the on-screen keyboard,
 * which the browser's focus scroll honors too) trims the band as well.
 */
function visibleSpan(el: HTMLElement, scroller: HTMLElement): Span {
  const isRoot = scroller === document.scrollingElement;
  const box = isRoot ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
  const pad = getComputedStyle(scroller);
  let top = box.top + (parseFloat(pad.scrollPaddingTop) || 0);
  const card = el.getBoundingClientRect();
  for (let p: HTMLElement | null = el; p && p !== scroller; p = p.parentElement) {
    for (let s = p.previousElementSibling; s; s = s.previousElementSibling) {
      const cs = getComputedStyle(s);
      if (cs.position !== 'sticky' || cs.top === 'auto') continue;
      // Only chrome over the card counts: a sticky column beside it (the
      // card inspector on a wide screen) covers none of it.
      const r = s.getBoundingClientRect();
      if (r.width > 0 && (r.right <= card.left || r.left >= card.right)) continue;
      top = Math.max(top, box.top + (parseFloat(cs.top) || 0) + (s as HTMLElement).offsetHeight);
    }
  }
  return { top, bottom: box.bottom - (parseFloat(pad.scrollPaddingBottom) || 0) };
}

/**
 * Transitions still under way that will move `el` on screen: its own, and any
 * layout change (not a transform) on an element before it that is not its
 * container. A card above it closing slides `el` up by a whole card, and a
 * stack above it closing gives back the room it reserved, so a box measured
 * now is where the card WAS, not where it will rest.
 *
 * Only finite CSS transitions of a property that can move layout count. A
 * keyframe animation (the foil drift, a skeleton shimmer) loops forever and
 * moves nothing in the stack, and waiting on it left the reveal pending for
 * good; a color or shadow fade moves nothing either.
 */
/** Transitions that repaint without moving anything. */
const PAINT_ONLY = new Set(['color', 'opacity', 'box-shadow', 'filter', 'fill', 'stroke']);

function pendingMoves(el: HTMLElement, scroller: HTMLElement): Animation[] {
  if (typeof scroller.getAnimations !== 'function') return [];
  return scroller.getAnimations({ subtree: true }).filter((a) => {
    if (!('transitionProperty' in a) || a.playState !== 'running') return false;
    const effect = a.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!target || !Number.isFinite(Number(effect.getComputedTiming?.().endTime))) return false;
    const prop = (a as CSSTransition).transitionProperty;
    if (PAINT_ONLY.has(prop) || prop.endsWith('-color')) return false;
    if (target === el) return true;
    if (target.contains(el)) return false;
    if (prop === 'transform') return false;
    return !!(target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
}

/** Slack past the last transition's own end before the reveal stops waiting. */
export const SETTLE_SLACK_MS = 150;

/**
 * The longest the reveal ever waits, whatever is running: the stack's own
 * slide (--motion-gentle, 320ms) plus slack fits well inside it, and a stray
 * long transition elsewhere can never make the scroll arrive seconds late.
 */
export const MAX_WAIT_MS = 700;

/**
 * How long to wait at most: the longest of the transitions' own remaining
 * time, plus slack. A main thread too busy to deliver `finished` on time, or a
 * transition that never ends, then cannot hold the scroll back any longer.
 */
function waitCap(moves: Animation[]): number {
  let left = 0;
  for (const a of moves) {
    const end = Number(a.effect?.getComputedTiming().endTime);
    const now = Number(a.currentTime ?? 0);
    left = Math.max(left, Number.isFinite(end - now) ? end - now : 0);
  }
  return Math.min(left + SETTLE_SLACK_MS, MAX_WAIT_MS);
}

/** Focus that came from the keyboard (`:focus-visible`), never a tap or click. */
export function keyboardFocused(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

/**
 * Whether keyboard focus arriving in a stacked card should reveal it. Only
 * focus the keyboard MOVED there from another element counts:
 * - not a window refocus or a programmatic restore (no `relatedTarget`);
 * - not focus coming back from, or landing behind, an open dialog (the
 *   carousel restoring focus to the tile it opened from).
 * A move inside the card (its tile to its ⋮) counts: holding Tab reaches the
 * ⋮ before the tile's reveal has run, and the browser's own jump to it then
 * raced that reveal. Running the reveal again keeps one owner of the scroll,
 * and a card already whole needs no scroll, which the reveal itself checks.
 */
export function focusRevealsCard(target: EventTarget | null, from: EventTarget | null): boolean {
  if (!(target instanceof Element) || !keyboardFocused(target)) return false;
  if (!(from instanceof Element)) return false;
  if (from.closest('[role="dialog"], dialog')) return false;
  return !document.querySelector('[aria-modal="true"], dialog[open]');
}

/** Keys that scroll the page: pressing one means the user is scrolling first. */
const SCROLL_KEYS = new Set([' ', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End']);

/**
 * Scroll a stacked card that just opened so it shows whole under the sticky
 * chrome, measured once the stack has stopped moving (or the wait cap passes).
 * The previous card's strip, or for the first card its stack's heading, stays
 * above it when there is room. Returns a cancel for a newer open, an unmount,
 * or the user scrolling first; a hidden tab drops the reveal too.
 */
export function revealStackCard(el: HTMLElement): () => void {
  const scroller = scrollerOf(el);
  let target: HTMLElement | null = el;
  const moves = pendingMoves(el, scroller);
  // The cap: `run` is defined below and only called once the timer fires.
  const timer = moves.length > 0 ? setTimeout(() => run(), waitCap(moves)) : undefined;
  const onKey = (e: KeyboardEvent) => {
    if (SCROLL_KEYS.has(e.key)) cancel();
  };
  // A press on the scrollbar lands on the scroller itself, never on content.
  const onPointer = (e: PointerEvent) => {
    if (e.target === scroller) cancel();
  };
  const onVisibility = () => {
    if (document.hidden) cancel();
  };
  const cancel = () => {
    target = null;
    clearTimeout(timer);
    scroller.removeEventListener('wheel', cancel);
    scroller.removeEventListener('touchstart', cancel);
    scroller.removeEventListener('pointerdown', onPointer);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('visibilitychange', onVisibility);
  };
  const run = () => {
    const card = target;
    cancel();
    if (!card?.isConnected || document.hidden) return;
    const box = card.getBoundingClientRect();
    const lead = (
      card.previousElementSibling ?? card.parentElement?.previousElementSibling
    )?.getBoundingClientRect();
    const delta = revealDelta(box, visibleSpan(card, scroller), lead ? box.top - lead.top : 0);
    if (Math.abs(delta) < 1) return;
    scroller.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  if (moves.length === 0) {
    run();
    return cancel;
  }
  scroller.addEventListener('wheel', cancel, { passive: true });
  scroller.addEventListener('touchstart', cancel, { passive: true });
  scroller.addEventListener('pointerdown', onPointer);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('visibilitychange', onVisibility);
  void Promise.allSettled(moves.map((a) => a.finished)).then(() => {
    if (target) run();
  });
  return cancel;
}
