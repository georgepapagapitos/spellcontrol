/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * The shared quantity stepper input (`.card-edit-qty-input`) stretches with
 * `flex: 1`, and its sheet (card-edit-dialog.css) loads in a lazy chunk.
 * Two inputs that reuse it at a fixed width overrode it at equal
 * specificity, so load order picked the winner: once the sheet left the boot
 * path, the printing picker's Quantity input stretched to 246px in a 300px
 * row (PR #3352 review). Each override names both classes, so it wins in any
 * load order. A sweep of every moved selector against the co-classes the
 * components render found one more tie, `.card-edit-dialog` against `.modal`
 * (max-width), made compound the same way.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('the dialog width', () => {
  it('outranks .modal by specificity, not load order', () => {
    const rules = cssRules(join(src, 'styles/card-edit-dialog.css'));
    expect(rulesFor(rules, '.card-edit-dialog')).toEqual([]);
    expect(decl(rulesFor(rules, '.modal.card-edit-dialog')[0].body, 'max-width')).toBe('780px');
  });
});

describe('quantity inputs that reuse the stepper input', () => {
  it.each([
    ['styles/binder-card-management.css', '.inline-card-search-qty-input'],
    ['components/import/ProductSearchPanel.css', '.product-qty-input'],
  ])('%s %s outranks .card-edit-qty-input', (file, own) => {
    const rules = cssRules(join(src, file));
    expect(rulesFor(rules, own), `a bare ${own} rule ties with the shared one`).toEqual([]);
    const [rule] = rulesFor(rules, `.card-edit-qty-input${own}`);
    expect(decl(rule.body, 'flex')).toBe('0 0 auto');
    expect(decl(rule.body, 'width')).toBeTruthy();
  });
});
