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

  // A narrow meta cut "Japanese" to "Ja…" on main and to "J.." beside a
  // clipped mana cost (PR #3358 review). In a row's meta the label is at
  // least its floor wide, three letters and the ellipsis, or it is gone:
  // the text's flex basis is the floor, so a text that can't have it wraps
  // to a second line, which the row gap pushes past the one-line label.
  // Checked in a real browser over the catalog's data variants at 320 to
  // 1440, 100% and 200%, codex and plain: every label shown is at least its
  // floor wide.
  it('a language in the meta is at least three letters and the ellipsis wide, or absent', () => {
    const slot = ruleIn(ROW, '', '.collection-list-meta > .card-list-language');
    expect(decl(slot, 'display')).toBe('flex');
    expect(decl(slot, 'flex-wrap')).toBe('wrap');
    expect(decl(slot, 'height')).toBe('1lh');
    expect(decl(slot, 'row-gap')).toBe('1lh');
    // The slot may shrink to nothing: the text, not the slot, has the floor.
    expect(decl(slot, 'min-width')).toBe('0');
    // An empty first item holds line 1, so the text can leave it.
    const before = ruleIn(ROW, '', '.collection-list-meta > .card-list-language::before');
    expect(decl(before, 'content')).toBe("''");
    const text = ruleIn(ROW, '', '.card-list-language-text');
    const floor = decl(text, 'min-width');
    expect(floor).toMatch(/3ch/);
    expect(floor).toMatch(/1em/);
    // Line breaking reads the flex basis: it must be the floor, not the
    // name's full width, or a name that would fit cut wraps away instead.
    expect(decl(text, 'flex')).toBe(`1 1 ${floor}`);
    expect(decl(text, 'max-width')).toBe('max-content');
    expect(decl(text, 'overflow')).toBe('hidden');
    expect(decl(text, 'text-overflow')).toBe('ellipsis');
    // Wins over the 1.6em floor above, which still serves the table's cell.
    expect(decl(ruleIn(ROW, '', '.card-list-language'), 'white-space')).toBe('nowrap');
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
      '.decks-index-list.is-list .discover-tile .decks-index-card-name > .discover-tile-name'
    );
    expect(decl(name, '-webkit-line-clamp')).toBe('2');
    expect(decl(name, 'white-space')).toBe('normal');
  });

  it('the stacked art keeps its thumbnail size', () => {
    const art = ruleIn(
      FILE,
      NARROW,
      '.decks-index-list.is-list .discover-tile-link .decks-index-card-art'
    );
    expect(decl(art, 'align-self')).toBe('flex-start');
    expect(decl(art, 'width')).toBeUndefined();
  });

  // A long name ran under the heart and the bookmark, which sat in the top
  // corner level with it (PR #3357 review), and the room the name kept was
  // counted to the heart's 16px icon: at 360px on a touch screen the name's
  // last ~9px lay inside the heart's 44px target, so a tap on the name liked
  // the deck (E1169). The buttons now take a grid track of their own, on the
  // owner's row, so no text shares a line with them at any width.
  it('the like and bookmark buttons have a track of their own, beside the owner', () => {
    const TILE = '.decks-index-list.is-list .discover-tile';
    expect(decl(ruleIn(FILE, '', TILE), 'display')).toBe('grid');
    expect(decl(ruleIn(FILE, '', TILE), 'grid-template-columns')).toBe('minmax(0, 1fr) auto');
    // The link (art, name, chips, stats) spans both tracks, with no corner
    // gutter: nothing sits in its row now.
    const link = ruleIn(
      FILE,
      '',
      '.decks-index-list.is-list .decks-index-card-link.discover-tile-link'
    );
    expect(decl(link, 'grid-column')).toBe('1 / -1');
    expect(decl(link, 'padding-right')).toBe('var(--space-3)');
    // The owner takes the first track and can shrink (its handle truncates).
    const owner = ruleIn(FILE, '', '.decks-index-list.is-list .discover-tile-owner');
    expect(decl(owner, 'grid-column')).toBe('1');
    expect(decl(owner, 'min-width')).toBe('0');
    // The buttons are in flow, in the second track of the owner's row.
    const actions = ruleIn(FILE, '', `${TILE} .tile-actions`);
    expect(decl(actions, 'position')).toBe('static');
    expect(decl(actions, 'grid-column')).toBe('2');
    expect(decl(actions, 'grid-row')).toBe('2');
    // No name rule reserves room for a corner that is no longer there.
    for (const at of ['', NARROW])
      expect(decl(ruleIn(FILE, at, `${TILE} .decks-index-card-name`), 'padding-inline-end')).toBe(
        undefined
      );
  });

  it("the owner's handle ends in an ellipsis", () => {
    const span = ruleIn(FILE, '', '.decks-index-list.is-list .discover-tile-owner > span');
    expect(decl(span, 'text-overflow')).toBe('ellipsis');
    expect(decl(span, 'white-space')).toBe('nowrap');
    expect(decl(span, 'overflow')).toBe('hidden');
  });
});

