/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { readdirSync } from 'node:fs';
import { cssRules, decl } from '@/test/css-rules';

/**
 * A strip that scrolls sideways (`overflow-x: auto`) clips whatever leaves its
 * box, so the standard ring (2px, offset 2px) on a control inside it was cut:
 * the Collection hub tabs lost the top and bottom of theirs, a deck's first tab
 * its left and top, Home's task cards their top (viewport audit round 2, P2-3,
 * 2026-12-16, measured with real Tab presses). Inside a strip the ring is drawn
 * inset (`outline-offset: -2px`), so nothing it clips can be the ring.
 *
 * Every horizontal scroller in src is listed here, either with the rule that
 * insets its rings or with the reason it needs none. A new strip fails until it
 * is one or the other.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

/** strip selector → the file that insets the rings of the controls inside it. */
const INSET: Record<string, string> = {
  '.collection-hub-tabs': 'components/app-shell/HubTabsNav.css',
  '.home-tasks': 'components/home/WaitingOnYou.css',
  '.sc-tabs--underline': 'components/overlays/Tabs.css',
  'ul.swipe-row[data-swipe-row]': 'components/shared/SwipeRow.css',
  '.suggested-brewers-track': 'components/friends/SuggestedBrewers.css',
  '.deck-stat-strip': 'styles/deck-builder-analysis.css',
  '.deck-tabs-stats .deck-stat-strip': 'styles/deck-builder-analysis.css',
  '.deck-role-bar': 'styles/deck-builder-deck-extras.css',
  '.power-strip': 'components/deck/PowerTab.css',
  '.move-deck-formats': 'components/deck/MoveToDeckSheet.css',
  '.collection-browser-chips': 'components/share/CollectionBrowser.css',
  '.friend-hub-radar-strip': 'components/trade/RadarCardTile.css',
  '.brewers-rail-track': 'pages/DiscoverBrewersPage.css',
  '.binder-tab-row': 'styles/binder-nav.css',
  '.deck-add-sheet .deck-editor-zone-toggle': 'styles/deck-builder-card-search.css',
  '.playtest-hand__cards': 'styles/playtest.css',
  '.playtest-life-strip': 'styles/playtest.css',
  '.playtest-mana-pool': 'styles/playtest.css',
  '.deck-test-hand-fan-scroll': 'styles/deck-builder-test-hand.css',
  '.horde-reveal-list': 'components/play/horde/horde-sheets.css',
  '.card-preview-track': 'styles/footer-card-preview.css',
  '.binder-pages-track': 'styles/footer-card-preview.css',
  '.player-panel[data-sideways] .seat-menu-swatches': 'styles/play-panel-menus.css',
  '.player-panel[data-sideways] .seat-menu-facing-row': 'styles/play-panel-menus.css',
  '.player-panel:not([data-sideways]) .seat-menu-swatches': 'styles/play-panel-menus.css',
  '.player-panel:not([data-sideways]) .seat-menu-facing-row': 'styles/play-panel-menus.css',
};

/** strip selector → why its rings need no inset. */
/** Inset strips whose items fill when pressed or active: strip → that state. */
const FILLED: Record<string, string> = {
  '.deck-role-bar': "[aria-pressed='true']",
  '.move-deck-formats': "[aria-pressed='true']",
  '.collection-browser-chips': "[aria-pressed='true']",
  '.binder-tab-row': '.tab.active',
  '.deck-add-sheet .deck-editor-zone-toggle': ':checked',
};

/** Inset strips whose items never take a fill the ring could land on. Hub
 *  tabs and underline tabs mark the current tab with an underline; the
 *  seat swatches ring inside their white selected border on a dark swatch. */
