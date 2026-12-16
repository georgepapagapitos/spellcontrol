/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * Seven type sets in a settings column 670 to 718px wide. At an 11rem tile
 * minimum that column held three across, and Plain sat alone on a third row
 * (viewport audit round 2, P3-11, 2026-12-16). Four across needs a minimum
 * of at most (670 - 3 gaps of 8px) / 4 = 161.5px, about 10rem.
 */
const rules = cssRules(join(dirname(fileURLToPath(import.meta.url)), 'settings-page.css'));

describe('type set grid', () => {
  it('fits four tiles across the settings column', () => {
    const [grid] = rulesFor(rules, '.settings-typeset-grid');
    const min = decl(grid.body, 'grid-template-columns')?.match(/min\(100%,\s*([\d.]+)rem\)/);
    expect(min, 'minmax(min(100%, <n>rem), 1fr)').toBeTruthy();
    expect(Number(min![1]) * 16).toBeLessThanOrEqual(161.5);
  });
});
