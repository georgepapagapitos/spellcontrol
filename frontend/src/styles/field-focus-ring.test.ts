/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * A text field showed focus by re-tinting its 0.5px border to the accent,
 * which measured 1.5 to 2.4:1 against the resting border: hard to see, and
 * under WCAG 1.4.11's 3:1 for a focus indicator (viewport audit round 2,
 * P2-4, 2026-12-16). Every field now takes the standard 2px accent ring
 * (STYLE_GUIDE § Accessibility); a field whose frame is a wrapper rings the
 * wrapper. The boundary itself is held to 3:1 in themes-contrast.test.ts.
 */
const styles = dirname(fileURLToPath(import.meta.url));
const ring = (body: string) => {
  expect(decl(body, 'outline')).toBe('2px solid var(--accent)');
  expect(decl(body, 'outline-offset')).toBe('2px');
};

describe('text field focus ring', () => {
  it('every field gets the ring from the shared input rule', () => {
    // cssRules splits a selector list on every comma, :is() arguments included.
    const rules = cssRules(join(styles, 'forms-banners.css')).filter((r) => {
      const sel = r.selectors.join(', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
      return sel.startsWith(':is(select, textarea, input') && sel.endsWith(':focus-visible');
    });
    expect(rules).toHaveLength(1);
    ring(rules[0].body);
  });

  it('the SearchPill rings the pill and keeps its input bare', () => {
    const rules = cssRules(join(styles, 'search-controls.css'));
    const [pill] = rulesFor(rules, '.search-pill:has(> input:focus-visible)');
    ring(pill.body);
    const [input] = rulesFor(rules, '.search-pill > input:focus-visible');
    expect(decl(input.body, 'outline')).toBe('none');
  });

  it('the field edges are --border-strong, the token held to 3:1', () => {
    expect(
      decl(
        rulesFor(cssRules(join(styles, 'search-controls.css')), '.search-pill')[0].body,
        'border'
      )
    ).toBe('0.5px solid var(--border-strong)');
    const input = cssRules(join(styles, 'forms-banners.css')).find((r) =>
      r.selectors.includes("input[type='text']")
    );
    expect(decl(input!.body, 'border')).toBe('0.5px solid var(--border-strong)');
    const formInput = rulesFor(
      cssRules(join(styles, '..', 'components', 'shared', 'form.css')),
      '.form-input'
    )[0];
    expect(decl(formInput.body, 'border')).toBe('1px solid var(--border-strong)');
  });
});