const PLAIN = new Set([
  '.collection-hub-tabs',
  '.home-tasks',
  '.sc-tabs--underline',
  'ul.swipe-row[data-swipe-row]',
  '.suggested-brewers-track',
  '.deck-stat-strip',
  '.deck-tabs-stats .deck-stat-strip',
  '.power-strip',
  '.friend-hub-radar-strip',
  '.brewers-rail-track',
  '.playtest-hand__cards',
  '.playtest-life-strip',
  '.playtest-mana-pool',
  '.deck-test-hand-fan-scroll',
  '.horde-reveal-list',
  '.card-preview-track',
  '.binder-pages-track',
  '.player-panel[data-sideways] .seat-menu-swatches',
  '.player-panel[data-sideways] .seat-menu-facing-row',
  '.player-panel:not([data-sideways]) .seat-menu-swatches',
  '.player-panel:not([data-sideways]) .seat-menu-facing-row',
]);

const EXEMPT: Record<string, string> = {
  '.sc-tabs--scrollable': 'pads its tabs by 4px, the ring and its offset',
  '.sc-tabs--fitted': 'pads its tabs by 4px, the ring and its offset',
  '.bulk-edit-deck-modal .bulk-edit-textarea': 'the field itself; its ring is outside it',
  '.deck-manamath-scroll': 'a data table with no controls',
  '.h2h-detail': 'a data table with no controls',
  '.year-recap-scroll': 'a data table with no controls',
  '.play-records': 'a data table; its one control sits in a padded cell',
  '.deck-compare-table-wrap': 'a data table with no controls',
  '.admin-table-scroll': 'admin data table; the region itself is the tab stop',
  '.admin-users-table-scroll': 'admin data table; one menu per padded row',
  '.shared-table-scroll': 'a data table; its links sit in padded cells',
  '.player-panel[data-sideways] .seat-menu-body':
    'a menu body that scrolls only on a tiny seat; its rows carry their own padding',
  '.player-panel:not([data-sideways]) .seat-menu-body':
    'a menu body that scrolls only on a tiny seat; its rows carry their own padding',
};

/** The lengths a horizontal fade runs over at each end, read from its
 *  gradients: the start is the first stop after `#000` in a gradient that
 *  opens `transparent`, the end the `X` in `calc(100% - X)`. Balanced parens,
 *  since a length is often a `var()` with a fallback. */
