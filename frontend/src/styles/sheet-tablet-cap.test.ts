/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * A bottom sheet on a tablet is capped and centered, well before the 1024px
 * switch to a centered panel. It used to run the full width from 600 to
 * 1023px: in Add to deck the deck names sat at the left with their chevrons
 * 680px away, and Add cards and the Upgrade plan were 744px wide (layout audit
 * L2, 2026-12-15). The cap lives on the shared shell, so every <Sheet> gets
 * it; the two Modal-based sheets (Add cards, Upgrade plan) carry the same cap.
 * STYLE_GUIDE overlays appendix, "a sheet on a tablet is capped".
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const noQuery = (at: string[]) => at.length === 0;
const desktop = (at: string[]) => at.some((a) => /min-width:\s*1024px/.test(a));
const belowDesktop = (at: string[]) => at.some((a) => /max-width:\s*1023px/.test(a));

describe('bottom sheet tablet cap', () => {
  const shell = cssRules(join(src, 'styles', 'binder-card-management.css'));

  it('the shared sheet caps its width and centers itself at every width below desktop', () => {
    const [base] = rulesFor(shell, '.card-picker-sheet', noQuery);
    expect(decl(base.body, 'max-width')).toBe('40rem');
    expect(decl(base.body, 'margin-inline')).toBe('auto');
    // Centering an absolute box with auto margins needs both sides pinned.
    expect(decl(base.body, 'left')).toBe('0');
    expect(decl(base.body, 'right')).toBe('0');
  });

  it('the desktop panel lifts the cap so its per-sheet widths still apply', () => {
    const bodies = rulesFor(shell, '.card-picker-sheet', desktop).map((r) => r.body);
    expect(bodies.map((b) => decl(b, 'max-width'))).toContain('none');
  });

  it.each([
    ['styles/binder-card-management.css', ".modal-backdrop.add-cards-backdrop > [role='dialog']"],
    [
      'components/deck/UpgradePlanSheet.css',
      ".modal-backdrop.upgrade-plan-backdrop > [role='dialog']",
    ],
  ])('%s keeps the tablet cap on its Modal sheet', (file, selector) => {
    const bodies = rulesFor(cssRules(join(src, file)), selector, belowDesktop).map((r) => r.body);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(decl(body, 'max-width')).toBe('40rem');
      expect(decl(body, 'margin-inline')).toBe('auto');
    }
  });
});
