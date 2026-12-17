/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * The collection's trailing "Add “query” to your collection…" tile is one card
 * wide. Its second line was `white-space: nowrap` with an ellipsis, so at two
 * columns on a 390px phone it read "to your collect…" (viewport audit round 2,
 * P3-10). Both lines wrap now, and the query breaks anywhere so a long
 * spaceless one stays inside the tile.
 */
const rules = cssRules(join(dirname(fileURLToPath(import.meta.url)), 'binder-card-management.css'));

describe('collection add tile text wraps', () => {
  it.each(['.collection-grid-scryfall-title', '.collection-grid-scryfall-sub'])(
    '%s never clips to one line',
    (sel) => {
      const found = rulesFor(rules, sel);
      expect(found.length).toBeGreaterThan(0);
      for (const r of found) {
        expect(decl(r.body, 'white-space'), sel).not.toBe('nowrap');
        expect(decl(r.body, 'text-overflow'), sel).toBeUndefined();
      }
    }
  );

  it('breaks a spaceless query inside the tile', () => {
    const [title] = rulesFor(rules, '.collection-grid-scryfall-title');
    expect(decl(title.body, 'overflow-wrap')).toBe('anywhere');
  });

  // E1164 review: a 200-character query filled the tile and pushed "to your
  // collection…" and the + off it. The query stops at three lines; the sub
  // line is its own block, so it always shows.
  it('clamps a long query to three lines so the sub line stays on the tile', () => {
    const [title] = rulesFor(rules, '.collection-grid-scryfall-title');
    expect(decl(title.body, 'line-clamp') ?? decl(title.body, '-webkit-line-clamp')).toBe('3');
    expect(decl(title.body, '-webkit-line-clamp')).toBe('3');
    expect(decl(title.body, 'overflow')).toBe('hidden');
  });
});
