import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Safari's page zoom on an iPhone (E1188): 150% is a 262 x 450 viewport, and
// before 18.4 there is no `page` container. Read from the source: happy-dom
// has no layout.
const SRC = join(__dirname, '..');

/** Every value `prop` gets on `selector`, with the @media it sits in ('' = none). */
function values(file: string, selector: string, prop: string) {
  const found: { media: string; value: string }[] = [];
  postcss.parse(readFileSync(join(SRC, file), 'utf8')).walkRules((rule: Rule) => {
    if (!rule.selectors.includes(selector)) return;
    const parent = rule.parent;
    const media = parent?.type === 'atrule' ? (parent as postcss.AtRule).params : '';
    rule.walkDecls(prop, (d) => void found.push({ media, value: d.value.replace(/\s+/g, ' ') }));
  });
  return found;
}

// 150% page zoom on an iPhone is a 262 x 450 viewport.
describe('a short upright screen', () => {
  const short = '(height <= 32rem) and (orientation: portrait)';
  const at = (file: string, selector: string, prop: string) =>
    values(file, selector, prop).find((v) => v.media === short)?.value;

  it('lets the opening hand scroll instead of squeezing it', () => {
    const file = 'playtest/components/OpeningHandSheet.css';
    const phone = '(max-width: 599px) and (orientation: portrait)';
    const on = (selector: string, prop: string) =>
      values(file, selector, prop).find((v) => v.media === phone)?.value;
    expect(on('.is-takeover .playtest-opening-sheet', 'overflow-y')).toBe('auto');
    expect(on('.is-takeover .playtest-opening-sheet', 'justify-content')).toBe('safe center');
    expect(on('.is-takeover .playtest-opening-sheet > *', 'flex-shrink')).toBe('0');
  });

  it('keeps the pinned email banner to one line', () => {
    expect(at('styles/modals-dialogs.css', '.recovery-banner-why', 'position')).toBe('absolute');
  });

  it('drops the scan button only where Add cards is on the same screen', () => {
    const file = 'styles/responsive-nav.css';
    expect(at(file, '.scan-fab-btn.has-add-cards', 'display')).toBe('none');
    expect(at(file, '.scan-fab-btn', 'display')).toBeUndefined();
  });

  it('gives the button a row of its own everywhere else', () => {
    const file = 'styles/responsive-nav.css';
    const root = '.scan-fab-root:has(.scan-fab-btn:not(.has-add-cards))';
    expect(at(file, root, 'position')).toBe('static');
    expect(at(file, '.scan-fab-root .scan-fab-btn.is-tucked', 'visibility')).toBe('visible');
    // The row sits where the DOM puts it, so that has to be above the tab bar.
    const layout = readFileSync(join(SRC, 'components/app-shell/Layout.tsx'), 'utf8');
    expect(layout.indexOf('<ScanFab')).toBeLessThan(layout.indexOf('<MobileTabBar'));
  });

  it('keeps no empty room under the list, where the button covers none of it', () => {
    const shell = '.app-shell:has(> .scan-fab-root .scan-fab-btn) .app-main';
    expect(values('styles/responsive-nav.css', shell, 'padding-bottom')).toEqual([
      { media: short, value: 'var(--space-6)' },
    ]);
  });

  it('wraps the deck sort bar rather than shrink the sort to a letter', () => {
    const bar = '.decks-index-sort-bar > .toolbar-popover';
    const tall = '(height <= 36rem) and (orientation: portrait)';
    const found = values('styles/deck-builder-decks-index.css', bar, 'flex');
    expect(found.find((v) => v.media === tall)?.value).toBe('1 1 6em');
  });
});

describe('a hub header on a zoomed phone', () => {
  it('keeps its two buttons on the title row', () => {
    const actions = '.hub-page > .page-header .page-header-actions';
    expect(values('components/app-shell/HubTabsNav.css', actions, 'flex-wrap')).toEqual([
      { media: '(max-width: 599px)', value: 'nowrap' },
    ]);
  });
});
