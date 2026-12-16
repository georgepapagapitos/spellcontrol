/// <reference types="node" />
// Guard: the CSS halves of the 2026-12 phone text audit (words cut off and
// lines breaking in the wrong place). Each block names the finding it pins.
// The JSX half (separators and bracket labels) is
// src/test/separated-list-usage.test.ts.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** Every declaration block whose selector list includes `sel` exactly. */
const blocks = (css: string, sel: string) =>
  [...css.matchAll(/([^{};]*)\{([^{}]*)\}/g)]
    .filter((m) => m[1].split(',').some((s) => s.trim() === sel))
    .map((m) => m[2]);
const rule = (css: string, sel: string) => blocks(css, sel).join(';');

describe('phone text breaks', () => {
  it('no bare strong in the Power bracket panel is restyled (finding 4)', () => {
    // `.deck-stats-bracket strong` set every bold word in the panel's prose in
    // an 18px serif inside 14px text: the December 2026 notice's lead read as
    // a heading jammed into a sentence.
    const css = read('styles/deck-builder-analysis.css');
    expect(css).not.toMatch(/\.deck-stats-bracket\b[^{},]*\sstrong\b/);
  });

  it("the deck hero's 44px line belongs to its links, not to every meta line (finding 3)", () => {
    const css = read('styles/deck-builder-editor.css');
    expect(css).not.toMatch(/\.binder-hero-meta:has\(>[^)]*deck-meta-link\)\s*\{[^}]*line-height/);
    expect(rule(css, '.deck-editor-hero .binder-hero-meta .deck-meta-link')).toMatch(
      /line-height:\s*var\(--touch-target\)/
    );
  });

  it('a deck row name keeps a floor and the pull count stays out of its row (findings 1, 2, 9)', () => {
    const page = readFileSync(join(src, 'pages/DecksIndexPage.tsx'), 'utf8');
    const nameRow = page.slice(
      page.indexOf('<div className="decks-index-card-name">'),
      page.indexOf('<div className="decks-index-card-meta">')
    );
    expect(nameRow.length).toBeGreaterThan(0);
    expect(nameRow).not.toContain('decks-index-card-pull');
    expect(nameRow).toMatch(/<span title=\{deck\.name\}>/);

    // Compact: the name gives way from an 8ch start, then the meta wraps
    // whole to a second line and, if it must, between its chips. Nothing in
    // the row is clipped (PR #3347 review: a nowrap meta lost its value at
    // 320 in a mixed-format list).
    const extras = read('styles/deck-builder-deck-extras.css');
    expect(
      rule(extras, '.decks-index-list.is-compact .decks-index-card-link > .decks-index-card-body')
    ).toMatch(/flex-wrap:\s*wrap/);
    const name = rule(
      extras,
      '.decks-index-list.is-compact .decks-index-card-body > .decks-index-card-name'
    );
    expect(name).toMatch(/flex:\s*1 1 \d+ch/);
    expect(name).toMatch(/max-width:\s*max-content/);
    const meta = rule(
      extras,
      '.decks-index-list.is-compact .decks-index-card-body > .decks-index-card-meta'
    );
    expect(meta).toMatch(/flex-wrap:\s*wrap/);
    expect(meta).toMatch(/max-width:\s*100%/);
    // The badge goes only when it carries nothing: a one-format list. No
    // width query hides it, or every phone loses the format.
    expect(rule(extras, '.decks-index-list.is-compact.is-one-format .deck-format-badge')).toMatch(
      /display:\s*none/
    );
    expect(extras).not.toMatch(/@container deck-row/);
  });

  it('a records table header is one line (finding 11)', () => {
    const css = read('styles/social-shared.css');
    expect(rule(css, '.play-records-table th')).toMatch(/white-space:\s*nowrap/);
  });

  it('the friends streak is one unit (finding 10)', () => {
    const css = read('pages/DailyPage.css');
    expect(rule(css, '.daily-friend-streak')).toMatch(/white-space:\s*nowrap/);
  });

  it('a set name gets two lines before it truncates (finding 12)', () => {
    const css = read('pages/SetsPage.css');
    const name = rule(css, '.sets-row-name');
    expect(name).toMatch(/line-clamp:\s*2/);
    expect(name).not.toMatch(/white-space:\s*nowrap/);
  });

  it("a closed group's summary wraps rather than truncating to one line (findings 13, 18)", () => {
    const css = read('components/shared/form.css');
    expect(rule(css, '.disclosure-summary')).not.toMatch(/white-space:\s*nowrap/);
    expect(rule(css, '.disclosure-summary--single')).toMatch(/line-clamp:\s*2/);
  });

  it("Home's tape shows the whole card name; only CSS clamps it (finding 17, PR #3347 review)", () => {
    const hero = readFileSync(join(src, 'components/home/HomeHero.tsx'), 'utf8');
    const tape = hero.slice(hero.indexOf('className="home-hero-caption-tape"'));
    expect(tape.slice(0, tape.indexOf('</span>'))).toMatch(/>\s*\{pick\.name\}\s*$/);
    expect(rule(read('components/home/HomeHero.css'), '.home-hero-caption-tape')).toMatch(
      /line-clamp:\s*2/
    );
  });

  it('the landing art credit is not capped at 60% of the hero (finding 16)', () => {
    const css = read('components/welcome/WelcomeHero.css');
    const caption = rule(css, '.welcome-hero-caption');
    const max = Number(/max-width:\s*(\d+)%/.exec(caption)?.[1]);
    expect(max).toBeGreaterThanOrEqual(90);
  });
});
