// @vitest-environment node
//
// Guard: every row, tile, cell and list-item component is either rendered
// across the data variants or excused with a reason (board E1165). See
// `row-components.ts`.
//
// WHY. Two defects shipped on 2026-12-16 because every check used one
// typical card: the Home movers' price line broke on a row with more than
// one copy, and a deck stack broke on a deck holding a foil. The data-variant
// matrix only helps for the rows that are in it, so a new row has to be put
// in it, or named here with the reason it is not.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceFiles } from './jsx-scan';
import { COVERED, NOT_COVERED } from './row-components';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (f: string) => relative(srcDir, f).split(sep).join('/');

/** A component whose name says it is one row, tile, cell or list item. */
const ROW_COMPONENT = /^(?:export\s+)?function\s+([A-Z][A-Za-z0-9]*(?:Row|Tile|Cell|Item))\b/gm;

const found = sourceFiles(srcDir)
  .filter((f) => f.endsWith('.tsx'))
  .flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(ROW_COMPONENT)].map((m) => `${rel(f)}#${m[1]}`)
  );

describe('every row component is in the data-variant registry', () => {
  it('finds the rows', () => {
    expect(found).toContain('components/shared/CardRow.tsx#CardRow');
    expect(found.length).toBeGreaterThan(60);
  });

  it('a new row is either covered or excused with a reason', () => {
    const known = new Set<string>([...COVERED, ...Object.keys(NOT_COVERED)]);
    const unregistered = found.filter((k) => !known.has(k));
    expect(
      unregistered,
      'Render it in src/test/row-data-variants.test.tsx and add it to COVERED, or add it to NOT_COVERED with its reason (src/test/row-components.ts)'
    ).toEqual([]);
  });

  it('no entry outlives its component', () => {
    const present = new Set(found);
    const stale = [...COVERED, ...Object.keys(NOT_COVERED)].filter((k) => !present.has(k));
    expect(stale).toEqual([]);
  });

  it('a row is never both covered and excused', () => {
    expect(COVERED.filter((k) => k in NOT_COVERED)).toEqual([]);
  });
});
