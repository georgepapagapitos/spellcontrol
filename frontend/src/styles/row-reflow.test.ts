/// <reference types="node" />
// Guard: a row too narrow for its figures reflows instead of running off
// (STYLE_GUIDE cards-collection § "Rows and tiles survive their data"; board
// E1165, round 2).
//
// WHY. At 200% text on a 360px phone the data variants
// (pages/catalog/data-variants.ts) showed:
// - a collection row with a 5-digit price pushing its price and its menu past
//   the screen (the page grew to 548px);
// - a Discover list tile cutting the deck name to "Go…" and clipping the
//   owner's handle with no ellipsis;
// - a no-art grid tile running the longest card name off its top and bottom;
// - a set chip cut to "P" for PLG21.
// Each fix keys off the row's own width (a named container), never the
// viewport, and a threshold in rem, so 100% text is unchanged and large text
// reflows wherever the row is narrow. happy-dom does not lay out; the widths
// are checked in a real browser by the ui-audit data-variant harness.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from '../test/css-rules';

const here = dirname(fileURLToPath(import.meta.url));
const sheet = (rel: string) => cssRules(join(here, rel));

/** The body of `selector` inside a query whose prelude contains `at`, or outside any when `at` is ''. */
function ruleIn(file: string, at: string, selector: string): string {
  const hits = sheet(file).filter(
    (r) =>
      r.selectors.includes(selector) &&
      (at === '' ? r.at.length === 0 : r.at.some((a) => a.includes(at)))
  );
  return hits.map((r) => r.body).join(';');
}

const COLLECTION = 'collection.css';
// The row's own layout rules load with its chunk, off the boot path.
const ROW = '../components/shared/CardRow.css';
const TILE = '../components/shared/CardGridCell.css';
const NARROW_ROW = '@container card-row (max-width: 15rem)';

describe('a collection row too narrow for its figures', () => {
  it('the list row is a named container, queried in rem so 100% text is spared', () => {
    expect(
      decl(ruleIn(ROW, '', '.collection-list-row:not(.collection-table-row)'), 'container')
    ).toBe('card-row / inline-size');
    expect(sheet(ROW).flatMap((r) => r.at)).toContain(NARROW_ROW);
  });

  it('the figures have no box of their own until the row is narrow', () => {
    expect(decl(ruleIn(ROW, '', '.collection-list-figures'), 'display')).toBe('contents');
  });

  it('a list row moves its figures to a full-width line of their own that wraps', () => {
    const figures = ruleIn(
      ROW,
      NARROW_ROW,
      '.collection-list:not(.is-compact) .collection-list-figures'
    );
    expect(decl(figures, 'display')).toBe('flex');
    expect(decl(figures, 'flex-wrap')).toBe('wrap');
    expect(decl(figures, 'justify-content')).toBe('flex-end');
    expect(decl(figures, 'grid-row')).toBe('3');
    expect(decl(figures, 'grid-column')).toBe('1 / -1');
  });

  // A fixed 15rem query never fired at 100% text, so a 7-digit total ran
  // into the compact row's padding on a 360px phone. The row wraps on its
  // content instead (the #3353 pattern), at every text size.
  it('a compact row wraps whenever its content does not fit, with no threshold', () => {
    const row = ruleIn(ROW, '', '.collection-list.is-compact .collection-list-row');
    expect(decl(row, 'flex-wrap')).toBe('wrap');
    const right = ruleIn(ROW, '', '.collection-list.is-compact .collection-list-right');
    expect(decl(right, 'flex-wrap')).toBe('wrap');
    expect(decl(right, 'max-width')).toBe('100%');
    expect(
      sheet(ROW)
        .flatMap((r) => r.at)
        .filter((a) => a.includes('card-list'))
    ).toEqual([]);
    // Only the name's floor and the figures decide the wrap; a long cost
    // still clips on one line, as it did before.
    const cost = ruleIn(
      ROW,
      '',
      '.collection-list.is-compact .collection-list-row > .mana-cost-row'
    );
    expect(decl(cost, 'flex')).toBe('1000 1 0');
    expect(decl(cost, 'max-width')).toBe('max-content');
  });

  it('quantity and price never break inside themselves', () => {
    expect(decl(ruleIn(COLLECTION, '', '.collection-list-price'), 'white-space')).toBe('nowrap');
    expect(decl(ruleIn(COLLECTION, '', '.collection-list-qty'), 'white-space')).toBe('nowrap');
  });

  it('a set code is never cut, and a narrow meta line wraps rather than cutting a chip', () => {
    expect(decl(ruleIn(COLLECTION, '', '.card-list-set-code'), 'flex-shrink')).toBe('0');
    expect(
      decl(
        ruleIn(ROW, NARROW_ROW, '.collection-list:not(.is-compact) .collection-list-meta'),
        'flex-wrap'
      )
    ).toBe('wrap');
  });

  // "Chinese (Simplified)" was clipped to "Chinese (Si" with no ellipsis in
  // a narrow phone row at 200% text.
  it('a language name is whole on one line or ends in an ellipsis, never a hard clip', () => {
    const lang = ruleIn(ROW, '', '.card-list-language');
    expect(decl(lang, 'white-space')).toBe('nowrap');
    expect(decl(lang, 'text-overflow')).toBe('ellipsis');
    expect(decl(lang, 'overflow')).toBe('hidden');
    expect(decl(lang, 'max-width')).toBe('100%');
    // Never shrinks to nothing: a letter and the ellipsis stay.
    expect(decl(lang, 'min-width')).toBe('min(1.6em, 100%)');
  });
});

