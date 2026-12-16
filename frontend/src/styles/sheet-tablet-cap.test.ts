/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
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
// A short-viewport refinement (`and (max-height: 480px)`) only sets heights.
const belowDesktop = (at: string[]) =>
  at.some((a) => /max-width:\s*1023px/.test(a) && !/max-height/.test(a));

describe('bottom sheet tablet cap', () => {
  const shell = cssRules(join(src, 'styles', 'binder-card-management.css'));

  it('the shared sheet caps its width and centers itself at every width below desktop', () => {
    const [base] = rulesFor(shell, '.card-picker-sheet', noQuery);
    expect(decl(base.body, 'max-width')).toBe('var(--sheet-cap, 40rem)');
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
    ['components/import/AddCardsSheet.css', ".modal-backdrop.add-cards-backdrop > [role='dialog']"],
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

  it('a centered sheet drops the side safe-area inset its margin already clears', () => {
    const [base] = rulesFor(shell, '.card-picker-sheet', noQuery);
    expect(decl(base.body, '--sheet-margin')).toBe(
      'calc((100% - min(100%, var(--sheet-cap, 40rem))) / 2)'
    );
    expect(decl(base.body, 'padding-left')).toBe(
      'max(0px, var(--safe-left) - var(--sheet-margin))'
    );
    expect(decl(base.body, 'padding-right')).toBe(
      'max(0px, var(--safe-right) - var(--sheet-margin))'
    );
    expect(decl(base.body, 'padding-bottom')).toBe('var(--safe-bottom)');
  });

  // A sheet is never narrower on a tablet than on desktop: one whose desktop
  // width is over 40rem sets --sheet-cap to at least that width. The scry,
  // horde and zone sheets were 640px at 768 and 720 to 900px at 1024.
  // Exempt: Add cards in the deck editor, a 900px search workspace on desktop
  // that L2 capped on a tablet on purpose (its rows were 744px wide).
  const EXEMPT = new Set(['deck-add-sheet']);
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
    );
  const files = walk(src);
  const sheetClasses = new Set<string>();
  for (const f of files.filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/<Sheet\b([\s\S]*?)>/g)) {
      for (const c of m[1].matchAll(/className="([^"]+)"/g))
        c[1].split(/\s+/).forEach((x) => sheetClasses.add(x));
    }
  }
  const allRules = files
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => cssRules(f).map((r) => ({ ...r, file: relative(src, f) })));
  const px = (v: string) => {
    const m = /([\d.]+)(px|rem)/.exec(v);
    return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : NaN;
  };
  const wide = [...sheetClasses].flatMap((cls) => {
    const re = new RegExp(`\\.${cls}(?![\\w-])`);
    const w = allRules
      .filter((r) => desktop(r.at) && r.selectors.some((s) => re.test(s)))
      .map((r) => decl(r.body, 'width'))
      .find(Boolean);
    return w && px(w) > 640 && !EXEMPT.has(cls) ? [[cls, px(w)] as const] : [];
  });

  it('finds the sheets that are wider than 40rem on desktop', () => {
    expect(wide.map(([c]) => c)).toEqual(
      expect.arrayContaining(['playtest-scry-sheet', 'horde-reveal-sheet', 'playtest-zone-sheet'])
    );
  });

  it.each(wide)('.%s keeps at least its %dpx desktop width on a tablet', (cls, width) => {
    const caps = allRules
      .filter((r) => noQuery(r.at) && r.selectors.includes(`.card-picker-sheet.${cls}`))
      .map((r) => decl(r.body, '--sheet-cap'))
      .filter(Boolean) as string[];
    expect(caps.length).toBe(1);
    expect(caps[0] === '100%' || px(caps[0]) >= width).toBe(true);
  });
});
