/// <reference types="node" />
// Home's price movers at 200% text on a phone: the move (`.home-movers-delta`)
// never shrinks and never wraps, so on a card narrower than about 20rem it
// took the whole row and squeezed the name and price to a column one
// character wide ("$" over "2" over "8"…), on every row. Under 20rem the move
// takes a line of its own under the name and price. A rem query on the
// card's own named container, so larger text reaches it at a wider card.
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from '../test/css-rules';

const rules = cssRules(
  join(dirname(fileURLToPath(import.meta.url)), '../components/home/PriceMoversCard.css')
);
const NARROW = '@container price-movers (max-width: 20rem)';
const narrow = (selector: string) =>
  rules.find((r) => r.at.includes(NARROW) && r.selectors.includes(selector))?.body ?? '';

describe('Home price movers in a narrow card', () => {
  it('wraps the row so the move cannot squeeze the name and price', () => {
    expect(decl(narrow('.home-movers-row'), 'flex-wrap')).toBe('wrap');
  });

  it('puts the move on a line of its own, at the row end, wrapping its percent if it must', () => {
    const delta = narrow('.home-movers-delta');
    expect(decl(delta, 'flex-basis')).toBe('100%');
    expect(decl(delta, 'flex-wrap')).toBe('wrap');
    expect(decl(delta, 'justify-content')).toBe('flex-end');
  });
});
