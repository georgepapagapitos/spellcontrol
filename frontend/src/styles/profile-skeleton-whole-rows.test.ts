/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * A public profile's loading skeleton drew six tiles into the deck grid, which
 * auto-fills as many columns as fit: five at 1920, so one tile sat alone on a
 * second row (viewport audit round 2, P3-12). The skeleton now draws enough
 * tiles for two rows at eight columns and shows exactly two whole rows.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const rules = cssRules(join(src, 'pages/PublicProfilePage.css'));

describe('profile skeleton fills whole rows', () => {
  it('shows two whole rows and clips the rest', () => {
    const [tile] = rulesFor(rules, '.public-profile-skeleton-tile');
    const [grid] = rulesFor(rules, '.public-profile-skeleton-grid');
    const h = decl(tile.body, 'height');
    expect(decl(grid.body, 'grid-auto-rows')).toBe(h);
    expect(decl(grid.body, 'max-height')).toBe(`calc(2 * ${h} + var(--space-4))`);
    expect(decl(grid.body, 'overflow')).toBe('hidden');
  });

  it('draws enough tiles for two rows at eight columns', () => {
    const page = readFileSync(join(src, 'pages/PublicProfilePage.tsx'), 'utf8');
    const count = Number(/const SKELETON_TILE_COUNT = (\d+);/.exec(page)?.[1]);
    expect(count).toBeGreaterThanOrEqual(16);
    expect(page).toMatch(/className="[^"]*\bpublic-profile-skeleton-grid\b[^"]*"/);
  });
});
