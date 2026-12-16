/// <reference types="node" />
// Home's price movers, beside the thumb: the facts (name, price) and the move.
//
// At 200% text on a phone the move (`.home-movers-delta`), which never
// shrinks, took the whole row and squeezed the facts to a column one
// character wide ("$" over "2" over "8"…), on every row. A fixed 20rem
// breakpoint fixed that but also stacked the move on 360px and 375px phones at
// 100% text, where nothing was squeezed (review of #3353).
//
// So the reflow is intrinsic: the facts and the move share one wrapping box,
// the facts keep a floor, and the move drops to its own line only when the
// facts would get narrower than it. A dropped move is alone on its line, so
// `space-between` starts it at the facts' edge, under them, never under the
// thumb (the thumb is outside the box: home-signal-cards.test.tsx checks the
// markup). happy-dom does not lay out, so the widths themselves are checked in
// a real browser, not here.
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from '../test/css-rules';

const rules = cssRules(
  join(dirname(fileURLToPath(import.meta.url)), '../components/home/PriceMoversCard.css')
);
/** The rule for `selector` outside any query: the mechanism holds at every width. */
const base = (selector: string) =>
  rules.find((r) => r.at.length === 0 && r.selectors.includes(selector))?.body ?? '';

describe('Home price movers: the move drops only when the facts would be squeezed', () => {
  it('the facts and the move wrap as a pair, the move at the row end', () => {
    const body = base('.home-movers-body');
    expect(decl(body, 'display')).toBe('flex');
    expect(decl(body, 'flex-wrap')).toBe('wrap');
    expect(decl(body, 'justify-content')).toBe('space-between');
    expect(decl(body, 'min-width')).toBe('0');
  });

  it('the facts keep a floor before the move may share their line', () => {
    const floor = decl(base('.home-movers-body'), '--movers-info-floor');
    expect(floor).toMatch(/^\d+(\.\d+)?rem$/);
    expect(decl(base('.home-movers-body > .home-movers-info'), 'flex')).toBe(
      '1 1 var(--movers-info-floor)'
    );
  });

  it('a move wider than its line wraps its percent rather than running past', () => {
    const delta = base('.home-movers-delta');
    expect(decl(delta, 'flex-wrap')).toBe('wrap');
    expect(decl(delta, 'max-width')).toBe('100%');
  });

  it('no width breakpoint decides it', () => {
    const queried = rules.filter(
      (r) =>
        r.at.some((a) => /max-width/.test(a)) &&
        r.selectors.some((s) => /home-movers-(row|body|delta|info)/.test(s))
    );
    expect(queried.map((r) => `${r.at.join(' ')} ${r.selectors.join(', ')}`)).toEqual([]);
  });
});
