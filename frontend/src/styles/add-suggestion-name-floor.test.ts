/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Guard: an Add cards suggestion with two problem segments ("Short on green in
// 7%" and "Cascades into a mana creature 23%") has a meta line wide enough to
// squeeze the card name down to "Bloodbr…" on a tablet-wide sheet (verified at
// 820 in a real browser). A flow row gives its name/thumbnail trigger a floor,
// so the meta wraps first. Read off disk: CSS `?raw` imports come back empty here.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'deck-builder-card-search.css'), 'utf8');

describe('suggestion row name floor', () => {
  it('keeps a minimum name width on a flow row wider than the wrap point', () => {
    // On the row's own width, not the viewport's (overlay audit 2026-12-16,
    // P2-8): 200% text on a desktop sheet is as narrow as a phone.
    const block =
      /@container search-row \(width > 30em\)\s*\{\s*\.inline-card-search-row:has\(\.is-flow\) \.inline-card-search-preview-trigger\s*\{([^}]*)\}/.exec(
        css
      );
    expect(block, 'search-row flow-row name floor').not.toBeNull();
    expect(block![1]).toMatch(/min-width:\s*min\(\d+(\.\d+)?rem, \d+%\)\s*;/);
  });

  it('joins the meta with SeparatedList, so no separator dangles at any width', () => {
    // The tablet-only stacking block this replaced hid a hand-written " · ";
    // the row now has none (src/test/separated-list-usage.test.ts), and a
    // phone puts each problem and "Fit & cut" on its own line.
    const row = readFileSync(join(here, '../components/deck/SearchResultRow.tsx'), 'utf8');
    expect(row).toMatch(
      /<SeparatedList\s+lead=\{[\s\S]*?\}\s*>\s*\{children\}\s*<\/SeparatedList>/
    );
    expect(css).not.toMatch(/card-search-sep/);
    expect(css).toMatch(
      /@media \(max-width: 599px\)\s*\{\s*\.inline-card-search-meta\.is-flow \.sep-list-item:has\(> \.card-search-fit, > \.card-search-problem\)\s*\{\s*display:\s*block/
    );
  });
});