// A cost cut at its cell sliced a symbol at the edge (PR #3357 review). The
// cell is one line tall and wraps, so a symbol that doesn't fit drops whole
// to a hidden second line; it is never narrower than one symbol. Checked in
// a real browser: Niv-Mizzet, Parun and Stormkeld Vanguard rows are
// pixel-identical to main at 360 compact, 360 list, 820 and 1440.
describe('a mana cost cut at its cell drops whole symbols', () => {
  const COST = '.collection-list-row > .mana-cost-row';

  it('the cell and each face wrap, one line tall, the next line pushed past it', () => {
    for (const sel of [COST, `${COST} > .mana-cost-face`]) {
      const body = sheet(ROW)
        .filter((r) => r.at.length === 0 && r.selectors.includes(sel))
        .map((r) => r.body)
        .join(';');
      expect(decl(body, 'flex-wrap'), sel).toBe('wrap');
      expect(decl(body, 'row-gap'), sel).toBe('1lh');
    }
    const cell = sheet(ROW)
      .filter((r) => r.at.length === 0 && r.selectors.includes(COST))
      .map((r) => r.body)
      .join(';');
    expect(decl(cell, 'height')).toBe('max(1.3em, 1lh)');
    expect(decl(cell, 'overflow')).toBe('hidden');
  });

  it('is never narrower than one symbol, in the flow row and the phone grid', () => {
    for (const sel of [
      `${COST}:not(:empty)`,
      `.collection-list:not(.is-compact) ${COST}:not(:empty)`,
    ])
      expect(decl(ruleIn(ROW, '', sel), 'min-width'), sel).toBe('1.3em');
  });
});

