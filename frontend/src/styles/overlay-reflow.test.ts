/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor, type CssRule } from '@/test/css-rules';

/**
 * Guards for the overlay audit of 2026-12-16 (findings P1-1, P2-1 to P2-10).
 * Each block names the finding and the mechanism it pins; the style guide
 * rulings they enforce are cited beside each.
 */
const here = dirname(fileURLToPath(import.meta.url));
const sheet = (rel: string) => cssRules(join(here, rel));
const all = (
  rules: CssRule[],
  selector: string,
  prop: string,
  inQuery?: (at: string[]) => boolean
) => rulesFor(rules, selector, inQuery).map((r) => decl(r.body, prop));

describe('binder pages viewer on a short landscape screen (P1-1)', () => {
  const rules = sheet('footer-card-preview.css');
  const short = (at: string[]) =>
    at.some((a) => /orientation: landscape/.test(a) && /height <= 480px/.test(a));

  it('bounds the info panel by the sheet height, never a bare rem', () => {
    // A 9rem panel took 288px of a 390px landscape phone at 200% text and
    // left the pages 0px tall.
    const vals = all(rules, '.binder-pages-sheet', '--bp-panel', (at) => !short(at)).filter(
      Boolean
    );
    expect(vals.length).toBeGreaterThan(0);
    for (const v of vals) expect(v).toMatch(/min\([^)]*cqh\)/);
  });

  it('moves the panel beside the pages when the screen is short and wide', () => {
    const [vars] = rulesFor(rules, '.binder-pages-sheet', short);
    expect(decl(vars.body, '--bp-panel')).toBe('0px');
    expect(decl(vars.body, '--bp-side')).toMatch(/^min\(.*cqw\)$/);
    expect(all(rules, '.binder-pages-stage', 'inset', short)).toContain('0 var(--bp-side) 0 0');
    expect(all(rules, '.binder-pages-panel', 'width', short)).toContain('var(--bp-side)');
  });
});

describe('rings inside a scroll column (P2-1)', () => {
  // STYLE_GUIDE § Accessibility: a scroll column whose rows run its full width
  // pads itself by the ring's reach, or its overflow clips every ring's sides.
  const rules = sheet('card-edit-dialog.css');
  it.each(['.card-edit-sets-list', '.card-edit-preview'])('%s pads for the ring', (sel) => {
    const bodies = rulesFor(rules, sel).map((r) => r.body);
    expect(
      bodies.some(
        (b) =>
          decl(b, 'padding') === 'var(--space-1)' &&
          decl(b, 'margin') === 'calc(-1 * var(--space-1))'
      )
    ).toBe(true);
    expect(bodies.some((b) => decl(b, 'scroll-padding') === 'var(--space-1)')).toBe(true);
  });
});

