// Two Power tab layout rules that only show in a browser (STYLE_GUIDE decks
// § Power tab), held here: a wrapped fold summary starts under its title, and
// the December note has air above its rule and one type size in its pair of
// controls.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const rule = (sheet: string, selector: string) => {
  const at = sheet.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return sheet.slice(at, sheet.indexOf('}', at));
};
const tab = css('../components/deck/PowerTab.css');

describe('Power tab layout', () => {
  it('never right aligns a fold summary that has wrapped', () => {
    expect(rule(tab, '.power-fold-summary')).not.toMatch(/text-align|margin-left/);
  });

  it('leaves the empty state its space above the button', () => {
    expect(rule(tab, '.power-tab .empty-state-tagline')).toContain('margin: 0 0 var(--space-3)');
  });

  it('gives the December note air and one size of control', () => {
    expect(rule(tab, '.power-head .bracket-update-notice')).toContain('margin-top');
    const notice = css('../components/deck/BracketBreakdown.css');
    expect(notice).toMatch(
      /\.bracket-update-notice-actions \.text-link,\n\.bracket-update-notice-actions \.btn-link \{[^}]*font-size/
    );
  });
});

describe('Power tab, small screens', () => {
  it('drops to one column before a tile label breaks inside a word', () => {
    expect(rule(tab, '.power-counts')).toContain('minmax(min(100%, 18ch), 1fr)');
  });

  it('wraps the odds note of an opened combo', () => {
    const combos = css('./deck-builder-combos-list.css');
    expect(rule(combos, '.deck-combos-line-body .deck-combos-row-meta')).toContain(
      'white-space: normal'
    );
  });
});
