/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

/**
 * Guard (E1164): an auto-filling grid's track floor is capped at the
 * container, `minmax(min(13rem, 100%), 1fr)`, never a bare length.
 *
 * A bare `minmax(13rem, 1fr)` is one 13rem column even when the container is
 * narrower, so the grid runs past it. At 200% text a 13rem floor is 416px on a
 * 320px phone: the Game Changers list on /bracket, a profile's commanders and
 * a deck's bracket breakdown all ran 100px past the screen, clipped by the
 * page. With `min(…, 100%)` the floor is the container when the container is
 * smaller. In a grid of definite width (a block, a stretched flex or grid
 * item) that is the only difference. In a shrink-to-fit box (inline-block,
 * max-content, a flex item with no definite width) the 100% has nothing to
 * resolve against while the box is measured, so the tracks collapse to their
 * content: those keep the bare floor and are listed in SHRINK_TO_FIT.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

/** Bare floors kept on purpose: the grid sizes to its content. */
const SHRINK_TO_FIT = new Set([
  // The seat menu's color swatches: a fieldset that is a flex item in the
  // seat menu's wrapping row, with no width of its own.
  'styles/play-panel-menus.css: repeat(auto-fill, minmax(2.75rem,',
]);

const BARE = /repeat\(\s*auto-(?:fill|fit)\s*,\s*minmax\(\s*[0-9.]+(?:rem|px|em|ch)\s*,/g;

describe('auto-fill grids never outgrow their container', () => {
  it('caps every track floor with min(…, 100%)', () => {
    const offenders = cssFiles(src).flatMap((f) => {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      return [...css.matchAll(BARE)]
        .map((m) => `${relative(src, f).split('\\').join('/')}: ${m[0]}`)
        .filter((hit) => !SHRINK_TO_FIT.has(hit));
    });
    expect(offenders, 'write minmax(min(<floor>, 100%), 1fr)').toEqual([]);
  });

  it('the scan sees what it guards', () => {
    const hits = (css: string) => [...css.matchAll(BARE)].length;
    expect(hits('grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));')).toBe(1);
    expect(hits('grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));')).toBe(1);
    expect(hits('grid-template-columns: repeat(auto-fill, minmax(min(13rem, 100%), 1fr));')).toBe(
      0
    );
    expect(hits('grid-template-columns: repeat(3, minmax(0, 1fr));')).toBe(0);
  });
});
