/**
 * Keyboard focus on an item a sideways scroll strip only half shows.
 *
 * Chrome moves focus onto a tab, chip or tile that sits half past a strip's
 * edge without scrolling the strip, so the item's ring (inset in strips, see
 * STYLE_GUIDE § Accessibility) was cut at the clip, and under the edge fade
 * the half that did show was faded out (E1164). One listener for the whole
 * app, so no strip can be missed: when keyboard focus lands on an item that a
 * horizontal scroller clips, the item scrolls fully into view. The scroller's
 * own `scroll-padding-inline` (the width of its edge fade) is honored by
 * `scrollIntoView`, so the item stops clear of the fade, not under it.
 */

/** The nearest ancestor that scrolls sideways and has more than it shows. */
export function horizontalScrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const { overflowX } = getComputedStyle(p);
    if ((overflowX === 'auto' || overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1) {
      return p;
    }
  }
  return null;
}

/** A computed length in px: `24px`, `15%` of `basis`, or `min(…)` of those.
 *  getComputedStyle leaves a percentage scroll padding unresolved, so a
 *  capped one (`min(var(--space-6), 15%)`) reads as the expression itself. */
function resolveLength(value: string, basis: number): number {
  const v = value.trim();
  const fn = /^(min|max)\((.*)\)$/.exec(v);
  if (fn) {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < fn[2].length; i++) {
      const c = fn[2][i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && depth === 0) {
        parts.push(fn[2].slice(start, i));
        start = i + 1;
      }
    }
    parts.push(fn[2].slice(start));
    const vals = parts.map((p) => resolveLength(p, basis));
    return fn[1] === 'min' ? Math.min(...vals) : Math.max(...vals);
  }
  if (v.endsWith('%')) return ((parseFloat(v) || 0) * basis) / 100;
  return parseFloat(v) || 0;
}

/** The strip's inline scroll padding in px, start and end: the band an item
 *  is kept clear of (a fading strip pads by its fade). Shared with Tabs'
 *  keep-selected-in-view, so the two stop an item in the same place. */
export function scrollPaddingInline(strip: HTMLElement): { start: number; end: number } {
  const cs = getComputedStyle(strip);
  const basis = strip.clientWidth;
  return {
    start: resolveLength(cs.scrollPaddingInlineStart || '0', basis),
    end: resolveLength(cs.scrollPaddingInlineEnd || '0', basis),
  };
}

/** Whether `el` sits wholly inside `strip`'s box, less its scroll padding. */
export function fullyShown(el: Element, strip: HTMLElement): boolean {
  const s = strip.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const pad = scrollPaddingInline(strip);
  return r.left >= s.left + pad.start - 0.5 && r.right <= s.right - pad.end + 0.5;
}

/** Whether `el` is wider than the band between the strip's scroll paddings:
 *  it can't be wholly shown, so its start is what to show. */
export function widerThanBand(el: Element, strip: HTMLElement): boolean {
  const pad = scrollPaddingInline(strip);
  return el.getBoundingClientRect().width > strip.clientWidth - pad.start - pad.end + 0.5;
}

/**
 * Where the item lands. A snapping strip snaps after any scroll, so "nearest"
 * (the item's end at the edge) would snap straight back to the old position
 * when the items snap by their start, and the item would never come into
 * view (the hub tabs did). Ask for the alignment the strip snaps to instead.
 */
export function inlineAlignFor(el: Element, strip: HTMLElement): ScrollLogicalPosition {
  if (getComputedStyle(strip).scrollSnapType.startsWith('none')) return 'nearest';
  for (let n: Element | null = el; n && n !== strip; n = n.parentElement) {
    // `scroll-snap-align` is "block inline", or one value for both.
    const parts = getComputedStyle(n).scrollSnapAlign.trim().split(/\s+/);
    const inline = parts[parts.length - 1];
    if (inline === 'start' || inline === 'center' || inline === 'end') return inline;
  }
  return 'nearest';
}

function onFocusIn(e: FocusEvent): void {
  const el = e.target;
  if (!(el instanceof HTMLElement)) return;
  // Keyboard focus only: a tap or click already chose a visible item.
  if (!el.matches(':focus-visible')) return;
  const strip = horizontalScrollerOf(el);
  if (!strip || fullyShown(el, strip)) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  el.scrollIntoView({
    block: 'nearest',
    // An item wider than the band shows its start, where its label begins;
    // "nearest" brought its end in and left the start under the fade.
    inline: widerThanBand(el, strip) ? 'start' : inlineAlignFor(el, strip),
    behavior: reduce ? 'auto' : 'smooth',
  });
}

/** Install once at boot (main.tsx). Returns the uninstall, for tests. */
export function installStripFocusScroll(doc: Document = document): () => void {
  doc.addEventListener('focusin', onFocusIn);
  return () => doc.removeEventListener('focusin', onFocusIn);
}
