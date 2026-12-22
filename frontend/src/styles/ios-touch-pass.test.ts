import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Faults an iPhone showed that no desktop browser does (2026-12-22 Safari
// pass). Read from the source: none of them can be reproduced in happy-dom.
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

describe('a phone on its side', () => {
  it('keeps the page gutter, and all that mirrors it, out of the Dynamic Island', () => {
    expect(values('styles/base-layout.css', '.app-main', '--page-gutter')).toEqual([
      { media: '', value: 'max(var(--gutter), var(--safe-left), var(--safe-right))' },
    ]);
  });

  it('keeps the recovery banner, outside the scroller, out of it too', () => {
    const paddings = values('styles/modals-dialogs.css', '.recovery-banner', 'padding');
    expect(paddings).toHaveLength(2);
    for (const { value } of paddings) {
      expect(value).toContain('var(--safe-left)');
      expect(value).toContain('var(--safe-right)');
    }
  });
});

describe('a long press selects nothing on a surface that answers to one', () => {
  it.each([
    ['components/shared/CtxMenuShell.css', '.ctx-menu', ''],
    ['components/shared/CtxMenuShell.css', '.ctx-menu-sheet', ''],
    ['styles/playtest.css', '.playtest-board', '(pointer: coarse)'],
    ['playtest/components/OpeningHandSheet.css', '.playtest-opening-card', ''],
    ['styles/deck-builder-decks-index.css', '.decks-index-card-link', '(pointer: coarse)'],
  ])('%s %s', (file, selector, media) => {
    // iOS Safari still reads only the prefixed property (the build adds it,
    // the dev server does not).
    for (const prop of ['user-select', '-webkit-user-select']) {
      expect(values(file, selector, prop)).toContainEqual({ media, value: 'none' });
    }
  });
});

describe('inside those surfaces', () => {
  it.each([
    ['components/shared/CtxMenuShell.css', '.ctx-menu :is(input, textarea, [contenteditable])', ''],
    [
      'components/shared/CtxMenuShell.css',
      '.ctx-menu-sheet :is(input, textarea, [contenteditable])',
      '',
    ],
    [
      'styles/playtest.css',
      '.playtest-board :is(input, textarea, [contenteditable])',
      '(pointer: coarse)',
    ],
    ['styles/playtest.css', '.playtest-board .playtest-log-dock__body', '(pointer: coarse)'],
    ['styles/playtest.css', '.playtest-board .playtest-log-body', '(pointer: coarse)'],
  ])('%s %s still selects', (file, selector, media) => {
    for (const prop of ['user-select', '-webkit-user-select']) {
      expect(values(file, selector, prop)).toEqual([{ media, value: 'text' }]);
    }
  });
});

describe('the card preview at rest', () => {
  it('is tall enough on touch for its whole header, action row included', () => {
    // 44 handle + 23 name + 24 type + 52 context + 56 actions + 12 pad = 211px.
    expect(
      values('styles/footer-card-preview.css', '.card-preview-sheet', '--pv-peek-min')
    ).toEqual([
      { media: '', value: 'calc(188px + var(--safe-bottom))' },
      { media: '(pointer: coarse)', value: 'calc(6rem + 116px + var(--safe-bottom))' },
    ]);
  });
});

describe('text on its own ground', () => {
  it('lights the plain mana-value coin, whose ground is dark in every theme', () => {
    expect(values('styles/playtest.css', '.playtest-hand__mv--plain', 'color')).toEqual([
      { media: '', value: 'var(--art-scrim-text)' },
    ]);
  });
});

describe('a deck name of one unbroken word', () => {
  it.each(['.playtest-opening-back__label', '.playtest-opening-titleRow .card-picker-title'])(
    'is one ellipsed line on the opening hand: %s',
    (selector) => {
      const file = 'playtest/components/OpeningHandSheet.css';
      expect(values(file, selector, 'text-overflow')).toEqual([{ media: '', value: 'ellipsis' }]);
      expect(values(file, selector, 'min-width')).toEqual([{ media: '', value: '0' }]);
    }
  );

  it('cannot widen the takeover past the screen', () => {
    const file = 'playtest/components/OpeningHandSheet.css';
    expect(values(file, '.is-takeover .card-picker-header', 'max-width')).toContainEqual({
      media: '',
      value: '100%',
    });
  });

  it('wraps in the game menu row', () => {
    expect(
      values(
        'playtest/components/GameMenuSheet.css',
        '.playtest-game-menu__item-label',
        'overflow-wrap'
      )
    ).toEqual([{ media: '', value: 'anywhere' }]);
  });
});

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

  it('takes the floating scan button off the toolbar', () => {
    expect(at('styles/responsive-nav.css', '.scan-fab-btn', 'display')).toBe('none');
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