describe('scanner capture surface ring (P2-2)', () => {
  it('draws a ring inside the full-screen surface', () => {
    const [rule] = rulesFor(sheet('admin-scanner.css'), '.scanner-capture-surface:focus-visible');
    expect(decl(rule.body, 'outline')).toMatch(/solid/);
    expect(decl(rule.body, 'outline-offset')).toMatch(/^calc\(-1 \*/);
  });
});

describe('the active binder tab ring (P2-3)', () => {
  it('sits inside the filled tab in its ink, not on the page in the fill color', () => {
    // A binder tab is filled with the binder's color; a ring 2px outside it
    // in the accent read as part of the fill on 4 of the 9 colors.
    const [rule] = rulesFor(sheet('binder-nav.css'), '.binder-tab-row .tab.active:focus-visible');
    expect(decl(rule.body, 'outline-color')).toBe('currentcolor');
    expect(Number(decl(rule.body, 'outline-offset')?.replace('px', ''))).toBeLessThanOrEqual(-4);
  });
});

describe('collection View options rows (P2-6)', () => {
  it('wrap their control under the label instead of pushing past the popover', () => {
    const vals = all(sheet('collection.css'), '.view-popover-row', 'flex-wrap');
    expect(vals).toContain('wrap');
  });
});

describe('fitted tabs (P2-7)', () => {
  const rules = sheet('../components/overlays/Tabs.css');
  it('wrap to a second row before a label is cut', () => {
    expect(all(rules, '.sc-tabs--fitted', 'flex-wrap')).toContain('wrap');
    const mins = all(rules, '.sc-tabs--fitted .sc-tab', 'min-width');
    expect(mins).toContain('min-content');
    expect(mins).not.toContain('0');
  });
});

describe('add-cards zone choice on a phone (P2-7, P3-5)', () => {
  const rules = sheet('deck-builder-deck-extras.css');
  const phone = (at: string[]) => at.some((a) => /max-width: 599px/.test(a));
  it('shows one menu pill in place of the four buttons', () => {
    expect(all(rules, '.deck-editor-zone-select', 'display', (at) => at.length === 0)).toContain(
      'none'
    );
    expect(all(rules, '.deck-editor-zone-toggle', 'display', phone)).toContain('none');
    expect(all(rules, '.deck-editor-zone-select', 'display', phone)).toContain('flex');
  });
});

describe('add-cards result rows (P2-8)', () => {
  // STYLE_GUIDE § Responsive: a row reflows on its own width (a named
  // container), not the viewport's, so the sheet's narrow column and 200%
  // text wrap it the same way a phone does.
  const rules = sheet('binder-card-management.css');
  it('query the row, not the viewport', () => {
    expect(all(rules, '.inline-card-search-item', 'container')).toContain(
      'search-row / inline-size'
    );
    const byRow = (at: string[]) => at.some((a) => /@container search-row/.test(a));
    expect(all(rules, '.inline-card-search-row', 'flex-wrap', byRow)).toContain('wrap');
    const byViewport = (at: string[]) => at.some((a) => a.startsWith('@media'));
    expect(rulesFor(rules, '.inline-card-search-row', byViewport)).toEqual([]);
    expect(rulesFor(rules, '.inline-card-search-trailing', byViewport)).toEqual([]);
    // Two chips wrap between themselves.
    expect(
      all(sheet('deck-builder-card-search.css'), '.inline-card-search-chips', 'flex-wrap')
    ).toContain('wrap');
    // The name keeps a floor in a narrow row, so the cost wraps instead.
    expect(all(rules, '.inline-card-search-preview-trigger', 'min-width', byRow)).toContain(
      'min(6em, 100%)'
    );
  });
});

describe('add-cards source tabs on a phone (P2-9)', () => {
  it('keep each label whole and let the strip scroll', () => {
    const vals = all(
      sheet('binder-card-management.css'),
      '.add-cards-tabs.sc-tabs--underline .sc-tab',
      'min-width'
    );
    expect(vals).toContain('min-content');
    expect(vals).not.toContain('0');
  });
});

describe('Add from list body at 200% text (P2-9)', () => {
  it('keeps the panel and its name field inside a phone', () => {
    // A bare 1fr track is at least its content; the name field's intrinsic
    // 20 characters were 410px on a 390px phone and the panel scrolled
    // sideways under its own gutters.
    expect(all(sheet('import-upload.css'), '.import-grid', 'grid-template-columns')).toContain(
      'minmax(0, 1fr)'
    );
    expect(all(sheet('modals-dialogs.css'), '.binder-name-input', 'max-width')).toContain('100%');
  });
});

describe('deck rename with color (P2-10)', () => {
  it('lays its editor out as one stretched column', () => {
    // The shared InlineRename row wraps; a wrapping column sizes each line to
    // its widest child, and the color picker's hex row ran 131px off a phone.
    const [rule] = rulesFor(
      sheet('deck-builder-editor.css'),
      '.deck-editor-hero-edit.inline-rename-edit'
    );
    expect(decl(rule.body, 'flex-wrap')).toBe('nowrap');
    expect(decl(rule.body, 'align-items')).toBe('stretch');
  });
});

describe('playtest pile row and Hand button (P2-5)', () => {
  const rules = sheet('playtest.css');
  it('lets pile labels and the Hand button wrap instead of running off', () => {
    for (const sel of ['.playtest-pile__label', '.playtest-hand-menu-btn']) {
      expect(all(rules, sel, 'white-space')).not.toContain('nowrap');
    }
  });
  it('gives the fan its own row when the pile row leaves it no room', () => {
    const [rule] = rulesFor(rules, ".playtest-board[data-fan-row='own'] .playtest-hand--fan");
    expect(decl(rule.body, 'bottom')).toMatch(/--pt-shelf-h/);
  });
  it('clears the phone zones tab by its measured lane', () => {
    const phoneTr = rules.filter(
      (r) => r.selectors.includes('.playtest-corner--tr') && decl(r.body, 'right')
    );
    expect(phoneTr.map((r) => decl(r.body, 'right'))).toContain(
      'calc(var(--pt-zones-lane) + var(--space-2))'
    );
  });
});
