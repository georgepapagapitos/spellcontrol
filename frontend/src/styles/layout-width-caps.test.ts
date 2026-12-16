/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * STYLE_GUIDE § Width caps: content that reads better narrow keeps a
 * `max-width` on its root, left-aligned under its title, inside the one 1400px
 * page frame. The layout audit of 2026-12-15 found three pages stretched to
 * the frame instead: the /bracket paste box at 1400px for lines like
 * "1 Sol Ring" (L5), Play history with "63% over 8" 1180px from its deck and
 * each game's second player at the halfway mark (L3), and trade offers with a
 * card 470px from its price (L16).
 */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const noQuery = (at: string[]) => at.length === 0;
const rem = (v: string | undefined) => Number(/^([\d.]+)rem$/.exec(v ?? '')?.[1] ?? NaN);

describe('width caps on read-narrow pages', () => {
  it.each([
    ['pages/BracketCheckerPage.css', '.bracket-check', 48],
    ['styles/play-history-inline.css', '.play-history', 60],
    ['components/trade/TradeOfferList.css', '.trade-offer-card:not(.is-compact)', 56],
  ])('%s caps %s at a reading width', (file, selector, ceiling) => {
    const [rule] = rulesFor(cssRules(join(src, file)), selector, noQuery);
    const cap = rem(decl(rule.body, 'max-width'));
    expect(cap).toBeGreaterThan(30);
    expect(cap).toBeLessThanOrEqual(ceiling);
    // Left-aligned under the title: never centered in the frame.
    expect(decl(rule.body, 'margin-inline') ?? '').not.toContain('auto');
    expect(decl(rule.body, 'margin') ?? '').not.toContain('auto');
  });

  it("a game's players sit side by side, not split across the row", () => {
    const rules = cssRules(join(src, 'styles', 'play-history-inline.css'));
    const [rule] = rulesFor(rules, '.play-history-players', noQuery);
    const cols = decl(rule.body, 'grid-template-columns') ?? '';
    // auto-fit + 1fr stretched two players to half the row each.
    expect(cols).toMatch(/^repeat\(auto-fill, minmax\(\S+, [\d.]+rem\)\)$/);
  });

  it('a four-player pod sits four across or two by two, never three and one', () => {
    const rules = cssRules(join(src, 'styles', 'play-history-inline.css'));
    const pod = rulesFor(rules, '.play-history-players:has(> li:nth-child(4):last-child)', (at) =>
      at.some((q) => q.startsWith('@container play-history-item'))
    );
    const counts = pod.map(
      (r) => /^repeat\((\d+),/.exec(decl(r.body, 'grid-template-columns') ?? '')?.[1]
    );
    expect(counts.sort()).toEqual(['2', '4']);
    const item = rulesFor(rules, '.play-history-item', noQuery)[0];
    expect(decl(item.body, 'container')).toBe('play-history-item / inline-size');
  });
});
