/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * A no-match empty state quotes the query back ("No cards match “…”."), so a
 * long query with no spaces is part of its heading. The review of #3354 found
 * one 1,427px wide in a 288px column on the deck search and 1,288px on
 * /search, at 320px. The primitive wraps anywhere, so no host can overflow it,
 * and the account-load heading that stands in for "not found" does too.
 */
const here = dirname(fileURLToPath(import.meta.url));

describe('a quoted query never overflows its state', () => {
  it('the EmptyState block breaks a spaceless query anywhere', () => {
    const [rule] = rulesFor(cssRules(join(here, 'tooltip-legend.css')), '.empty-state');
    expect(rule, '.empty-state rule').toBeTruthy();
    expect(decl(rule.body, 'overflow-wrap')).toBe('anywhere');
  });

  it('the failed-account heading breaks anywhere too', () => {
    const [rule] = rulesFor(
      cssRules(join(here, 'load-failure-strip.css')),
      '.not-found-load-title'
    );
    expect(rule).toBeTruthy();
    expect(decl(rule.body, 'overflow-wrap')).toBe('anywhere');
  });
});
