/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// A11y guard (STYLE_GUIDE.md § Accessibility): every interactive element that
// carries a :hover visual rule must also carry a :focus-visible ring. The
// hover-gate (@media (hover: hover)) makes hover conditional on pointer type;
// :focus-visible is unconditional and serves keyboard / switch-access users.
// Writing the hover and forgetting the ring was the single most common a11y gap
// in the full-app UX-cohesion sweep (present on all 20 views). This guard fails
// CI if any interactive :hover selector lacks a :focus-visible counterpart, so a
// new component can't silently ship a keyboard-invisible control.
//
// "Covered" = a :focus-visible rule exists whose class-set is a subset of the
// hover selector's class-set (i.e. the same element, possibly less qualified,
// already gets a ring). The allowlist holds selectors covered by a *different*
// co-occurring base class (e.g. `.btn-danger` elements also carry `.btn`, which
// has a ring) plus a parse-only artifact.
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const INTERACTIVE =
  /(btn|button|\blink\b|-link|\btab\b|-tab|chip|pill|-action|-open|-toggle|-cta|-rematch|-remove|-retry|-delete|-add\b|option|summary|facing|sort-btn|signin|stats-link|menu|hub-row|opening|pile|zones|expander|template|segmented|pagination|qty-btn|disc-toggle|swatch|trigger|item|card|close|dismiss|submit|-back\b|brand|-clear\b|-step\b|-more\b|-nav\b|reveal|-send\b|-fab|-head\b|-act\b|-cell\b|-ctrl\b|-die\b|keypad|showall|indicator|-point\b|-reset\b|-result\b|-finish\b|-row\b|-name\b|-select\b|-pick\b|handle|-flip|-details\b|-go\b|-play\b|-start\b|-release\b|input\b|-suggest|google)/i;

// Selectors covered by a co-occurring base class on the element (the subset rule
// can't see cross-class coverage), or a non-hover parse artifact. Keep this list
// short and justified — it is the escape hatch, not the norm.
const ALLOWLIST = new Set([
  '.btn-danger', // element also carries .btn (.btn:focus-visible in tabs.css)
  '.btn-primary', // element also carries .btn
  '.deck-row-menu-item--danger', // element also carries .deck-row-menu-item
  '.life-keypad-confirm--minus', // element also carries .life-keypad-confirm
  '.life-keypad-confirm--plus', // element also carries .life-keypad-confirm
  '.scanner-search-pill > input:-webkit-autofill', // autofill style, not a hover affordance
  '.auth-field input:-webkit-autofill', // autofill style, not a hover affordance
  // Non-focusable <li> containers whose hover is a row highlight; the button
  // or link inside each row carries the ring.
  '.new-arrivals-row',
  '.trade-result-row',
  '.room-browser-row', // <li>; its Join/Spectate/Full button carries .btn(-primary):focus-visible
  '.deck-combos-row',
  '.scan-row', // <li>; .scan-row-main and .scan-row-remove inside it carry the ring
  // Same shape: the <li> is not focusable, and its hover only reveals the
  // tile's kebab. That button carries .deck-card-grid-menu:focus-visible,
  // which is also what reveals it for keyboard users.
  '.deck-card-grid-cell',
  // A suggestion row (E580): not focusable, its hover only reveals the row's
  // "Not for this deck" ⋮, and .suggestion-menu-trigger:focus-visible both rings
  // and reveals it for keyboard users (SuggestionDismissMenu.css).
  '.deck-card-row',
  // The collection grid's twin (T162): the cell is not focusable, its hover
  // only reveals the card's ⋮, and .collection-grid-menu-btn:focus-visible
  // both rings and reveals it for keyboard users.
  '.collection-grid-cell',
  // The row and the grid tile are plain boxes now; their stretched
  // .deck-row-open / .collection-grid-open button takes focus and the ring is
  // drawn on the box via :has(> …:focus-visible), which this class-set check
  // can't see.
  '.deck-row',
  '.collection-grid-item',
  // A stack's printing line (DeckPrintingSubRows), the same stretched-button
  // shape: its .deck-printing-sub-open takes focus and the ring is drawn on
  // the line via :has(> …:focus-visible).
  '.deck-printing-sub.is-actionable',
  // A binder pocket's cell, same shape: its hover only reveals the ⋮, whose
  // .collection-grid-menu-btn:focus-visible rings and reveals it.
  '.slot-cell',
  // element also carries .filter-chip (.filter-chip:focus-visible in
  // search-controls.css) — the "show more"/"show fewer" theme action chip.
  '.theme-chip-more',
  // element also carries .icon-btn (IconButton variant="quiet"; its
  // :focus-visible ring is in tabs.css) — .banner-dismiss only overrides
  // color/opacity to tint the dismiss to its banner (T152 W8m).
  '.banner-dismiss',
]);

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...cssFiles(full));
    else if (e.name.endsWith('.css')) out.push(full);
  }
  return out;
}

