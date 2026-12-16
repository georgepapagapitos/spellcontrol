/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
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

  // A row whose ⋮ wrapped alone left its Rematch flush right, 74px off the
  // others (320px, PR #3352 review): the actions wrap as one unit.
  it('keeps the actions together at the right of their line', () => {
    expect(rulesFor(rules, '.play-history-head > .pill-btn')).toEqual([]);
    const [actions] = rulesFor(rules, '.play-history-actions');
    expect(decl(actions.body, 'margin-left')).toBe('auto');
    expect(decl(actions.body, 'flex-wrap') ?? 'nowrap').toBe('nowrap');
    const tsx = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'pages', 'play', 'HistoryTab.tsx'),
      'utf8'
    );
    // Every head's button sits inside the actions unit.
    expect(tsx.match(/className="play-history-actions"/g)).toHaveLength(2);
  });
});