function fadeWidths(masks: string[]): { start?: string; end?: string } {
  const balanced = (text: string, from: number) => {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') {
        if (depth === 0) return text.slice(from, i).trim();
        depth--;
      } else if (text[i] === ',' && depth === 0) return text.slice(from, i).trim();
    }
    return text.slice(from).trim();
  };
  const out: { start?: string; end?: string } = {};
  for (const m of masks) {
    if (!/linear-gradient\(\s*(to right|to left|90deg)/.test(m)) continue;
    const calc = m.indexOf('calc(100% - ');
    if (calc >= 0) out.end ??= balanced(m, calc + 'calc(100% - '.length);
    const opensClear = /linear-gradient\([^,]+,\s*transparent\b/.test(m);
    const stop = m.indexOf('#000 ');
    if (opensClear && stop >= 0) out.start ??= balanced(m, stop + '#000 '.length);
  }
  return out;
}

/** cssRules splits on every comma; put the ones inside :is() back. */
function topLevel(pieces: string[]): string[] {
  const out: string[] = [];
  let open = 0;
  for (const piece of pieces) {
    if (open > 0) out[out.length - 1] += `, ${piece}`;
    else out.push(piece);
    open += piece.split('(').length - piece.split(')').length;
  }
  return out;
}

const strips = cssFiles(src).flatMap((f) =>
  cssRules(f)
    .filter((r) => /auto|scroll/.test(decl(r.body, 'overflow-x') ?? ''))
    .flatMap((r) => r.selectors.map((s) => ({ file: relative(src, f), selector: s })))
);

describe('focus rings inside a scroll strip', () => {
  it('finds the strips', () => {
    expect(strips.length).toBeGreaterThan(20);
  });

  it('every sideways scroller insets its rings or says why it needs none', () => {
    const unlisted = strips
      .filter(({ selector }) => !(selector in INSET) && !(selector in EXEMPT))
      .map(({ file, selector }) => `${file} ${selector}`);
    expect(unlisted, 'add it to INSET (and inset its rings) or EXEMPT with a reason').toEqual([]);
  });

  it.each(Object.entries(INSET))('%s draws its rings inset', (strip, file) => {
    // The strip's last class names it; the inset rule hangs off that class.
    const name = strip.split(' ').at(-1)!;
    const under = (s: string) =>
      s.startsWith(name) && !/[\w-]/.test(s[name.length] ?? '') && s.includes(':focus-visible');
    const rules = cssRules(join(src, file)).filter((r) => topLevel(r.selectors).some(under));
    expect(rules.length, `${file} has no :focus-visible rule under ${name}`).toBeGreaterThan(0);
    const offsets = rules.map((r) => decl(r.body, 'outline-offset')).filter(Boolean);
    expect(offsets.length, `${file}: an outline-offset under ${name}`).toBeGreaterThan(0);
    for (const offset of offsets) expect(offset, name).toMatch(/^-\d/);
  });

  it('every inset strip says whether its items can be filled', () => {
    const undecided = Object.keys(INSET).filter((s) => !(s in FILLED) && !PLAIN.has(s));
    expect(undecided, 'add it to FILLED (with its ink ring) or PLAIN').toEqual([]);
  });

  // An inset ring lands on the item's own fill: accent on a pressed accent
  // chip is 1:1. A filled item rings in its ink (currentcolor), which was
  // picked to read on that fill (on-accent, a binder's own ink).
  it.each(Object.entries(FILLED))('%s rings a filled item in its ink', (strip, state) => {
    const name = strip.split(' ').at(-1)!;
    const rules = cssRules(join(src, INSET[strip])).filter((r) =>
      topLevel(r.selectors).some(
        (s) => s.startsWith(name) && s.includes(state) && s.includes(':focus-visible')
      )
    );
    expect(rules.map((r) => decl(r.body, 'outline-color'))).toContain('currentcolor');
  });

  // E1164: a keyboard-focused item a strip only half shows scrolls into view
  // (lib/util/strip-focus.ts), and `scrollIntoView` stops it at the strip's
  // scroll padding. A strip that fades its edge must pad by the fade, or the
  // item stops under the fade with its ring faded out.
  it('every strip that fades its edge pads its scroll by the fade', () => {
    const missing: string[] = [];
    for (const { file, selector } of strips) {
      const name = selector.split(' ').at(-1)!;
      const own = cssRules(join(src, file));
      const fades = own.filter(
        (r) =>
          r.selectors.some(
            (s) => s.split(' ').at(-1)!.startsWith(name) && /\[data-overflow/.test(s)
          ) && /mask-image/.test(r.body)
      );
      const base = own.filter((r) => r.selectors.includes(selector));
      // A strip that fades on its own base rule (hub tabs, Home tasks).
      const inline = base.filter((r) => /mask-image/.test(r.body));
      const masks = [...fades, ...inline].map((r) => decl(r.body, 'mask-image')!).filter(Boolean);
      if (masks.length === 0) continue;
      const { start, end } = fadeWidths(masks);
      if (!start && !end) continue;
      const s0 = start ?? end;
      const e0 = end ?? start;
      const want = s0 === e0 ? s0 : `${s0} ${e0}`;
      const pad = base.map((r) => decl(r.body, 'scroll-padding-inline')).find(Boolean);
      if (pad !== want)
        missing.push(`${file} ${selector}: fade ${want}, scroll-padding-inline ${pad}`);
    }
    expect(missing).toEqual([]);
  });

  it('lists no strip that is gone', () => {
    const live = new Set(strips.map((s) => s.selector));
    const stale = [...Object.keys(INSET), ...Object.keys(EXEMPT)].filter((s) => !live.has(s));
    expect(stale).toEqual([]);
  });
});
