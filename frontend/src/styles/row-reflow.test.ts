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
const NARROW_ROW = '@container card-row (max-width: 15rem)';
const NARROW_LIST = '@container card-list (max-width: 15rem)';

describe('a collection row too narrow for its figures', () => {
  it('the list row and the compact list are named containers', () => {
    expect(
      decl(ruleIn(COLLECTION, '', '.collection-list-row:not(.collection-table-row)'), 'container')
    ).toBe('card-row / inline-size');
    expect(
      decl(ruleIn(COLLECTION, '', '.collection-list.is-compact:not(.is-table)'), 'container')
    ).toBe('card-list / inline-size');
  });

  it('the threshold is in rem, so it follows the text size and spares 100% text', () => {
    const preludes = sheet(COLLECTION).flatMap((r) => r.at);
    expect(preludes).toContain(NARROW_ROW);
    expect(preludes).toContain(NARROW_LIST);
  });

  it('the figures have no box of their own until the row is narrow', () => {
    expect(decl(ruleIn(COLLECTION, '', '.collection-list-figures'), 'display')).toBe('contents');
  });

  it('a list row moves its figures to a full-width line of their own that wraps', () => {
    const figures = ruleIn(
      COLLECTION,
      NARROW_ROW,
      '.collection-list:not(.is-compact) .collection-list-figures'
    );
    expect(decl(figures, 'display')).toBe('flex');
    expect(decl(figures, 'flex-wrap')).toBe('wrap');
    expect(decl(figures, 'justify-content')).toBe('flex-end');
    expect(decl(figures, 'grid-row')).toBe('3');
    expect(decl(figures, 'grid-column')).toBe('1 / -1');
  });

  it('a compact row wraps onto a second line and keeps its menu at the end', () => {
    expect(
      decl(
        ruleIn(COLLECTION, NARROW_LIST, '.collection-list.is-compact .collection-list-row'),
        'flex-wrap'
      )
    ).toBe('wrap');
    expect(
      decl(
        ruleIn(COLLECTION, NARROW_LIST, '.collection-list.is-compact .collection-list-right'),
        'max-width'
      )
    ).toBe('100%');
    expect(
      decl(
        ruleIn(
          COLLECTION,
          NARROW_LIST,
          '.collection-list.is-compact .collection-list-right > .overflow-menu'
        ),
        'order'
      )
    ).toBe('1');
  });

  it('quantity and price never break inside themselves', () => {
    expect(decl(ruleIn(COLLECTION, '', '.collection-list-price'), 'white-space')).toBe('nowrap');
    expect(decl(ruleIn(COLLECTION, '', '.collection-list-qty'), 'white-space')).toBe('nowrap');
  });

  it('a set code is never cut, and a narrow meta line wraps rather than cutting a chip', () => {
    expect(decl(ruleIn(COLLECTION, '', '.card-list-set-code'), 'flex-shrink')).toBe('0');
    expect(
      decl(
        ruleIn(COLLECTION, NARROW_ROW, '.collection-list:not(.is-compact) .collection-list-meta'),
        'flex-wrap'
      )
    ).toBe('wrap');
  });
});

describe('a no-art grid tile clamps its name to the lines that fit', () => {
  it('the placeholder asks its own height', () => {
    expect(decl(ruleIn(COLLECTION, '', '.collection-grid-placeholder'), 'container')).toBe(
      'grid-placeholder / size'
    );
  });

  it('the name is clamped with an ellipsis, fewer lines as the tile gets shorter', () => {
    const name = ruleIn(COLLECTION, '', '.collection-grid-placeholder-name');
    expect(decl(name, 'overflow')).toBe('hidden');
    expect(decl(name, '-webkit-line-clamp')).toBe('8');
    const clamps = sheet(COLLECTION)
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
