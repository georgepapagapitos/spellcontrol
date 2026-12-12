/// <reference types="node" />
// E1116: the compare page's "Another take on <deck name>" button names the deck,
// and a deck name can be one long word. At 320px it must wrap inside the
// column, never push the page sideways.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '../pages/DeckComparePage.css'), 'utf8');
const block = /(?:^|\})\s*\.deck-compare-take \.btn\s*\{([^}]*)\}/m.exec(css)?.[1] ?? '';

describe('the Another take button on the compare page', () => {
  it('wraps a long deck name, even one with no spaces, inside its column', () => {
    expect(block).toMatch(/white-space:\s*normal/);
    expect(block).toMatch(/overflow-wrap:\s*anywhere/);
    expect(block).toMatch(/max-width:\s*100%/);
  });

  it('leaves the height to the button primitive', () => {
    expect(block).not.toMatch(/(^|[^-])height:/);
  });
});