function classSet(sel: string): Set<string> {
  return new Set(sel.match(/\.[A-Za-z0-9_-]+/g) ?? []);
}
function subset(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// A second, stricter guard (UX wave 2): the test above only confirms a
// :focus-visible rule EXISTS — it doesn't check that the rule actually shows
// anything. STYLE_GUIDE § Accessibility: "outline: none inside a
// :focus-visible block is invalid. A block that sets outline: none and
// relies only on a border-color or background shift does not meet WCAG
// 2.4.11's visible-ring requirement. The outline property is the mechanism —
// keep it." An app-wide sweep (UX wave 2) found ~56 selectors doing exactly
// this — real outline was restored to all of them. This guard fails CI if
// the anti-pattern regrows, so it can't quietly come back one component at a
// time the way it was introduced.
//
// The ONLY escape hatch is a documented case where a genuinely visible,
// equivalent-strength ring already ships via a different mechanism (e.g. a
// box-shadow ring on an element whose shape `outline` can't follow). A plain
// background/border-color/filter shift does NOT qualify — STYLE_GUIDE is
// explicit that shift alone fails the bar, however strong the shift reads
// subjectively. Keep this allowlist short; each entry needs its own
// justification comment naming the real replacement.
const NO_VISIBLE_OUTLINE_ALLOWLIST = new Set<string>([
  '.deck-row > .deck-row-open', // stretched-button row (DeckMainboardRow) and
  '.deck-printing-sub > .deck-printing-sub-open', // its printing lines, and
  '.collection-grid-open', // stretched-button tile (CardGridCell): the button
  // covers its whole row/tile, so the real ring is drawn on that box through
  // `:has(> …:focus-visible)` (deck-builder-card-list.css, collection.css),
  // where a ring on the button would sit inside the tile's own clip.
  '.binder-start-tile--color .binder-start-tile-body', // stretched-button tile
  // (BinderStartChooser's One color): the button's ::after covers the whole
  // tile so the pips can sit on top of it, and the 2px accent ring is drawn on
  // that ::after (`:focus-visible::after`, BinderEditor.css), so it wraps the
  // tile instead of the button's text box. A real ring, on the pseudo-element.
  '.commander-color-pip', // circular swatch — outline can't follow the circle;
  // real ring is a double box-shadow instead: `0 0 0 2px var(--accent), 0 0 0
  // 4px var(--surface)` (deck-builder-commander.css) — a genuine 2px ring,
  // just drawn via box-shadow rather than the outline property.
  '.search-pill > input', // a field framed by a wrapper (SearchPill, the set
  '.set-filter-pill > input', // filter): the ring is on the wrapper through
  // `:has(> input:focus-visible)` (search-controls.css, collection.css), so
  // the bare input inside it opts out of the shared field ring.
  '.color-picker-hex-row > .color-picker-hex-input', // same: the hex row is the
  '.idea-field .search-pill:has(> input', // frame, and so is the idea field around its pill
  // (binder-rules-editor.css, IdeaSearchBox.css; field-focus-ring.test.ts).
  '.decks-index-card-link', // index tiles: the ring is on the whole tile
  '.binders-index-card-link', // through `:has(> link:focus-visible)`
  // (base-layout.css § Index tiles); the link covers only the art and name.
  '.board-hub-ring-pointer-opened .board-hub-key', // F12a (BoardHubMenu.tsx):
  // the hub ring's first key still gets real DOM focus on a POINTER-
  // triggered open (needed so arrow-key roaming has somewhere to start), but
  // that focus isn't a keyboard user's — a tap on the hub isn't "selecting"
  // High roll. `.board-hub-key:focus-visible` above keeps the real 2px ring
  // for the actual keyboard case (opened via Enter/Space) and for arrow-key
  // navigation after ANY open; this class is removed on the first real
  // keydown, restoring the ring for that keyboard user immediately.
]);

function focusVisibleBlocks(css: string): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = [];
  const re = /([^{}]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const selectorList = m[1];
    if (!selectorList.includes(':focus-visible')) continue;
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    const body = css.slice(start, i - 1);
    for (const raw of selectorList.split(',')) {
      const s = raw.trim();
      if (s.includes(':focus-visible')) out.push({ selector: s, body });
    }
  }
  return out;
}

