/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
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
    // auto-fill keeps the empty tracks, so two players sit at the left of a
    // wide card; auto-fit + 1fr stretched them to half the row each.
    const m = /^repeat\(auto-fill, minmax\(min\((\d+)px, 100%\), 1fr\)\)$/.exec(cols);
    expect(m).not.toBeNull();
    // Two columns wherever two 180px columns fit (372px of game card, a
    // 430px phone), as on main: a 16rem ceiling on the track had pushed that
    // to 524px and stacked every phone's two-player game.
    const gap = 12; // --space-3, the column gap
    expect(2 * Number(m![1]) + gap).toBe(372);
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
    // The two-by-two band starts where two columns fit and ends where four do.
    const twoByTwo = pod.find((r) =>
      decl(r.body, 'grid-template-columns')?.startsWith('repeat(2,')
    );
    expect(twoByTwo!.at.join(' ')).toContain('372px <= width < 756px');
    const item = rulesFor(rules, '.play-history-item', noQuery)[0];
    expect(decl(item.body, 'container')).toBe('play-history-item / inline-size');
  });

  it('both sides of a capped trade offer clear the art step, so their art matches', () => {
    const tokens = readFileSync(join(src, 'styles', 'tokens.css'), 'utf8');
    const space = (n: number) =>
      16 * Number(new RegExp(`--space-${n}:\\s*([\\d.]+)rem`).exec(tokens)![1]);
    const rules = cssRules(join(src, 'components', 'trade', 'TradeOfferList.css'));
    const cap =
      16 *
      rem(
        decl(rulesFor(rules, '.trade-offer-card:not(.is-compact)', noQuery)[0].body, 'max-width')
      );
    const card = rulesFor(rules, '.trade-offer-card', noQuery)[0];
    expect(decl(card.body, 'padding')).toBe('var(--space-3)');
    // Side by side: the sides' gap and the right side's rule (padding + 1px).
    const wide = (at: string[]) => at.some((q) => q.includes('trade-offer (min-width: 36rem)'));
    expect(decl(rulesFor(rules, '.trade-offer-sides', wide)[0].body, 'gap')).toBe('var(--space-5)');
    const rule = rulesFor(
      rules,
      '.trade-offer-card:not(.is-compact) .trade-offer-side + .trade-offer-side',
      wide
    )[0];
    expect(decl(rule.body, 'padding-left')).toBe('var(--space-5)');
    const track = (cap - 2 * space(3) - space(5)) / 2;
    const rightSide = track - space(5) - 1;
    const step = rules.find(
      (r) =>
        r.selectors.includes('.trade-offer-side-cards') &&
        r.at.some((q) => q.startsWith('@container trade-side'))
    )!;
    const threshold = 16 * Number(/min-width:\s*([\d.]+)rem/.exec(step.at.join(' '))![1]);
    expect(rightSide).toBeGreaterThanOrEqual(threshold);
  });
});
