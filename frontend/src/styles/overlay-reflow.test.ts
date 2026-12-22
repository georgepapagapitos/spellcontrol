/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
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
  // The base rules are on the boot path; the short-landscape block loads with
  // the flipbook's own chunk (BinderPagePreview.css), after them.
  const rules = [
    ...sheet('footer-card-preview.css'),
    ...sheet('../components/binder/BinderPagePreview.css'),
  ];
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

  it('keeps the block off the boot path', () => {
    expect(rulesFor(sheet('footer-card-preview.css'), '.binder-pages-sheet', short)).toHaveLength(
      0
    );
  });

  it('breaks a long name inside a word, and keeps the next page past the stage edge', () => {
    expect(all(rules, '.binder-pages-name', 'overflow-wrap', short)).toContain('anywhere');
    const [vars] = rulesFor(rules, '.binder-pages-sheet', short);
    expect(decl(vars.body, '--bp-gap')).toContain('100cqw - var(--bp-side) - var(--bp-page-w)');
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

  // One column (a phone), the body is the scroll: a row focused at its foot
  // came in flush and lost the ring's lower 4px at 390 and 200% text.
  it('scrolls a focused row in with room for its ring when the body scrolls', () => {
    expect(all(rules, '.card-edit-body', 'scroll-padding')).toContain('var(--space-1)');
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
  // One row, always: tabs share the width while their labels fit, then take
  // their labels' width and the strip scrolls. Round 2 wrapped labels inside
  // the tab and stacked whole tabs, 224px to 524px of strip at 200% text, and
  // leaned on calc-size(), which Safari and Firefox lack.
  const rules = sheet('../components/overlays/Tabs.css');
  it('scroll on one row instead of cutting or wrapping a label', () => {
    expect(all(rules, '.sc-tabs--fitted', 'overflow-x')).toContain('auto');
    // A scroller's min-height is 0 in a column flexbox: 18px of strip at 320.
    expect(all(rules, '.sc-tabs--fitted', 'flex-shrink')).toContain('0');
    // Its fade is the shared `.sc-tabs[data-overflow]` one, so a focused or
    // selected tab stops clear of it (lib/util/strip-focus.ts).
    expect(all(rules, '.sc-tabs--fitted', 'scroll-padding-inline')).toContain(
      'var(--sc-tabs-fade)'
    );
    // Capped, so at 200% text on a narrow strip the fades can't eat the band.
    expect(all(rules, '.sc-tabs--fitted', '--sc-tabs-fade')).toContain('min(var(--space-6), 15%)');
    const fades = rules.filter((r) => /\[data-overflow/.test(r.selectors.join(' ')));
    for (const r of fades) expect(decl(r.body, 'mask-image')).toContain('var(--sc-tabs-fade');
    expect(all(rules, '.sc-tabs--fitted', 'flex-wrap').filter(Boolean)).toEqual([]);
    expect(all(rules, '.sc-tabs--fitted .sc-tab', 'min-width')).toEqual(['max-content']);
    expect(all(rules, '.sc-tabs--fitted .sc-tab-label', 'white-space').filter(Boolean)).toEqual([]);
    expect(rules.some((r) => /calc-size/.test(r.body))).toBe(false);
  });

  it('caps user data at 12em or a third of the screen, and only user data', () => {
    expect(all(rules, '.sc-tab-data', 'max-width')).toContain('min(12em, 33vw)');
    expect(all(rules, '.sc-tab-data', 'text-overflow')).toContain('ellipsis');
  });
});

describe('add-cards zone choice on a phone (P2-7, P3-5)', () => {
  const rules = sheet('deck-builder-deck-extras.css');
  // The sheet's own width in em, so it tracks text size, not a viewport.
  const narrow = (at: string[]) =>
    at.some((a) => /@container deck-add-room \(width < 19em\)/.test(a));
  it('keeps the one-tap boards, and the menu pill only where the sheet is under 19em', () => {
    expect(all(rules, '.deck-editor-zone-select', 'display', (at) => at.length === 0)).toContain(
      'none'
    );
    expect(all(rules, '.deck-editor-zone-toggle', 'display', narrow)).toContain('none');
    expect(all(rules, '.deck-editor-zone-select', 'display', narrow)).toContain('flex');
    const viewport = (at: string[]) => at.some((a) => /max-width: 599px/.test(a));
    expect(rulesFor(rules, '.deck-editor-zone-toggle', viewport)).toEqual([]);
  });

  it('scrolls the boards on one row where all four do not fit', () => {
    const add = sheet('deck-builder-card-search.css');
    const strip = '.deck-add-sheet .deck-editor-zone-toggle';
    expect(all(add, strip, 'overflow-x')).toContain('auto');
    expect(all(add, strip, 'flex-wrap')).toContain('nowrap');
    expect(all(add, strip, 'scroll-padding-inline')).toContain('var(--space-6)');
  });
});

describe('add-cards result rows (P2-8)', () => {
  // STYLE_GUIDE § Responsive: a row reflows on its own width (a named
  // container), not the viewport's, so the sheet's narrow column and 200%
  // text wrap it the same way a phone does.
  const rules = [...sheet('inline-card-search.css'), ...sheet('search-row.css')];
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

  // Off the boot path (boot CSS is budgeted), and loaded by both row modules:
  // Add cards' CardSearchResults and the deck editor's SearchResultRow.
  it('load with the row modules, not the boot sheet', () => {
    const boot = sheet('binder-card-management.css');
    expect(all(boot, '.inline-card-search-item', 'container')).toEqual([]);
    for (const mod of [
      '../components/search/CardSearchResults.tsx',
      '../components/deck/SearchResultRow.tsx',
    ])
      expect(readFileSync(join(here, mod), 'utf8')).toContain("import '@/styles/search-row.css';");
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

describe('review of #3356: the leftovers', () => {
  it('keeps the phone banners left of the zones lane', () => {
    // 390 at 200% text: the zones tab covered the "Play a card" hint's close.
    const banners = sheet('playtest.css').filter(
      (r) => r.selectors.includes('.playtest-banners') && decl(r.body, 'right')
    );
    expect(banners.map((r) => decl(r.body, 'right'))).toContain(
      'calc(var(--pt-zones-lane) + var(--space-2))'
    );
    // Upright only. On its side (844x390 at 100% text) the rule moved the
    // hint from centered to the start edge, under the life panel.
    const lane = banners.filter(
      (r) => decl(r.body, 'right') === 'calc(var(--pt-zones-lane) + var(--space-2))'
    );
    for (const r of lane) {
      expect(r.at.some((a) => /^@media \(orientation: portrait\)$/.test(a.trim()))).toBe(true);
    }
    expect(lane.length).toBeGreaterThan(0);
  });

  it('centers an overflowing fan on its band, not against its left edge', () => {
    const [fan] = rulesFor(sheet('playtest.css'), '.playtest-hand--fan', (at) => at.length === 0);
    expect(decl(fan.body, 'justify-content')).toBe('center');
  });

  it('reflows a deck row on its own width, under every 100% row', () => {
    // 1440 at 200% text: the name was squeezed to "Korvo / ld,…" beside the
    // cost. 19.5em of row is 273px at 100% text, under the 280px of a 320px
    // phone's row, so nothing moves at the default size.
    const rules = sheet('deck-builder-card-list.css');
    expect(all(rules, '.deck-row', 'container')).toContain('deck-row / inline-size');
    expect(all(rules, '.deck-row', 'flex-wrap')).toContain('wrap');
    // An auto basis would send a long name to a line of its own at any width.
    expect(all(rules, '.deck-row-name', 'flex').filter(Boolean)).toEqual(['1 1 0']);
    const narrow = (at: string[]) =>
      at.some((a) => /@container deck-row \(width < 19\.5em\)/.test(a));
    expect(all(rules, '.deck-row > .deck-row-name', 'min-width', narrow)).toContain(
      'min(8em, 100%)'
    );
  });

  it('lets the deck Add cards chrome scroll with the results when the screen is short', () => {
    const rules = sheet('deck-builder-card-search.css');
    expect(all(rules, '.card-picker-root:has(> .deck-add-sheet)', 'container')).toEqual(
      expect.arrayContaining(['deck-add-room / size', 'deck-add deck-add-room / size'])
    );
    const short = (at: string[]) => at.some((a) => /@container deck-add-room/.test(a));
    expect(all(rules, '.deck-add-sheet .card-search-tabpanel', 'overflow-y', short)).toContain(
      'visible'
    );
    // The search field stays in reach as the chrome scrolls away.
    expect(
      all(rules, '.deck-add-sheet .card-search-panel > .search-pill', 'position', short)
    ).toContain('sticky');
    // The X stays too (it was absolute, so it scrolled away), and a row
    // focused into view lands below the pinned band.
    expect(all(rules, '.deck-add-sheet > .card-picker-sheet-close', 'position', short)).toContain(
      'sticky'
    );
    expect(
      all(rules, '.card-picker-sheet.deck-add-sheet', 'scroll-padding-top', short).filter(Boolean)
    ).toHaveLength(1);
  });

  it('keeps the Add to pill clear of the X at 200% text', () => {
    const rules = sheet('deck-builder-card-search.css');
    // "Add to Mainboard" ran 64px under the X at 320: the row reserves the
    // X's own size, and the pill wraps the board onto a second line.
    expect(all(rules, '.deck-add-sheet .deck-editor-zone-select', 'padding')[0]).toContain(
      'var(--deck-add-x)'
    );
    const pill = '.deck-add-sheet .deck-editor-zone-select .toolbar-pill';
    expect(all(rules, pill, 'flex-wrap')).toContain('wrap');
    expect(all(rules, pill, 'max-width')).toContain('100%');
    expect(all(rules, pill, 'height')).toContain('auto');
    expect(
      all(rules, '.deck-add-sheet .deck-editor-zone-select .toolbar-popover', 'min-width')
    ).toContain('0');
  });

  // Final review of #3356: at 320 at 200% text "Search your collection" ran
  // past the sheet's edge in the no-match state.
  it('wraps a no-match hand-off inside its button', () => {
    const rules = sheet('deck-builder-card-search.css');
    expect(all(rules, '.card-search-empty-wrap .btn', 'white-space')).toContain('normal');
    expect(all(rules, '.card-search-empty-wrap .btn', 'max-width')[0]).toContain('100%');
  });

  // Final review of #3356: scrolled down, the source tabs ran under the
  // pinned X and showed around it.
  it('stands the pinned X on its own patch of the sheet', () => {
    const rules = sheet('deck-builder-card-search.css');
    const patch = '.deck-add-sheet > .card-picker-sheet-close::before';
    expect(all(rules, patch, 'background')).toContain('var(--surface)');
    expect(all(rules, patch, 'position')).toContain('absolute');
    expect(all(rules, patch, 'z-index')).toContain('-1');
  });
});

// E1167: the "Play a card" hint ran under the life panel at 200% text in
// every landscape layout (844x390, 932x430, 667x375) and on a tablet, its
// close sat under the turn chip there and at 667x375 at 100%, and at 320 at
// 200% the hand fan covered the close. The stacks' widths are text, so the
// banners stand in a lane measured off them (hooks/use-banner-lane.ts).
describe('the playtest banners stand clear of the corner stacks (E1167)', () => {
  const rules = sheet('playtest.css');
  const [base] = rulesFor(rules, '.playtest-banners', (at) => at.length === 0);

  it('each edge is a gap off the measured stack, or the old centered box', () => {
    for (const [side, lane] of [
      ['left', '--pt-lane-l'],
      ['right', '--pt-lane-r'],
    ]) {
      const v = (decl(base.body, side) ?? '').replace(/\s+/g, ' ');
      expect(v).toMatch(/^max\(/);
      expect(v).toContain(`var(${lane}, 0px)`);
      // Room to spare: 36rem centered, as before.
      expect(v).toContain('calc(50% - 18rem)');
      expect(v).toContain('var(--space-3)');
    }
    // No centering transform left to shift the box off its lane.
    expect(decl(base.body, 'transform')).toBeUndefined();
  });

  it('sits above the hand fan, so the close is never under a card', () => {
    const [fan] = rulesFor(rules, '.playtest-hand--fan', (at) => at.length === 0);
    expect(Number(decl(base.body, 'z-index'))).toBeGreaterThan(Number(decl(fan.body, 'z-index')));
  });

  it('a narrow lane keeps the headline and the close', () => {
    expect(decl(base.body, 'container')).toBe('pt-banners / inline-size');
    const hidden = rules.filter(
      (r) =>
        r.at.some((a) => a.includes('@container pt-banners')) && decl(r.body, 'display') === 'none'
    );
    const sel = hidden.flatMap((r) => r.selectors);
    expect(sel).toContain('.playtest-banners .wedge-hint-strip-detail');
    expect(sel).toContain('.playtest-banners .wedge-hint-strip-icon');
    expect(sel.some((s) => s.includes('dismiss'))).toBe(false);
  });

  it('upright, they stand under the stacks as measured', () => {
    const upright = rulesFor(
      rules,
      '.playtest-banners',
      (at) => at.some((a) => /portrait/.test(a)) && at.length > 0
    ).filter((r) => decl(r.body, 'top'));
    expect(upright).toHaveLength(1);
    expect(decl(upright[0].body, 'top')).toContain('var(--pt-stacks-b');
  });

  it('a seat grid keeps them centered on the screen', () => {
    const [grid] = rulesFor(rules, '.playtest-main--grid .playtest-banners');
    expect(decl(grid.body, 'left')).toBe('50%');
    expect(decl(grid.body, 'right')).toBe('auto');
    expect(decl(grid.body, 'transform')).toBe('translateX(-50%)');
  });
});

// E1172: at 320x568 with 200% text the life panel's row (194px) ran out of a
// panel capped at half the table, and its + sat under the Game menu; at 360 to
// 390 the + ran past the panel's edge and a running change drew over the
// menu. Where the stacks can't share the row (measured,
// hooks/use-banner-lane.ts), the menu stack is a row on top and the life
// panel stands under it.
describe('the playtest corner stacks on a phone at 200% text (E1172)', () => {
  const rules = sheet('playtest.css');
  const phone = (at: string[]) => at.some((a) => /max-width: 767px/.test(a));
  const stacked = (sel: string) => `.playtest-battlefield-wrap[data-corners='stacked'] ${sel}`;

  it('the life panel is as wide as its row, not half the table', () => {
    expect(all(rules, '.playtest-trackers--corner', 'max-width', phone)).toContain('none');
  });

  it('badges never widen the panel', () => {
    expect(all(rules, '.playtest-life-table__badges', 'width', phone)).toContain('0');
    expect(all(rules, '.playtest-life-table__badges', 'min-width', phone)).toContain('100%');
  });

  it('the running change leaves the row only where the row is out of room', () => {
    // In the row by default, at every width: nothing repositions it bare.
    expect(
      all(rules, '.playtest-life-table__delta', 'position').filter((v) => v !== undefined)
    ).toEqual([]);
    const float = ".playtest-battlefield-wrap[data-delta='float'] .playtest-life-table__delta";
    expect(all(rules, float, 'position', phone)).toContain('absolute');
    expect(all(rules, float, 'pointer-events', phone)).toContain('none');
    // Opaque: the panel's border ran through the figure on a tint over nothing.
    const bg = all(rules, float, 'background', phone)[0] ?? '';
    expect(bg).toContain('var(--surface)');
    expect(bg).not.toContain('transparent');
    // One short line, or it reaches the menu row above and the turn ring.
    expect(all(rules, float, 'line-height', phone)).toContain('1.2');
  });

  it('stacked, the menu stack is one row and the life panel stands under it', () => {
    const tr = stacked('> .playtest-corner--tr');
    expect(all(rules, tr, 'flex-direction', phone)).toContain('row');
    expect(all(rules, tr, 'flex-wrap', phone)).toContain('wrap');
    expect(all(rules, stacked('> .playtest-trackers--corner'), 'top', phone)).toContain(
      'calc(var(--pt-end-b) + var(--space-2))'
    );
    expect(all(rules, stacked('.playtest-turn-chip'), 'flex-direction', phone)).toContain('row');
    expect(all(rules, stacked('.playtest-life-table__details'), 'display', phone)).toContain(
      'none'
    );
  });

  it('stays off the desk and tablet tiers', () => {
    for (const sel of [
      stacked('> .playtest-corner--tr'),
      stacked('> .playtest-trackers--corner'),
      ".playtest-battlefield-wrap[data-delta='float'] .playtest-life-table__delta",
    ]) {
      const outside = rulesFor(rules, sel, (at) => !phone(at)).filter(
        (r) => decl(r.body, 'position') === 'absolute' || decl(r.body, 'top')
      );
      expect(outside).toHaveLength(0);
    }
  });
});