// Last `outline` declaration wins (normal CSS cascade within one rule). A
// real shorthand value (`2px solid var(--accent)`) is fine; `none`/`0`/`0px`
// suppresses it. No `outline` mentioned at all is NOT a violation here — the
// rule may be intentionally deferring to a lower-specificity base rule that
// already sets a ring (the first test above enforces that a ring exists
// somewhere; this one only forbids explicitly killing it without a visible
// replacement).
function outlineIsSuppressed(body: string): boolean {
  const matches = [...body.matchAll(/outline\s*:\s*([^;]+);/g)];
  if (matches.length === 0) return false;
  const last = matches[matches.length - 1][1].trim();
  return /^(none|0|0px)$/i.test(last);
}

describe('focus-visible rings (a11y)', () => {
  const files = cssFiles(srcRoot);

  it('every interactive :hover has a :focus-visible ring', () => {
    const focusSets: Set<string>[] = [];
    const hovers: Array<{ file: string; base: string }> = [];

    for (const f of files) {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{/g)) {
        for (const raw of m[1].split(',')) {
          const s = raw.trim();
          if (!s) continue;
          if (s.includes(':hover')) {
            const base = s.split(':hover')[0].trim();
            if (base) hovers.push({ file: f.replace(`${srcRoot}/`, ''), base });
          }
          if (s.includes(':focus-visible')) {
            const base = s.split(':focus-visible')[0].trim();
            if (base) focusSets.push(classSet(base));
          }
        }
      }
    }

    const offenders = hovers
      .filter(({ base }) => INTERACTIVE.test(base) && !ALLOWLIST.has(base))
      .filter(({ base }) => {
        const cb = classSet(base);
        if (cb.size === 0) return false; // element/attr-only hover
        return !focusSets.some((fs) => subset(fs, cb));
      })
      .map(({ file, base }) => `${file}:  ${base}`);

    expect(
      [...new Set(offenders)].sort(),
      'interactive :hover without a :focus-visible ring — add `outline: 2px solid var(--accent); outline-offset: 2px` for the same selector (see STYLE_GUIDE.md § Accessibility)'
    ).toEqual([]);
  });

  it('every :focus-visible ring is actually visible (no unreplaced outline: none)', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const { selector, body } of focusVisibleBlocks(css)) {
        if (!outlineIsSuppressed(body)) continue;
        const base = selector.split(':focus-visible')[0].trim();
        if (NO_VISIBLE_OUTLINE_ALLOWLIST.has(base)) continue;
        offenders.push(`${f.replace(`${srcRoot}/`, '')}:  ${selector}`);
      }
    }

    expect(
      [...new Set(offenders)].sort(),
      "outline: none inside :focus-visible with no visible replacement — add `outline: 2px solid var(--accent); outline-offset: 2px` (white ring on always-dark surfaces, or the component's own color var for a colored badge), or add a justified NO_VISIBLE_OUTLINE_ALLOWLIST entry (see STYLE_GUIDE.md § Accessibility)"
    ).toEqual([]);
  });
});
