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

function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * The visible band of `scroller` below any sticky chrome above `el`: a sticky
 * element earlier in the tree (the editor's Deck / Power / Coach tabs) covers
 * the scroller's top edge down to its stuck position plus its height.
 */
function visibleSpan(el: HTMLElement, scroller: HTMLElement): Span {
  const isRoot = scroller === document.scrollingElement;
  const box = isRoot ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
  let top = box.top;
  for (let p: HTMLElement | null = el; p && p !== scroller; p = p.parentElement) {
    for (let s = p.previousElementSibling; s; s = s.previousElementSibling) {
      const cs = getComputedStyle(s);
      if (cs.position !== 'sticky' || cs.top === 'auto') continue;
      top = Math.max(top, box.top + (parseFloat(cs.top) || 0) + (s as HTMLElement).offsetHeight);
    }
  }
  return { top, bottom: box.bottom };
}

/**
 * Transitions still under way that will move `el` on screen: its own, and any
 * layout change (not a transform) on an element before it that is not its
 * container. A card above it closing slides `el` up by a whole card, and a
 * stack above it closing gives back the room it reserved, so a box measured
 * now is where the card WAS, not where it will rest.
 */
function pendingMoves(el: HTMLElement, scroller: HTMLElement): Animation[] {
  if (typeof scroller.getAnimations !== 'function') return [];
  return scroller.getAnimations({ subtree: true }).filter((a) => {
    const target = (a.effect as KeyframeEffect | null)?.target;
    if (!target || a.playState !== 'running') return false;
    if (target === el) return true;
    if (target.contains(el)) return false;
    if ((a as CSSTransition).transitionProperty === 'transform') return false;
    return !!(target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
}

/**
 * Scroll a stacked card that just opened so it shows whole under the sticky
 * chrome, measured once the stack has stopped moving. Returns a cancel for a
 * newer tap, an unmount, or the user scrolling first.
 */
export function revealStackCard(el: HTMLElement): () => void {
  const scroller = scrollerOf(el);
  let live = true;
  const cancel = () => {
    live = false;
    scroller.removeEventListener('wheel', cancel);
    scroller.removeEventListener('touchstart', cancel);
  };
  scroller.addEventListener('wheel', cancel, { passive: true });
  scroller.addEventListener('touchstart', cancel, { passive: true });
  const run = () => {
    if (!live || !el.isConnected) return cancel();
    cancel();
    const card = el.getBoundingClientRect();
    const prev = el.previousElementSibling?.getBoundingClientRect();
    const delta = revealDelta(card, visibleSpan(el, scroller), prev ? card.top - prev.top : 0);
    if (Math.abs(delta) < 1) return;
    scroller.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  const moves = pendingMoves(el, scroller);
  if (moves.length === 0) run();
  else void Promise.allSettled(moves.map((a) => a.finished)).then(run);
  return cancel;
}
