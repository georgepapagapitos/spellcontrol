/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { readdirSync } from 'node:fs';
import { cssRules, decl, rulesFor, type CssRule } from '@/test/css-rules';

/**
 * A phone on its side (844 x 390, 932 x 430, 667 x 375) is a short viewport,
 * and the overlays were sized for a tall one. The Edit card dialog had a 3rem
 * pad above and below (a 294px dialog) and a 300px body, so its Cancel and
 * Save sat below the screen with nothing to scroll to them; Import deck, Paste
 * cards and Export did the same with their own fixed heights (viewport audit
 * round 2, P1-3, 2026-12-16). STYLE_GUIDE § Responsive, short viewports.
 *
 * The fix is one contract:
 *  - every dialog's height cap is `--overlay-room` and every sheet's is
 *    `--sheet-room` (tokens.css), which a `(max-height: 480px)` block widens
 *    along with the backdrop's pads;
 *  - no overlay body or field holds a fixed tall `min-height`: one that is
 *    wanted on a tall screen sits in a `(min-height: …)` query or is capped
 *    by the viewport (`min(300px, 40dvh)`).
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const noQuery = (at: string[]) => at.length === 0;
const short = (at: string[]) => at.some((a) => /max-height:\s*480px/.test(a));

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

const all: Array<{ file: string; rule: CssRule }> = cssFiles(src).flatMap((f) =>
  cssRules(f).map((rule) => ({ file: relative(src, f), rule }))
);

/** A selector that names an overlay surface or something inside one. */
const OVERLAY = /modal|dialog|sheet|popover|drawer|overlay|picker|menu/;

/** A length in px, or null when the value is not one plain length. */
function px(value: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(value);
  if (!m) return null;
  return m[2] === 'rem' ? Number(m[1]) * 16 : Number(m[1]);
}

/**
 * The page chrome on the same screens: a 69px header, a 56px tab bar and a
 * pinned hub-tab row left about 150px of content at 844 x 390 (P2-2). On a
 * short viewport the tab bar puts its icon beside the label (44px), and the
 * hub tabs scroll away with the page while the search row stays pinned. No
 * navigation is hidden. STYLE_GUIDE app-shell § Short viewports.
 */
describe('page chrome on a short viewport', () => {
  const tokens = cssRules(join(src, 'styles', 'tokens.css'));
  const shortPhone = (at: string[]) =>
    at.some((a) => /max-width:\s*1023px/.test(a) && /max-height:\s*480px/.test(a));

  it('the tab bar is compact below 480px of height', () => {
    const [root] = rulesFor(tokens, ':root', shortPhone);
    expect(decl(root.body, '--mobile-tabbar-h')).toBe('2.75rem');
    const nav = cssRules(join(src, 'styles', 'responsive-nav.css'));
    const [link] = rulesFor(nav, '.mobile-tab-bar-link', shortPhone);
    expect(decl(link.body, 'flex-direction')).toBe('row');
  });

  it('the hub tabs stop pinning, and what pinned under them moves up', () => {
    const hub = cssRules(join(src, 'components', 'app-shell', 'HubTabsNav.css'));
    const [tabs] = rulesFor(hub, '.collection-hub-tabs', short);
    expect(decl(tabs.body, 'position')).toBe('static');
    const shortRoot = rulesFor(tokens, ':root', short).find((r) => decl(r.body, '--hub-tabs-pin'));
    expect(decl(shortRoot!.body, '--hub-tabs-pin')).toBe('0px');
    // Every bar that pins beneath the hub tabs reads the token, so the short
    // block reaches it.
    const stale = all
      .filter(({ rule }) => /--hub-tabs-sticky-h/.test(decl(rule.body, 'top') ?? ''))
      .map(({ file, rule }) => `${file} ${rule.selectors.join(', ')}`);
    expect(stale, 'top: var(--hub-tabs-pin)').toEqual([]);
  });
});

describe('overlays on a short viewport', () => {
  const tokens = cssRules(join(src, 'styles', 'tokens.css'));

  it('tokens.css hands dialogs and sheets more room below 480px of height', () => {
    const [root] = rulesFor(tokens, ':root', noQuery).filter((r) => decl(r.body, '--overlay-room'));
    expect(decl(root.body, '--overlay-room')).toBe(
      'calc(var(--vh-safe) - 6rem - var(--keyboard-inset))'
    );
    expect(decl(root.body, '--sheet-room')).toBeTruthy();

    const shortRoot = rulesFor(tokens, ':root', short)
      .map((r) => r.body)
      .filter((b) => decl(b, '--overlay-room'));
    expect(shortRoot).toHaveLength(1);
    for (const token of [
      '--overlay-pad-top',
      '--overlay-pad-bottom',
      '--overlay-room',
      '--sheet-room',
    ]) {
      expect(decl(shortRoot[0], token), `${token} in the short block`).toBeTruthy();
    }
  });

  it.each([
    ['styles/modals-dialogs.css', '.modal', 'var(--overlay-room)'],
    ['styles/modals-dialogs.css', '.choice-dialog', 'var(--overlay-room)'],
    ['styles/binder-card-management.css', '.card-picker-sheet', 'var(--sheet-room)'],
  ])('%s %s caps its height with the shared token', (file, selector, cap) => {
    const [base] = rulesFor(cssRules(join(src, file)), selector, noQuery).filter((r) =>
      decl(r.body, 'max-height')
    );
    expect(decl(base.body, 'max-height')).toBe(cap);
  });

  it('no stylesheet caps an overlay with its own copy of the 6rem gap', () => {
    const copies = all
      .filter(({ file, rule }) => {
        if (file === 'styles/tokens.css') return false;
        return ['max-height', 'height'].some((p) =>
          /var\(--vh-safe\)\s*-\s*6rem/.test(decl(rule.body, p) ?? '')
        );
      })
      .map(({ file, rule }) => `${file} ${rule.selectors.join(', ')}`);
    expect(copies, 'use var(--overlay-room) so the short-viewport block reaches it').toEqual([]);
  });

  it('no overlay holds a fixed min-height taller than a short viewport can spare', () => {
    // 200px: a header, a footer and a 200px body already fill a 390px screen.
    const offenders = all
      .filter(({ rule }) => {
        if (!rule.selectors.some((s) => OVERLAY.test(s))) return false;
        const value = decl(rule.body, 'min-height');
        const n = value ? px(value) : null;
        if (n === null || n < 200) return false;
        return !rule.at.some((a) => /min-height:/.test(a));
      })
      .map(({ file, rule }) => `${file} ${rule.selectors.join(', ')}`);
    expect(offenders, 'gate it on @media (min-height: 481px) or cap it: min(300px, 40dvh)').toEqual(
      []
    );
  });

  it('the Edit card dialog keeps one scrolling column on a short viewport', () => {
    const rules = cssRules(join(src, 'styles', 'card-edit-dialog.css'));
    // Two columns each scroll on their own, with the body pinned; that needs
    // height as well as width, so the rule sits under a min-height query.
    const twoCol = rulesFor(rules, '.card-edit-layout').filter(
      (r) => decl(r.body, 'grid-template-columns') === '250px 1fr'
    );
    expect(twoCol).toHaveLength(1);
    expect(twoCol[0].at.some((a) => /min-height:\s*481px/.test(a))).toBe(true);
    const pinned = rulesFor(rules, '.card-edit-body').filter(
      (r) => decl(r.body, 'overflow') === 'hidden'
    );
    for (const r of pinned) expect(r.at.some((a) => /min-height:\s*481px/.test(a))).toBe(true);
  });
});
