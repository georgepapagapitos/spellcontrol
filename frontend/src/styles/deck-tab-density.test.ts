/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * E415, measured at 390px touch on a 100-card Commander deck:
 *
 * - The Deck tab's glance strip wrapped three stats and a straggler, Sort and
 *   View sat at opposite ends of their row, and the role chips wrapped onto a
 *   second line, so the first card row started below the fold. The strip is
 *   one line on a phone, the controls pack left with the ⋮ on the right, and
 *   the role chips are one scrolling line at every width.
 * - The Coach suggestions were bordered cards inside the Suggestions panel.
 *   They are hairline rows, and from a 48rem feed a table with its own
 *   "played in" column.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(join(here, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Body of the first top-level `selector { … }` rule. */
function rule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  return css.match(new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`))?.[2] ?? '';
}

/** Body of the LAST block for an at-rule prelude, braces balanced. */
function lastBlock(css: string, prelude: RegExp): string {
  let found = '';
  for (const m of css.matchAll(new RegExp(prelude.source + '\\s*\\{', 'g'))) {
    let depth = 0;
    const start = m.index! + m[0].length - 1;
    for (let i = start; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        found = css.slice(start + 1, i);
        break;
      }
    }
  }
  return found;
}

describe('Deck tab, phone top', () => {
  it('keeps the role chips on one scrolling line', () => {
    const bar = rule(read('deck-builder-deck-extras.css'), '.deck-role-bar');
    expect(bar).toMatch(/flex-wrap:\s*nowrap/);
    expect(bar).toMatch(/overflow-x:\s*auto/);
  });

  it('fits the glance strip on one line on a phone', () => {
    const phone = lastBlock(read('deck-builder-analysis.css'), /@media \(max-width: 599px\)/);
    expect(rule(phone.trim(), '.deck-stat-strip')).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule(phone.replace(/^\s+/gm, ''), '.deck-stat-label-long')).toMatch(/display:\s*none/);
  });

  it('packs Sort and View left with Edit (or a shared deck ⋮) on the right', () => {
    // The last 600px block: an earlier one loses to the 1024px block below it.
    const phone = lastBlock(read('deck-builder-responsive.css'), /@media \(max-width: 599px\)/);
    const flat = phone.replace(/^\s+/gm, '');
    expect(rule(flat, '.deck-toolbar-controls')).toMatch(/justify-content:\s*flex-start/);
    expect(rule(flat, '.deck-toolbar-edit')).toMatch(/margin-left:\s*auto/);
    expect(rule(flat, '.deck-toolbar-more')).toMatch(/margin-left:\s*auto/);
  });
});

// The Coach tab is hairline rows of one anatomy (CoachRow), two-up when wide.
describe('Coach rows', () => {
  const css = read('../components/deck/CoachRow.css');

  it('are hairline rows, not bordered cards', () => {
    const row = rule(css, '.coach-row');
    expect(row).toMatch(/border-bottom:\s*0\.5px solid var\(--border\)/);
    expect(row).not.toMatch(/(^|[^-])border:|background:|border-radius:/);
  });

  it('put the picture, the words and one button in a line, and go two-up when wide', () => {
    expect(rule(css, '.coach-row')).toMatch(/grid-template-areas:\s*'art text act'/);
    const wide = lastBlock(css, /@container coach-feed \(min-width: 52rem\)/);
    expect(wide).toMatch(/repeat\(2, minmax\(0, 1fr\)\)/);
  });
});

describe('Coach tab layout', () => {
  const feed = read('../components/deck/CoachFeed.css');

  it('runs the page width, lined up with the header and tabs', () => {
    expect(rule(feed, '.coach-feed')).not.toMatch(/max-width|margin-inline/);
    expect(rule(read('deck-builder-analysis.css'), '.deck-bento.deck-bento--tune')).toMatch(
      /max-width:\s*none/
    );
    expect(
      rule(feed, '.coach-section > .btn-link,\n.coach-folds .btn-link,\n.coach-feed-note .btn-link')
    ).toMatch(/padding-inline:\s*0/);
  });

  it('labels a fold in bold', () => {
    expect(
      rule(feed, '.coach-fold > .disclosure > .disclosure-toggle > .disclosure-title')
    ).toMatch(/font-weight:\s*600/);
  });

  it('sets the cut note and the switch label at body size', () => {
    expect(feed).toMatch(
      /\.coach-feed-collection-strip,\s*\.coach-feed-empty-filter \{[^}]*font-size:\s*var\(--text-sm\)/
    );
    expect(rule(feed, '.coach-owned .switch-row-label')).toMatch(/font-size:\s*var\(--text-sm\)/);
    expect(rule(feed, '.coach-owned .switch-row')).toMatch(/min-height:\s*44px/);
  });

  it('draws a switch track, and no row ⋮', () => {
    expect(rule(read('../components/shared/form.css'), '.switch-row-track')).toMatch(
      /width:\s*40px/
    );
    expect(
      rule(
        read('../components/deck/CoachRow.css'),
        '.coach-row .coach-row-menu .suggestion-menu-trigger'
      )
    ).toMatch(/visibility:\s*hidden/);
  });
});

describe('Next best move', () => {
  const css = read('../components/deck/NextBestMove.css');

  it('is a plain row, not a box', () => {
    const row = rule(css, '.next-best-move-row');
    expect(row).toMatch(/border-bottom:\s*0\.5px solid var\(--border\)/);
    expect(row).not.toMatch(/(^|[^-])border:|background:|border-radius:/);
  });
});

// T135 step 4 (layout mockup): the deck list was a bordered card per section
// on a wide screen and one bordered panel of them below 1100px. A list is
// hairline rows under a section header, never a card holding rows.
describe('Deck list sections', () => {
  const css = read('deck-builder-card-list.css');

  it('are not cards: no frame, fill or padding on a section', () => {
    const section = rule(css, '.deck-section');
    expect(section).not.toMatch(/border|background|padding/);
  });

  it('separate rows with hairlines under a strong section rule', () => {
    expect(rule(css, '.deck-section-header')).toMatch(
      /border-bottom:\s*1px solid var\(--border-strong\)/
    );
    expect(rule(css, '.deck-section-rows > .deck-row')).toMatch(
      /border-bottom:\s*0\.5px solid var\(--border\)/
    );
  });

  it('are not wrapped in one panel below 1100px either', () => {
    const tablet = lastBlock(read('deck-builder-responsive.css'), /@media \(max-width: 1100px\)/);
    expect(rule(tablet.replace(/^\s+/gm, ''), '.deck-card-list')).toBe('');
  });
});

// The wide toolbar is one row: search takes the slack and nothing wraps.
describe('Deck toolbar row', () => {
  it('never wraps above a phone', () => {
    const css = read('deck-builder-display.css');
    expect(rule(css, '.deck-toolbar-controls--row')).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule(css, '.deck-toolbar-controls--row > .deck-toolbar-search')).toMatch(
      /flex:\s*1 1 auto/
    );
  });
});
