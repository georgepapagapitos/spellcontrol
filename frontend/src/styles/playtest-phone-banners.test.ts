/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * On an upright phone the playtest banners (the "Play a card" hint, a pending
 * prompt) span the screen's width. Pinned to the top like the desktop, they
 * sat under the life panel and the menu stack, which hid all but the hint's
 * dismiss X (layout audit L6, 2026-12-15). The phone-portrait block moves them
 * below both corner stacks, so their top offset must clear the stacks' height.
 */
const here = dirname(fileURLToPath(import.meta.url));

describe('playtest banners on an upright phone', () => {
  it('stand below the corner stacks, not over them', () => {
    const rules = cssRules(join(here, 'playtest.css'));
    const phonePortrait = rulesFor(
      rules,
      '.playtest-banners',
      (at) => at.some((a) => /max-width:\s*767px/.test(a)) && at.some((a) => /portrait/.test(a))
    );
    // Two upright rules: the lane (left/right) and this top offset.
    const withTop = phonePortrait.filter((r) => decl(r.body, 'top'));
    expect(withTop).toHaveLength(1);
    const top = decl(withTop[0].body, 'top') ?? '';
    // The stacks are about 110px tall: a top of a few rem clears them.
    const rem = Number(/([\d.]+)rem/.exec(top)?.[1] ?? 0);
    expect(rem).toBeGreaterThanOrEqual(6.5);
  });
});
