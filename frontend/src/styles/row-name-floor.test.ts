/// <reference types="node" />
// Guard: in a card row, the name keeps a floor and the fixed-size pieces
// beside it give way (STYLE_GUIDE cards-collection § "Rows and tiles survive
// their data"; board E1165).
//
// WHY. The catalog's data variants (pages/catalog/data-variants.ts) rendered
// real long costs, Progenitus's ten symbols and an MDFC's two faces, in the
// rows that show a mana cost. On a 360px phone the compact collection row and
// the deck Add cards row both gave the whole width to the cost: the name went
// to 0px ("" where "Esika, God of the Tree" was), and the compact row's price
// ran past the screen's edge. A mana cost is a fact you can read on the card;
// the name is the row. Each entry below is one row: the box that holds the
// name has a floor, and the cost may shrink to nothing, clipped at its cell.
//
// Add a row here when it puts a name beside a piece that does not shrink.
import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from '../test/css-rules';

const here = dirname(fileURLToPath(import.meta.url));
const sheet = (rel: string) => cssRules(join(here, rel));
/** Declarations of `selector` outside any query, merged in source order. */
function base(file: string, selector: string): string {
  return sheet(file)
    .filter((r) => r.at.length === 0 && r.selectors.includes(selector))
    .map((r) => r.body)
    .join(';');
}
const last = (body: string, prop: string) =>
  body
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.startsWith(`${prop}:`))
    .map((d) => d.slice(prop.length + 1).trim())
    .pop();

const ROWS = [
  {
    row: 'collection list row (list and compact)',
    file: '../components/shared/CardRow.css',
    name: '.collection-list-row > .collection-list-main',
    giveWay: '.collection-list-row > .mana-cost-row',
  },
  {
    row: 'Add cards result row (deck panel and collection search)',
    file: 'binder-card-management.css',
    name: '.inline-card-search-preview-trigger',
    giveWay: '.inline-card-search-mana',
  },
];

describe('a card row keeps its name when the mana cost is long', () => {
  for (const r of ROWS) {
    it(`${r.row}: the name has a floor`, () => {
      const floor = last(base(r.file, r.name), 'min-width');
      expect(floor, `${r.name} needs a min-width floor`).toBeDefined();
      expect(floor).not.toBe('0');
      expect(floor).not.toBe('auto');
    });

    it(`${r.row}: the cost shrinks and clips at its cell`, () => {
      const body = base(r.file, r.giveWay);
      expect(last(body, 'min-width')).toBe('0');
      expect(last(body, 'overflow')).toBe('hidden');
      expect(last(body, 'flex-shrink')).not.toBe('0');
      expect(last(body, 'flex') ?? '').not.toMatch(/^0 0/);
    });
  }
});

// A label inside a one-line meta strip that clips: if the label may wrap, it
// wraps inside the strip and is clipped mid-word ("Chi" over "(Sir").
// The same for a collector number: "#MKM-167" (The List) broke at its hyphen.
// Add a label here when its text can hold a space or a hyphen.
const ONE_LINE_LABELS: [file: string, selector: string][] = [
  ['../components/shared/CardRow.css', '.card-list-language'],
  ['collection.css', '.card-list-cn'],
];

describe('a one-line meta strip never wraps a label inside it', () => {
  for (const [file, selector] of ONE_LINE_LABELS) {
    it(`${selector} stays on one line`, () => {
      expect(decl(base(file, selector), 'white-space')).toBe('nowrap');
    });
  }
});

// The discover deck tile's list form: 1,000+ views, copies and likes ran past
// a phone's edge at 200% text.
describe('the discover tile list stats wrap rather than run off', () => {
  it('stats and pips may wrap', () => {
    const stats = cssRules(join(here, '../components/decks/DiscoverDeckTile.css')).find(
      (r) => r.at.length === 0 && r.selectors.includes('.discover-tile-stats')
    );
    expect(decl(stats?.body ?? '', 'flex-wrap')).toBe('wrap');
    expect(decl(base('deck-builder-decks-index.css', '.decks-index-card-pips'), 'flex-wrap')).toBe(
      'wrap'
    );
  });
});