describe('a no-art grid tile clamps its name to the lines that fit', () => {
  it('the placeholder asks its own height', () => {
    expect(decl(ruleIn(TILE, '', '.collection-grid-placeholder--clamped'), 'container')).toBe(
      'grid-placeholder / size'
    );
  });

  // The search results and the set page render a `.collection-grid-placeholder`
  // of their own without CardGridCell. A rule on the shared class in this
  // chunk's sheet styled theirs only once a CardGridCell had loaded, and size
  // containment took its height from nothing (PR #3357 review).
  it('styles only its own placeholder, never the shared class', () => {
    const shared = sheet(TILE).filter((r) =>
      r.selectors.some(
        (s) => /\.collection-grid-placeholder(?![-\w])/.test(s) && !s.includes('--clamped')
      )
    );
    expect(shared.map((r) => r.selectors.join(', '))).toEqual([]);
    const tsx = readFileSync(join(here, '../components/shared/CardGridCell.tsx'), 'utf8');
    expect(tsx).toMatch(/collection-grid-placeholder collection-grid-placeholder--clamped/);
  });

  // The clamped name's last line ran under the ×2 chip. A tile with a foot
  // keeps the chip's strip: the foot's inset, one chip of each size, a gap.
  it('a tile with a foot keeps the chip strip clear of the name', () => {
    expect(
      decl(ruleIn(TILE, '', '.collection-grid-placeholder--clamped.has-foot'), 'padding-block-end')
    ).toBe('calc(var(--space-1-5) + var(--text-xs) + 3 * var(--space-1))');
    for (const [size, text] of [
      ['grid-2x', '--text-base'],
      ['grid-3x', '--text-lg'],
    ])
      expect(
        decl(
          ruleIn(
            TILE,
            '',
            `.collection-grid-item.${size} .collection-grid-placeholder--clamped.has-foot`
          ),
          'padding-block-end'
        )
      ).toContain(text);
    const tsx = readFileSync(join(here, '../components/shared/CardGridCell.tsx'), 'utf8');
    expect(tsx).toMatch(/corner \|\| badges \? ' has-foot' : ''/);
  });

  it('the name is clamped with an ellipsis, fewer lines as the tile gets shorter', () => {
    const name = ruleIn(TILE, '', '.collection-grid-placeholder-name');
    expect(decl(name, 'overflow')).toBe('hidden');
    expect(decl(name, '-webkit-line-clamp')).toBe('8');
    const clamps = sheet(TILE)
      .filter(
        (r) =>
          r.selectors.includes('.collection-grid-placeholder-name') &&
          r.at.some((a) => a.startsWith('@container grid-placeholder'))
      )
      .map((r) => Number(decl(r.body, '-webkit-line-clamp')));
    expect(clamps).toEqual([6, 4, 2, 1]);
  });
});

describe('a Discover list tile on a narrow tile', () => {
  const FILE = '../components/decks/DiscoverDeckTile.css';
  const NARROW = '@container deck-tile (max-width: 15rem)';

  it('is a named container', () => {
    expect(decl(ruleIn(FILE, '', '.decks-index-list.is-list .discover-tile'), 'container')).toBe(
      'deck-tile / inline-size'
    );
  });

  it('stacks the art above and gives the name the full width and two lines', () => {
    expect(
      decl(ruleIn(FILE, NARROW, '.decks-index-list.is-list .discover-tile-link'), 'flex-direction')
    ).toBe('column');
    const name = ruleIn(
      FILE,
      NARROW,
      '.decks-index-list.is-list .discover-tile .decks-index-card-name > span:first-child'
    );
    expect(decl(name, '-webkit-line-clamp')).toBe('2');
    expect(decl(name, 'white-space')).toBe('normal');
  });

  it('the stacked art keeps clear of the like and bookmark corner', () => {
    const art = ruleIn(
      FILE,
      NARROW,
      '.decks-index-list.is-list .discover-tile-link .decks-index-card-art'
    );
    expect(decl(art, 'align-self')).toBe('flex-start');
    expect(decl(art, 'width')).toBeUndefined();
  });

  // A long unbroken name ran under the heart and the bookmark, which sit in
  // the top corner level with it (PR #3357 review). The name keeps the
  // pair's strip beyond the ⋮ room the link already reserves; stacked, the
  // art row holds the corner and the name gets the width back.
  it('the name ends before the like and bookmark buttons', () => {
    const NAME = '.decks-index-list.is-list .discover-tile .decks-index-card-name';
    expect(decl(ruleIn(FILE, '', NAME), 'padding-inline-end')).toBe(
      'calc(var(--menu-btn) / 2 + var(--space-2) + var(--space-1))'
    );
    // The icon the reservation counts to is 16px in both buttons.
    for (const f of ['LikeButton', 'BookmarkButton'])
      expect(readFileSync(join(here, `../components/decks/${f}.tsx`), 'utf8')).toMatch(
        /size = 16\b/
      );
    expect(decl(ruleIn(FILE, NARROW, NAME), 'padding-inline-end')).toBe('0');
    // The reservation counts each button as one ⋮: the two stay the same
    // size, fine (1.9rem) and coarse (the 44px touch target).
    const like = cssRules(join(here, '../components/decks/LikeButton.css'));
    const btn = (at: string) =>
      like
        .filter(
          (r) =>
            r.selectors.includes('.tile-action-btn') &&
            (at ? r.at.some((a) => a.includes(at)) : r.at.length === 0)
        )
        .map((r) => decl(r.body, 'width'))
        .filter(Boolean);
    expect(btn('')).toEqual(['1.9rem']);
    expect(btn('pointer: coarse')).toEqual(['44px']);
    const index = sheet('deck-builder-decks-index.css');
    const menu = (coarse: boolean) =>
      index
        .filter(
          (r) =>
            r.selectors.includes('.decks-index-card') &&
            r.at.some((a) => a.includes('pointer: coarse')) === coarse
        )
        .map((r) => decl(r.body, '--menu-btn'))
        .filter(Boolean);
    expect(menu(false)).toEqual(['1.9rem']);
    expect(menu(true)).toEqual(['var(--touch-target)']);
    expect(
      decl(
        sheet('tokens.css').find((r) => r.selectors.includes(':root'))?.body ?? '',
        '--touch-target'
      )
    ).toBe('44px');
  });

  it("the owner's handle ends in an ellipsis", () => {
    const span = ruleIn(FILE, '', '.decks-index-list.is-list .discover-tile-owner > span');
    expect(decl(span, 'text-overflow')).toBe('ellipsis');
    expect(decl(span, 'white-space')).toBe('nowrap');
    expect(decl(span, 'overflow')).toBe('hidden');
  });
});