// At 200% text on a phone the 104px thumbnail left a deck's name 106px: a
// 42-character name read "Kren…", the pull count ran past the card and the
// detail fell to "1…" (E1167). My decks gets the Discover tile's reflow.
describe('a My decks list row on a narrow row', () => {
  const FILE = 'deck-builder-deck-extras.css';
  const NARROW = '@container deck-card (max-width: 15rem)';

  it('is a named container, Discover tiles keeping their own', () => {
    expect(
      decl(
        ruleIn(FILE, '', '.decks-index-list.is-list .decks-index-card:not(.discover-tile)'),
        'container'
      )
    ).toBe('deck-card / inline-size');
  });

  it('stacks the art above and gives the name the full width and two lines', () => {
    expect(
      decl(
        ruleIn(FILE, NARROW, '.decks-index-list.is-list .decks-index-card-link'),
        'flex-direction'
      )
    ).toBe('column');
    const art = ruleIn(
      FILE,
      NARROW,
      '.decks-index-list.is-list .decks-index-card-link > .decks-index-card-art'
    );
    expect(decl(art, 'align-self')).toBe('flex-start');
    const name = ruleIn(
      FILE,
      NARROW,
      '.decks-index-list.is-list .decks-index-card-name > span:first-child'
    );
    expect(decl(name, '-webkit-line-clamp')).toBe('2');
    expect(decl(name, 'white-space')).toBe('normal');
    expect(decl(name, 'overflow-wrap')).toBe('anywhere');
  });
});

// A compact collection row is one line at 100% text (E1170 ruling): the name
// ellipsizes above its floor, and the row wraps only when the floor, one cost
// symbol and the figures can't share the line (1,234 copies at $12,345.67 on
// a 390px phone, or 200% text). That holds because the line breaks on the
// name's floor: `main` is a `.text-stack`, whose `flex: 1` makes its basis 0.
// An auto basis would break the line on the whole name and send an
// unbreakable one's menu, quantity and price to a second line.
describe('a compact collection row breaks its line on the name floor', () => {
  it("the name column's basis is 0 and it keeps a floor", () => {
    const tsx = readFileSync(join(here, '../components/shared/CardRow.tsx'), 'utf8');
    expect(tsx).toContain('className="text-stack collection-list-main"');
    expect(decl(ruleIn('base-layout.css', '', '.text-stack'), 'flex')).toBe('1');
    // No rule on the row's name column hands it a content basis back.
    for (const file of [ROW, COLLECTION])
      for (const r of sheet(file).filter((x) =>
        x.selectors.some(
          (s) => /\.collection-list-main$/.test(s) && !s.includes(':not(.is-compact)')
        )
      ))
        expect([decl(r.body, 'flex'), decl(r.body, 'flex-basis')], r.selectors.join(', ')).toEqual([
          undefined,
          undefined,
        ]);
    expect(decl(ruleIn(ROW, '', '.collection-list-row > .collection-list-main'), 'min-width')).toBe(
      'min(7rem, 40%)'
    );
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

// E1173: the deck row's menu column was a fixed 24px, sized to the trigger's
// box at 100% text. The trigger's 24px is a floor around a text-sized glyph,
// so at 200% text it was 36px and ran 4px past every deck row at 390, 820
// and 1440. The column is as wide as the trigger; the trigger keeps the 24px
// floor, so 100% text is unchanged.
describe('a deck row holds its menu trigger at any text size', () => {
  const FILE = 'deck-builder-card-list.css';
  it('sizes the menu column to the trigger, not a fixed width', () => {
    const col = ruleIn(FILE, '', '.deck-row > .deck-row-menu');
    expect(decl(col, 'width')).toBe('auto');
    // The floor holds the column on a row that has no trigger (read-only).
    expect(decl(col, 'min-width')).toBe('24px');
  });

  it('the trigger keeps its 24px floor', () => {
    const trigger = ruleIn(FILE, '', '.deck-row-menu-trigger');
    expect(decl(trigger, 'min-width')).toBe('24px');
    expect(decl(trigger, 'min-height')).toBe('24px');
  });
});
