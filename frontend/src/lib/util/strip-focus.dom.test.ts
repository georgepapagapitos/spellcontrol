// @vitest-environment happy-dom
/// <reference types="node" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  fullyShown,
  horizontalScrollerOf,
  inlineAlignFor,
  installStripFocusScroll,
  scrollPaddingInline,
  widerThanBand,
} from './strip-focus';

/**
 * E1164: Chrome moves keyboard focus onto a tab or tile half past a scroll
 * strip's edge without scrolling the strip, so the focused item's ring was cut
 * at the clip (and faded under the edge fade). One boot-time listener scrolls
 * the item fully into view, honoring the strip's scroll padding and snapping.
 * Measured in Chrome at 390px before the fix: the item stayed 21 to 153px past
 * the edge on Home's deck row, the deck role bar, the stat strip, the hub tabs
 * and both brewer rails.
 */

type Box = { left: number; right: number };
function rect(el: Element, box: Box) {
  el.getBoundingClientRect = () =>
    ({
      ...box,
      top: 0,
      bottom: 40,
      width: box.right - box.left,
      height: 40,
      x: box.left,
      y: 0,
    }) as DOMRect;
}

function strip({ snap = false, pad = '0px' } = {}) {
  const s = document.createElement('div');
  s.style.overflowX = 'auto';
  s.style.setProperty('scroll-padding-inline-start', pad);
  s.style.setProperty('scroll-padding-inline-end', pad);
  if (snap) s.style.scrollSnapType = 'x mandatory';
  Object.defineProperty(s, 'scrollWidth', { value: 600 });
  Object.defineProperty(s, 'clientWidth', { value: 390 });
  rect(s, { left: 0, right: 390 });
  const item = document.createElement('button');
  if (snap) item.style.scrollSnapAlign = 'start';
  s.appendChild(item);
  document.body.appendChild(s);
  return { s, item };
}

/** happy-dom has no :focus-visible; treat the item as keyboard-focused. */
function keyboardFocus(item: HTMLElement, visible = true) {
  const matches = item.matches.bind(item);
  vi.spyOn(item, 'matches').mockImplementation((sel: string) =>
    sel === ':focus-visible' ? visible : matches(sel)
  );
  item.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
}

let uninstall = () => {};
afterEach(() => {
  uninstall();
  document.body.innerHTML = '';
});

describe('strip focus scroll', () => {
  it('finds the sideways scroller that clips the item', () => {
    const { s, item } = strip();
    expect(horizontalScrollerOf(item)).toBe(s);
  });

  it('reads the scroll padding as the edge the item must clear', () => {
    const { s, item } = strip({ pad: '32px' });
    rect(item, { left: 100, right: 300 });
    expect(fullyShown(item, s)).toBe(true);
    rect(item, { left: 300, right: 370 });
    expect(fullyShown(item, s), 'under the 32px edge fade').toBe(false);
  });

  it('asks a snapping strip for its own snap alignment', () => {
    const { s, item } = strip({ snap: true });
    expect(inlineAlignFor(item, s)).toBe('start');
    const plain = strip();
    expect(inlineAlignFor(plain.item, plain.s)).toBe('nearest');
  });

  it('scrolls a half-shown item into view on keyboard focus', () => {
    uninstall = installStripFocusScroll();
    const { item } = strip({ pad: '32px' });
    rect(item, { left: 340, right: 450 });
    const spy = vi.fn();
    item.scrollIntoView = spy;
    keyboardFocus(item);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ inline: 'nearest', block: 'nearest' })
    );
  });

  // #3356 review: a tab wider than the band between the fades ("Keywords" at
  // 320 at 200% text) was brought in by its end, its first letters left under
  // the fade. A wide item shows its start.
  it('shows the start of an item wider than the band', () => {
    uninstall = installStripFocusScroll();
    const { item } = strip({ pad: '32px' });
    rect(item, { left: 300, right: 660 });
    const spy = vi.fn();
    item.scrollIntoView = spy;
    keyboardFocus(item);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ inline: 'start' }));
  });

  it('resolves a capped scroll padding against the strip', () => {
    const { s, item } = strip({ pad: 'min(24px, 5%)' });
    // 5% of the 390px strip is 19.5px, under the 24px cap.
    const pad = scrollPaddingInline(s);
    expect(pad.start).toBeCloseTo(19.5);
    rect(item, { left: 20, right: 300 });
    expect(fullyShown(item, s)).toBe(true);
    rect(item, { left: 0, right: 380 });
    expect(widerThanBand(item, s)).toBe(true);
  });

  it('leaves a fully shown item, and a tap, alone', () => {
    uninstall = installStripFocusScroll();
    const { item } = strip();
    const spy = vi.fn();
    item.scrollIntoView = spy;
    rect(item, { left: 10, right: 100 });
    keyboardFocus(item);
    rect(item, { left: 340, right: 450 });
    keyboardFocus(item, false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('is installed at boot', () => {
    const main = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../main.tsx'),
      'utf8'
    );
    expect(main).toMatch(/^installStripFocusScroll\(\);$/m);
  });
});
