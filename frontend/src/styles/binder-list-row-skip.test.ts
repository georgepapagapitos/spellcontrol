// @vitest-environment node
/**
 * Guard (E1198): the binder list view keeps every row in the page, so off
 * screen rows must skip rendering, or a 5,244-card binder spends two extra
 * long tasks' worth of style and layout on each view. A skipped row needs a
 * size, per kind of row, or the scrollbar and End are wrong. happy-dom performs
 * no layout, so the rules themselves are the thing to pin.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'binder', 'BinderListView.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

const rule = (selector: string) => {
  const i = css.indexOf(`${selector} {`);
  return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
};

describe("the binder list's rows", () => {
  it('skip rendering off screen, without clipping the touch target', () => {
    const row = rule('.binder-list-rows .collection-list-row');
    expect(row).toMatch(/content-visibility:\s*auto/);
    expect(row).toMatch(/contain-intrinsic-block-size:\s*auto /);
    expect(row).toMatch(/overflow-clip-margin:/);
  });

  it('always renders the end of the list, so End reaches the last row', () => {
    expect(
      rule('.binder-list-rows > :last-child .collection-list-row:nth-last-child(-n + 20)')
    ).toMatch(/content-visibility:\s*visible/);
  });

  it.each([
    ".binder-list-rows .collection-list-row:has(.collection-list-qty[aria-hidden='false'])",
    '.binder-list-rows .collection-list.is-compact .collection-list-row',
  ])('are sized by their kind: %s', (selector) => {
    expect(rule(selector)).toMatch(/contain-intrinsic-block-size:\s*auto /);
  });
});
