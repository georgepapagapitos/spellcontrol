/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * On a phone on its side (844 x 390) the /search title, its intro line and the
 * pill filled the height, so a no-match answer sat under the fold (E1164
 * review). While a query runs on a short viewport, the intro steps aside and
 * the empty state drops its tall top pad.
 */
const rules = cssRules(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'pages', 'SearchPage.css')
);
const short = (sel: string) =>
  rulesFor(rules, sel).filter((r) => r.at.some((a) => /height\s*<=\s*480px/.test(a)));

describe('/search keeps its answer on a short screen', () => {
  it('hides the landing intro while searching', () => {
    const [rule] = short('.search-page--searching .search-page-sub');
    expect(rule, 'a (height <= 480px) rule for the intro').toBeTruthy();
    expect(decl(rule.body, 'display')).toBe('none');
  });

  it('trims the no-match state top pad while searching', () => {
    const [rule] = short('.search-page--searching .inline-card-search .empty-state');
    expect(rule).toBeTruthy();
    expect(decl(rule.body, 'padding-top')).toBe('var(--space-3)');
  });
});
