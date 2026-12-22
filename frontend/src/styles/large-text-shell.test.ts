/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

// Guard (E1164): the shell reflows at 200% text on a 320px phone and at 400%
// zoom on a 1280px desktop (WCAG 1.4.4 / 1.4.10, STYLE_GUIDE § Responsive,
// "Large text reflows"). On main the recovery banner stacked one word per
// line, the tab bar cut its labels mid-word ("COLLEC"), and a hub's header row
// (fixed height, nowrap) printed "Collection" one letter per line. The banner
// has its own test (recovery-banner-phone.test.ts); this one holds the rest.
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..');
const read = (p: string) => readFileSync(join(src, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : []
  );
}

/** The body of the first top-level rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string | undefined {
  let i = 0;
  while ((i = css.indexOf(selector, i)) !== -1) {
    const open = css.indexOf('{', i);
    if (css.slice(i + selector.length, open).trim() === '') {
      return css.slice(open + 1, css.indexOf('}', open));
    }
    i += selector.length;
  }
  return undefined;
}

describe('large text in the shell', () => {
  it('the page column is the named container large-text layouts ask', () => {
    const body = ruleBody(read('styles/base-layout.css'), '.page-container .app-main');
    expect(body).toMatch(/container:\s*page\s*\/\s*inline-size/);
  });

  it('every page-container query uses the one large-text threshold', () => {
    // One convention, so "large text on a phone" means the same thing on
    // every screen: 17em of the page's own text.
    const queries: string[] = [];
    for (const f of cssFiles(src)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/@container page \(([^)]*)\)/g)) {
        queries.push(`${relative(src, f)}: ${m[1]}`);
      }
    }
    expect(queries.length).toBeGreaterThan(5);
    expect(queries.filter((q) => !q.endsWith(': max-width: 17em'))).toEqual([]);
  });

  it('a tab bar label swaps on its own cell, not the viewport width', () => {
    const nav = read('styles/responsive-nav.css');
    expect(ruleBody(nav, '.mobile-tab-bar-link')).toMatch(
      /container:\s*tab-cell\s*\/\s*inline-size/
    );
    // The cell, in em of its own text: a viewport query never sees 200% text.
    expect(nav).toMatch(
      /@container tab-cell \(max-width: [\d.]+em\)\s*\{[^}]*\.mobile-tab-bar-label-long/
    );
    expect(nav).not.toMatch(/@media \(max-width: 420px\)/);
  });

  it("a hub's header takes two rows under large text, on every tab alike", () => {
    // `height: auto` wrapped only the tabs that have actions, so the strip sat
    // 56px lower on those (nightly journey, phone at 24px).
    const nav = read('components/app-shell/HubTabsNav.css');
    const at = nav.indexOf('@container page (max-width: 17em)');
    expect(at).toBeGreaterThan(-1);
    const block = nav.slice(at, nav.indexOf('}', at));
    expect(block).toContain('.hub-page:not(.hub-page--play) > .page-header');
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).toMatch(/height:\s*calc\(/);
    expect(block).not.toMatch(/height:\s*auto/);
    // The second row is as tall as the tallest a header button gets: 44px
    // reserved, under a 66px button, ran the buttons under the strip.
    const row = /max\(var\(--touch-target\),\s*var\(--control-h\)\)/;
    expect(block).toMatch(new RegExp(`--hub-actions-h:\\s*${row.source}`));
    expect(block).toMatch(/\+\s*var\(--hub-actions-h\)/);
    expect(
      ruleBody(nav.slice(at), '.hub-page:not(.hub-page--play) > .page-header .pill-btn')
    ).toMatch(new RegExp(`min-height:\\s*${row.source}`));
    expect(ruleBody(read('styles/binder-hero.css'), '.page-header-actions')).toMatch(
      /flex-wrap:\s*wrap/
    );
  });

  it('a tag description breaks inside a long word rather than clipping it', () => {
    for (const [file, selector] of [
      ['pages/TagsPage.css', '.tags-row-desc'],
      ['components/card/CardOtagsSheet.css', '.card-otags-desc'],
    ]) {
      expect(ruleBody(read(file), selector)).toMatch(/overflow-wrap:\s*anywhere/);
    }
  });

  it('the page title grows with the text size, never on vw alone', () => {
    const body = ruleBody(read('styles/binder-hero.css'), '.binder-hero-name') ?? '';
    expect(body).toMatch(/font-size:\s*max\(var\(--text-xl\),/);
  });
});
