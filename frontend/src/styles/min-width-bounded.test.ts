/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

/**
 * Guard (overlay audit 2026-12-16, P2-4): a wide `min-width` is bounded by
 * the room it sits in, `min(12.5rem, 100vw - 1rem)` or `min(12rem, 100%)`,
 * never a bare length.
 *
 * A bare `min-width` beats `max-width`, so `min-width: 12.5rem` with
 * `max-width: calc(100vw - 1rem)` is 400px at 200% text, wider than a 390px
 * phone: every playtest card menu ran 10px off the right edge with its
 * chevrons and the right side of every ring cut, and the collection View
 * options popover overflowed the same way. 10rem is the line: at 200% text it
 * is 320px, the narrowest screen the app supports. A surface positioned
 * against the viewport (fixed, portaled) bounds by `100vw - <margin>`; one in
 * the flow bounds by `100%`.
 *
 * Kept bare on purpose (listed with the reason): a data table inside a
 * sideways scroller, whose minimum is what makes it scroll instead of
 * crushing its columns.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

const SCROLLS: Record<string, string> = {
  'styles/admin-scanner.css: min-width: 26rem':
    'the admin users table, inside .admin-users-table-scroll',
  'pages/DeckComparePage.css: min-width: 19rem':
    'the compare table, inside .deck-compare-table-wrap (overflow-x: auto)',
};

/** A `min-width` / `min-inline-size` declaration's value, `!important` or not. */
const DECL = /(?<![\w-])(min-width|min-inline-size)\s*:\s*([^;{}]+?)\s*(!important\s*)?(?=[;}])/g;
/** A length token; `%` and the viewport and container units are room. */
const LENGTH = /(-?[0-9.]+)(rem|em|px|ch|%|vw|vi|cqw|cqi|dvw|svw|lvw)\b|(-?[0-9.]+)%/g;
const MIN_WIDE: Record<string, number> = { rem: 10, em: 10, px: 160, ch: 20 };

/** True when a value can come out at 10rem / 10em / 160px / 20ch or more
 *  without anything holding it to the room: a bare length, or a calc() of
 *  bare lengths. A value already inside min() or clamp(), or one that
 *  measures the room itself (100%, 100vw - 1rem), is bounded. */
function isWide(value: string): boolean {
  const v = value.trim();
  if (/^(min|clamp)\(/.test(v)) return false;
  if (!/^(calc\(|[0-9.])/.test(v)) return false;
  const tokens = [...v.matchAll(LENGTH)];
  if (tokens.some((t) => t[3] !== undefined || !(t[2] in MIN_WIDE))) return false;
  return tokens.some((t) => Number(t[1]) >= MIN_WIDE[t[2]]);
}

function wide(css: string): string[] {
  return [...css.matchAll(DECL)]
    .filter(([, , value]) => isWide(value))
    .map(
      ([, prop, value, important]) => `${prop}: ${value.trim()}${important ? ' !important' : ''}`
    );
}

/** Inline `minWidth` in a style object: a string length or a bare number (px). */
const INLINE = /(?<![\w-])minWidth\s*:\s*(?:'([^']*)'|"([^"]*)"|`([^`$]*)`|([0-9.]+)\b)/g;

function wideInline(tsx: string): string[] {
  return [...tsx.matchAll(INLINE)]
    .filter(([, a, b, c, n]) => (n !== undefined ? Number(n) >= MIN_WIDE.px : isWide(a ?? b ?? c)))
    .map(([m]) => m);
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : tsxFiles(p);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
  });
}

describe('a wide min-width is bounded by its room', () => {
  it('wraps every min-width of 10rem or more in min()', () => {
    const offenders = cssFiles(src).flatMap((f) => {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const file = relative(src, f).split('\\').join('/');
      return wide(css)
        .map((hit) => `${file}: ${hit}`)
        .filter((hit) => !(hit in SCROLLS));
    });
    expect(offenders, 'write min(<length>, 100vw - <margin>) or min(<length>, 100%)').toEqual([]);
  });

  it('lists no exemption that is gone', () => {
    const live = new Set(
      cssFiles(src).flatMap((f) => {
        const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        return wide(css).map((hit) => `${relative(src, f).split('\\').join('/')}: ${hit}`);
      })
    );
    expect(Object.keys(SCROLLS).filter((k) => !live.has(k))).toEqual([]);
  });

  it('wraps every inline minWidth of 10rem or more in min()', () => {
    const offenders = tsxFiles(src).flatMap((f) =>
      wideInline(readFileSync(f, 'utf8')).map(
        (hit) => `${relative(src, f).split('\\').join('/')}: ${hit}`
      )
    );
    expect(offenders).toEqual([]);
  });

  it('the scan sees what it guards', () => {
    expect(wide('.a { min-width: 12.5rem; }')).toHaveLength(1);
    // Review of #3356: the first scan missed each of these.
    expect(wide('.a { min-width: 12rem !important; }')).toHaveLength(1);
    expect(wide('.a { min-width: calc(10rem + 2px); }')).toHaveLength(1);
    expect(wide('.a { min-width: 24ch; }')).toHaveLength(1);
    expect(wide('.a { min-inline-size: 14rem; }')).toHaveLength(1);
    expect(wideInline("<div style={{ minWidth: '12rem' }} />")).toHaveLength(1);
    expect(wideInline('<div style={{ minWidth: 240 }} />')).toHaveLength(1);
    expect(wide('.a { min-width: calc(100% - 2rem); }')).toHaveLength(0);
    expect(wide('.a { min-width: 12ch; }')).toHaveLength(0);
    expect(wideInline('<div style={{ minWidth: 0 }} />')).toHaveLength(0);
    expect(wideInline("<div style={{ minWidth: 'min(12rem, 100%)' }} />")).toHaveLength(0);
    expect(wide('.a { min-width: 200px }')).toHaveLength(1);
    expect(wide('.a { min-width: 9rem; }')).toHaveLength(0);
    expect(wide('.a { min-width: min(12.5rem, 100vw - 1rem); }')).toHaveLength(0);
    expect(wide('.a { max-min-width: 12rem; }')).toHaveLength(0);
  });
});