describe('Home movers keep a 5-digit move on its line at 200% text', () => {
  const FILE = '../components/home/PriceMoversCard.css';

  it('the thumb gives back room as the text grows, unchanged at 100%', () => {
    expect(decl(ruleIn(FILE, '', '.home-movers-row .home-mover-thumb'), 'width')).toBe(
      'clamp(24px, calc(72px - 2rem), 40px)'
    );
  });

  it('the arrow may part from the amount, but the amount never breaks', () => {
    const move = ruleIn(FILE, '', '.home-movers-delta-move');
    expect(decl(move, 'flex-wrap')).toBe('wrap');
    expect(decl(move, 'max-width')).toBe('100%');
    expect(decl(ruleIn(FILE, '', '.home-movers-delta'), 'white-space')).toBe('nowrap');
  });
});

describe('Add cards: a flow row keeps room for a price', () => {
  const FILE = 'deck-builder-card-search.css';
  it('the trailing group and the meta shrink no narrower than their widest figure', () => {
    expect(decl(ruleIn(FILE, '', '.inline-card-search-trailing:has(.is-flow)'), 'min-width')).toBe(
      'auto'
    );
    expect(decl(ruleIn(FILE, '', '.inline-card-search-meta.is-flow'), 'min-width')).toBe('auto');
  });

  it('a long word in the meta does not set that width; it still wraps', () => {
    const item = cssRules(join(here, '../components/shared/SeparatedList.css')).find(
      (r) => r.at.length === 0 && r.selectors.includes('.sep-list-item')
    );
    expect(decl(item?.body ?? '', 'overflow-wrap')).toBe('anywhere');
  });
});

// A tab's screen-reader text is absolutely positioned. With no positioned
// scroller around it, its containing block was the page, so a tab scrolled
// past the strip's end still widened the page: 517px on a 360px phone at
// 200% text, in the catalog's nav specimen.
describe('a scrolling tab strip contains its tabs', () => {
  const FILE = '../components/overlays/Tabs.css';
  it.each(['.sc-tabs--scrollable', '.sc-tabs--fitted'])('%s is positioned', (sel) => {
    expect(decl(ruleIn(FILE, '', sel), 'position')).toBe('relative');
  });
});
