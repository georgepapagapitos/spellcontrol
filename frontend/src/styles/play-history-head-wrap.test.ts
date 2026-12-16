/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * A game's head row (format, mode, date, Rematch, ⋮, Remove) needs more than
 * the card at 390px. It did not wrap, so the ⋮ and Remove ran past the card's
 * edge and Rematch moved 8px with the mode badge's width (viewport audit round
 * 2, P3-15, 2026-12-16). It wraps, and Rematch keeps right on its line.
 */
const rules = cssRules(join(dirname(fileURLToPath(import.meta.url)), 'play-history-inline.css'));

describe('play history game head', () => {
  it('wraps instead of running past the card', () => {
    const [head] = rulesFor(rules, '.play-history-head');
    expect(decl(head.body, 'flex-wrap')).toBe('wrap');
  });

  it('keeps Rematch at the right of its line', () => {
    const [btn] = rulesFor(rules, '.play-history-head > .pill-btn');
    expect(decl(btn.body, 'margin-left')).toBe('auto');
  });
});
