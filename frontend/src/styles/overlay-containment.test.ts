/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Guards the overlay-containment / dialog-spacing / touch-target sweep. Every
// rule below is a silent-failure class: nothing throws, nothing warns, the UI
// just misbehaves on a device.
//
//  1. Scroll chaining — `body` is permanently `overflow: hidden`
//     (base-layout.css) and `.app-main` is the app's only real scroll region,
//     so `useLockBodyScroll` never had anything to lock. What actually leaks is
//     an overlay's inner scroller handing its leftover delta up the ancestor
//     chain: scroll a sheet's list to the bottom, keep swiping, and the page
//     behind the sheet moves. `.app-main`'s own `overscroll-behavior: contain`
//     only stops chaining OUT of it, not delta arriving from a descendant.
//  2. `.choice-dialog-actions` is the one row class every confirm dialog uses;
//     with no `gap` its buttons touch, and with no `flex-wrap` a 3-button row
//     overflows a ~240px dialog at the 320px floor (`.btn` is nowrap).
//  3. `.collection-hub-tabs` sets `overflow-x`; with the other axis unstated it
//     computes to `auto` too, making the sticky tab strip an unintended 2-axis
//     scroller with a 1px block-axis range under the active tab's -1px margin.
//  4. Coarse-pointer 44px floor (STYLE_GUIDE § Responsive) on the dismiss /
//     reveal / row-menu controls that shipped at 18-32px.
//  5. `.app-main` must never form a stacking context. It is the scroll region
//     every page renders into, so any of these properties on it traps EVERY
//     `position: fixed` overlay in the app — sheets, modals, scrims — inside
//     it, and the mobile tab bar (a later sibling) paints straight over them
//     no matter how high their z-index is. `view-transition-name: app-main`
//     did exactly this: it forms a stacking context permanently, not only
//     while a transition runs. The route transition now names the chrome
//     instead (see base-layout.css § Route view transitions).
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(srcRoot, rel), 'utf8');

/** Declaration bodies of every rule whose selector list holds `selector`. */
function blocks(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s,}])${escaped}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) out.push(m[1]);
  return out;
}

describe('overlay scroll containment', () => {
  // [file, selector] — every scroller that sits inside an overlay and can
  // therefore chain into the page behind it.
  const SCROLLERS: Array<[string, string]> = [
    ['styles/modals-dialogs.css', '.modal-body'],
    ['styles/binder-card-management.css', '.card-picker-list'],
    ['styles/binder-card-management.css', '.add-card-sheet-body'],
    ['styles/play-layout-editor.css', '.cle'],
    ['components/profile/AvatarPickerSheet.css', '.avatar-picker-body'],
    // The shared trade printing chooser (composer + accept dialog) — capped and
    // scrolled because a real collection holds 59 printings of Mountain.
    ['components/trade/PrintingChoices.css', '.printing-choices'],
    // The collection Filters dialog — twenty sections deep, so it gets scrolled
    // to its end more often than any other overlay body in the app.
    ['styles/collection.css', '.collection-filters-dialog-body'],
    // Polish-pass sweep: every remaining overlay scroller found by grep.
    ['components/play/GameNights.css', '.game-night-place-results'],
    ['components/play/GameNights.css', '.game-night-dialog-friend-list'],
    ['components/play/GameNights.css', '.game-night-dialog-people-list'],
    ['components/play/GameRecap.css', '.game-recap-list'],
    ['styles/play-panel-menus.css', '.seat-menu-body'],
    ['components/play/BoardSheets.css', '.board-sheet-body'],
    ['styles/playtest.css', '.playtest-zone-grid'],
    ['styles/playtest.css', '.playtest-zones-panel'],
    ['playtest/components/PlaytestLogSheet.css', '.playtest-log-body'],
    ['playtest/components/PlaytestStatsSheet.css', '.playtest-stats-body'],
    // The table feed's one scroller since its separate panel was folded into
    // the log dock's Table view.
    ['playtest/components/LogDock.css', '.playtest-log-dock__body'],
    ['components/deck/DeckPrimerSheet.css', '.deck-primer-sheet-body'],
    ['components/deck/DeckTokensSheet.css', '.deck-tokens-sheet-body'],
    ['styles/deck-builder-card-search.css', '.deck-test-hand-sheet-body'],
    ['styles/deck-builder-card-search.css', '.card-search-results'],
    ['styles/deck-builder-card-search.css', '.card-search-tabpanel'],
    ['components/shared/ExportDialog.css', '.export-dialog-preview'],
  ];

  for (const [file, selector] of SCROLLERS) {
    it(`${selector} contains its overscroll`, () => {
      const found = blocks(read(file), selector);
      expect(found, `no rule for ${selector} in ${file}`).not.toEqual([]);
      expect(
        found.some((b) => /overscroll-behavior:\s*contain/.test(b)),
        `${selector} (${file}) scrolls inside an overlay but lets its leftover ` +
          `scroll delta chain into .app-main behind it — add overscroll-behavior: contain`
      ).toBe(true);
    });
  }
});

describe('.app-main never forms a stacking context', () => {
  // Every property that makes an element a stacking context AND a containing
  // block for its fixed descendants. `contain`/`container-type` are listed
  // with the values that imply layout containment.
  const TRAPS = [
    /view-transition-name:\s*(?!none)/,
    /(?<!-)transform:\s*(?!none)/,
    /\bfilter:\s*(?!none)/,
    /backdrop-filter:\s*(?!none)/,
    /perspective:\s*(?!none)/,
    /contain:\s*[^;]*\b(layout|paint|strict|content)\b/,
    /container-type:\s*(?!normal)/,
    // The shorthand too: `container: page / inline-size` slipped past the
    // longhand pattern in E1164 (#3350 review).
    /(?:^|[;\s])container:\s*[^;]*\//,
    /will-change:\s*[^;]*\b(transform|filter|perspective|opacity|view-transition-name)\b/,
    /isolation:\s*isolate/,
  ];

  // The one exception is the large-text `page` container, which is on only
  // under `.page-container`: lib/util/page-container.ts sets that class after
  // checking that this engine's containers leave fixed boxes alone (Chrome
  // 129+, Safari 18.4+). An engine that still applies layout containment
  // never gets it.
  const GATED = /\.page-container \.app-main\s*\{[^}]*\}/g;
  const full = read('styles/base-layout.css');
  const css = full.replace(GATED, '');

  it('gates the page container on the engine check', () => {
    const gated = full.match(GATED) ?? [];
    expect(gated).toHaveLength(1);
    expect(gated[0]).toMatch(/container:\s*page\s*\/\s*inline-size/);
    expect(read('lib/util/page-container.ts')).toContain("'page-container'");
    expect(read('main.tsx')).toContain('installPageContainer()');
  });

  it('finds the .app-main rules it is asserting against', () => {
    // Without this the loop below passes vacuously if the selector is ever
    // renamed or the rules move to another file.
    expect(blocks(css, '.app-main').length).toBeGreaterThan(0);
  });

  for (const trap of TRAPS) {
    it(`declares no ${String(trap)}`, () => {
      const offenders = blocks(css, '.app-main').filter((b) => trap.test(b));
      expect(
        offenders,
        `.app-main declares a stacking-context-forming property. It is the scroll ` +
          `region every page renders into, so this traps every position:fixed overlay ` +
          `inside it and the mobile tab bar paints over sheets/modals regardless of ` +
          `z-index. Put the property on a wrapper that hosts no overlays instead.`
      ).toEqual([]);
    });
  }

  it('runs the route transition off the chrome, not the content', () => {
    // If the chrome loses its names the root snapshot swallows header + tab
    // bar and they cross-fade with the content — the regression that made
    // someone move the name onto .app-main in the first place.
    for (const sel of ['.site-header', '.mobile-tab-bar', '.scan-fab-root']) {
      expect(
        blocks(css, sel).some((b) => /view-transition-name:\s*sc-chrome-/.test(b)),
        `${sel} must carry its own view-transition-name so it is pulled out of the ` +
          `root snapshot and holds still during a route change`
      ).toBe(true);
    }
  });
});

describe('shared confirm-dialog action row', () => {
  const actions = blocks(read('styles/modals-dialogs.css'), '.choice-dialog-actions')[0] ?? '';

  it('separates its buttons', () => {
    expect(
      actions,
      '.choice-dialog-actions has no gap — every confirm dialog’s buttons touch'
    ).toMatch(/gap:\s*\S/);
  });

  it('wraps instead of overflowing a narrow dialog', () => {
    expect(
      actions,
      '.choice-dialog-actions must wrap — 3-button confirm rows overflow a ~240px dialog at 320px'
    ).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe('horizontal tab strips', () => {
  // Every tab strip that scrolls sideways. With only overflow-x set the block
  // axis computes to auto and the strip becomes an unintended 2-axis scroller
  // (a 1px block-axis range for touch momentum to rubber-band against).
  const STRIPS: Array<[string, string]> = [
    ['components/app-shell/HubTabsNav.css', '.collection-hub-tabs'],
    ['components/overlays/Tabs.css', '.sc-tabs--scrollable'],
    ['components/overlays/Tabs.css', '.sc-tabs--underline'],
    ['styles/binder-nav.css', '.binder-tab-row'],
    ['styles/shared.css', '.shared-table-scroll'],
    ['styles/play-history-inline.css', '.play-records'],
    ['styles/playtest.css', '.playtest-life-strip'],
    ['styles/playtest.css', '.playtest-mana-pool'],
    ['components/play/H2HSummary.css', '.h2h-detail'],
    ['styles/admin-scanner.css', '.admin-users-table-scroll'],
    // Home's swipe rows: Waiting on you, and the deck / Discover tile rows.
    ['components/home/WaitingOnYou.css', '.home-tasks'],
    ['components/shared/SwipeRow.css', 'ul.swipe-row[data-swipe-row]'],
  ];

  for (const [file, selector] of STRIPS) {
    it(`${selector} scrolls on one axis only`, () => {
      // The scrolling declaration may live in a media-query variant rather
      // than the base rule, so check every block that sets overflow-x.
      const strips = blocks(read(file), selector).filter((b) => /overflow-x:\s*auto/.test(b));
      expect(strips, `no ${selector} rule sets overflow-x: auto`).not.toEqual([]);
      for (const strip of strips) {
        expect(
          strip,
          `${selector} sets overflow-x but not overflow-y, so the block axis ` +
            'computes to auto and the strip becomes an unintended 2-axis scroller'
        ).toMatch(/overflow-y:\s*(hidden|clip)/);
      }
    });
  }

  it('fades the edge a Tabs strip has more tabs behind', () => {
    // The scrollbar is hidden on these strips, so the fade is the only scroll
    // affordance — without it an overflowing tab reads as clipped layout.
    const css = read('components/overlays/Tabs.css');
    for (const state of ['start', 'end', 'both']) {
      expect(
        blocks(css, `.sc-tabs[data-overflow='${state}']`).some((b) => /mask-image:/.test(b)),
        `.sc-tabs[data-overflow='${state}'] has no mask-image fade`
      ).toBe(true);
    }
  });
});

describe('coarse-pointer touch floor', () => {
  // [file, selector] — controls whose base size is below 44px, each of which
  // must grow inside a (pointer: coarse) block. A control sitting in a dense
  // list row grows its *ghost* (`::after`) instead of its own box — see
  // STYLE_GUIDE "44px touch targets"; growing the box itself inflates every
  // row (the deck row hit ~50px for one line of text). Point the guard at the
  // ghost in that case so the floor is still enforced.
  const CONTROLS: Array<[string, string]> = [
    ['styles/tabs.css', '.icon-btn'],
    // Filter-chip family (T152 W8k). Every filter/toggle chip in the app
    // (Coach-tab lanes, Format/Source/Result/Pieces, card-search, role bar,
    // themes, product type, combos ownership) shares this rule, since these
    // chips WRAP in a row with room to grow — a ghost would overlap the next
    // chip and toggle the wrong filter. Measured 37x36 before the original
    // Coach-tab fix (E326).
    ['styles/search-controls.css', '.filter-chip'],
    // The cut-card thumb and the tier-2 row action, both in a dense swap row,
    // so both ghost (E326). ⚠️ `.deck-card-row-out` needed its `overflow:
    // hidden` moved onto the IMG first — a button that clips its overflow also
    // clips its own ::after, which is a silent way for a ghost to do nothing.
    ['components/deck/DeckCardRow.css', '.deck-card-row-out::after'],
    ['components/deck/DeckCardRow.css', '.deck-card-row-secondary-act::after'],
    ['styles/forms-banners.css', '.deck-row-menu-trigger::after'],
    ['styles/auth.css', '.auth-reveal'],
    ['components/trade/TradeComposer.tsx', '.trade-stepper-btn::after'],
    ['components/trade/TradeComposer.tsx', '.trade-picked-remove::after'],
    // The "which of my copies is leaving" disclosure — ghosted like its row
    // siblings, since the row's padding means a real 44px box would inflate it.
    ['components/trade/TradeComposer.tsx', '.trade-picked-choose::after'],
    // An expanded printing is its OWN row, not a control crowded into a dense
    // one, so it takes the floor on its real box — in the shared chooser both
    // trade dialogs render, where a 10-14 row printing list makes the VERTICAL
    // axis the crowded one and 44px ghosts would let each row steal the taps
    // off the bottom of the one above it.
    ['components/trade/PrintingChoices.css', '.printing-choice'],
    // …and the steppers inside it still need their own ghost: the row's height
    // is the VERTICAL axis only, and a 28px box stays a 28px target sideways.
    // Measured — without this a probe 18px right of `+` resolves to the row.
    ['components/trade/PrintingChoices.tsx', '.printing-choice-step::after'],
    // The give side's "Spare copies" narrowing — alone on its own line, so it
    // takes the floor on its real box rather than a ghost.
    ['components/trade/TradeComposer.css', '.trade-spare-toggle'],
    // Offer chips are buttons now (they open the card-preview carousel) and
    // they WRAP in a flex row, so they take the floor on their real box — a
    // ghost would overlap the neighboring chip and open the wrong card.
    ['components/trade/TradeOfferList.css', '.trade-offer-chip'],
    // The composer's result row is now TWO buttons — the thumb previews, the
    // rest adds. Both take the floor on their real boxes: the crowded axis
    // here is VERTICAL (rows stack at 44px), so a ghost on either would
    // overlap the neighboring ROW and add or preview the wrong card. Same
    // class carries the accept dialog's card-head thumb.
    ['components/trade/TradeComposer.css', '.trade-thumb-btn'],
    ['components/trade/TradeComposer.css', '.trade-result-pick'],
    // Card header, not a dense row — it grows its own box rather than a ghost
    // (a ghost here would only overlap the non-interactive sides grid below).
    ['components/trade/TradeOfferList.css', '.trade-offer-who'],
    // The /friends page doors (Trades, Pods). `.site-nav-link` is 32.8px
    // app-wide; these two are lifted in-place, scoped to that row.
    ['components/social/FriendsManagement.css', '.friends-page-links .site-nav-link'],
    // EVERY empty-state CTA, app-wide — most of them anchors, which is why
    // this floor was silently dead above 1024px until `.btn` stopped computing
    // `display: inline` (measured 29px). Lives beside `.empty-state` itself,
    // not in a page stylesheet.
    ['styles/tooltip-legend.css', '.empty-state .btn'],
    // Trade Accept / Decline / Withdraw — they settle real cards, so they take
    // the floor per the mutating-actions ruling (STYLE_GUIDE § Responsive).
    ['components/trade/TradeOfferList.css', '.trade-offer-actions .btn'],
    // "Remove from your list" on a finished offer's card head — a real box,
    // like .trade-offer-who beside it (a header, not a dense list row).
    ['components/trade/TradeOfferList.css', '.trade-offer-remove'],
    // /trades' filter, shown once history outgrows a screenful. `.search-pill`
    // is desktop-density (measured 31.6px); lifted page-scoped, because raising
    // the shared primitive is an app-wide sweep of its own.
    ['pages/TradesPage.css', '.trades-page .trades-search > input'],
    // Home's hero actions (Add cards, the secondary, the ⋮). The ⋮ carries
    // the phone's door to Plan a game night and Friends. This allowlist is
    // opt-in, so a control is unguarded until it is named here.
    ['components/home/HomeHero.css', '.home-hero-action'],
    ['components/home/HomeHero.css', '.home-hero-more'],
    // Home's section doors ("All 6", "Browse", "View trend") are link
    // Buttons now (T135): their floor is .btn-link's 44px ghost. Then the
    // phone's section-search button, and the list rows under Recently added.
    ['styles/forms-banners.css', '.btn-link::after'],
    ['pages/HomePage.css', '.home-section-search-link'],
    ['components/home/RecentlyAddedCard.css', '.home-added-fit'],
    // The quiet line's doors and Around the table's RSVP: the RSVP changes
    // state, so it takes the floor per the mutating-actions ruling.
    ['pages/HomePage.css', '.home-quiet-actions .btn'],
    ['components/home/AroundTheTable.css', '.home-table-rsvp .btn'],
    // ── The rule / sort / filter overlay family ──────────────────────────
    // The binder summary line's sort breadcrumb. Dense row (it shares a line
    // with Browse pages and Collapse all), so it takes the floor on a ghost.
    ['styles/search-controls.css', '.sort-popover-btn::after'],
    // The WUBRG+C pip row: the most-tapped control in every filter surface and,
    // at 34px, the smallest. Real boxes for the same reason as the chips.
    ['styles/collection.css', '.color-filter-btn'],
    // Custom sort value order — DRAG targets (`touch-action: none`), so a ghost
    // is impossible: the drag listener is on the real box.
    ['styles/binder-card-management.css', '.sort-value-order-chip'],
    // The sort row's field picker — the row's primary control, and it was the
    // shortest thing in it (95x34 beside 44px reorder buttons). E492 moved the
    // reorder/remove buttons themselves onto `IconButton` (grip/remove) and
    // `OverflowMenu` (the phone row menu), both already on the shared control
    // primitives' own touch floors — this is the one bespoke rule left here.
    ['styles/rule-editor.css', '.sort-editor-row-main > .toolbar-popover > .toolbar-pill'],
    // The binder's view-option rows. The whole row is the <label>, so the row
    // IS the target; only the 14px checkbox inside gave it any height (235x30).
    ['styles/search-controls.css', '.filter-popover-row'],
    // The toolbar sort menu's Reverse action (E250). Real box, not a ghost:
    // it sits directly beneath the last field option, so the crowded axis is
    // vertical and a 44px ghost would reach up into that option.
    ['styles/deck-builder-display.css', '.sort-menu-reverse'],
    // ── Polish-pass sweep: free-standing controls measured under 44px on a
    // coarse pointer by the route walk (320–768px, touch emulation). Inline
    // and dense-row controls ghost; everything else grows its box.
    ['components/overlays/InfoTip.tsx', '.info-tip-btn::after'],
    ['styles/play-panel-menus.css', '.seat-menu-row input'],
    ['styles/search-controls.css', '.search-pill'],
    ['styles/play-setup.css', '.play-setup-seat-name'],
    ['styles/play-panel-menus.css', '.seat-menu-row .pill-btn'],
    ['styles/binder-card-management.css', '.back-link'],
    ['styles/binder-grid-slots.css', '.page-num-link::after'],
    ['styles/deck-builder-commander.css', '.commander-color-pip::after'],
    ['styles/binder-hero.css', '.binder-summary-browse-pages::after'],
    // PageHeader's ⋮ (every hub and detail header; replaced the per-page
    // collection / binder / decks kebabs).
    ['styles/binder-hero.css', '.page-header-kebab'],
    ['styles/play-setup.css', '.play-stepper-btn'],
    ['styles/play-setup.css', '.play-setup-seat-deck-add'],
    ['styles/collection.css', '.collection-hero-stats-link::after'],
    // The two collection-tile badges are NOT in this list: neither axis can
    // reach 44px without stealing another control's taps. See the test below
    // the loop, which pins their measured geometry instead.
    ['styles/deck-builder-analysis.css', '.deck-stat-btn'],
    ['styles/deck-builder-toast.css', '.toast-close'],
    // Card preview: the action row, the Flip/Turn button on the art, and the
    // sheet handle (which replaced the Details toggle).
    ['styles/footer-card-preview.css', '.card-preview-action'],
    ['styles/footer-card-preview.css', '.card-preview-art-btn'],
    ['styles/footer-card-preview.css', '.card-preview-handle'],
    ['components/card/CardRulings.css', '.card-rulings-toggle'],
    ['components/card/CardDetails.css', '.card-disc-toggle'],
    ['styles/binder-card-management.css', '.add-to-binder-btn'],
    ['components/deck/DeckSizePrompt.css', '.deck-size-prompt-showall'],
    ['components/deck/NextBestMove.css', '.next-best-move-act'],
    ['components/deck/CoachRow.css', '.coach-row-act'],
    ['styles/forms-banners.css', '.role-badge-btn::after'],
    ['styles/deck-builder-row-qty.css', '.deck-row-qty-edit::after'],
    // B3-01: collection/deck row "Card actions" kebab — 20px glyph, ghosted
    // rather than inflated (the row is 32-66px tall).
    ['components/collection/CardRowMenu.tsx', '.card-edit-btn::after'],
    // Binder page slot's "Open deck" badge: a 24px dot on touch (sweep-3 B4);
    // corner-anchored ghost because the preview cell clips outward halves.
    ['styles/deck-builder-binder-slot.css', '.slot-deck-badge::after'],
    // B3-03: bulk-select toolbar's mutating actions (Delete/Move/Mark as
    // proxy/Select all), a fixed 2.1rem .toolbar-pill with no coarse override.
    ['styles/collection.css', '.card-list-bulk-toolbar .toolbar-pill'],
    // The card menu's rows. A phone's long-press opens the floating menu
    // now (2026-09-25), not the bottom sheet whose rows alone had the floor,
    // so every row takes it: they computed to ~37px without it.
    ['styles/playtest.css', '.playtest-ctx-action'],
    // The collection browser's "Clear all" text link in the result line
    // (E586): an inline link, so the floor is the only thing giving it a box.
    ['components/share/CollectionBrowser.css', '.collection-browser .collection-browser-clear'],
    // The trade review (sheet, dock, tray). Stepper and remove are 28px boxes
    // in a one-line row, so they ghost; the thumb, printing line, note toggle
    // and tray button are free-standing and grow their own box.
    ['components/trade/TradeReview.tsx', '.trade-review-step::after'],
    ['components/trade/TradeReview.tsx', '.trade-review-remove::after'],
    ['components/trade/TradeReview.css', '.trade-review-thumb-btn'],
    ['components/trade/TradeReview.css', '.trade-review-printing'],
    ['components/trade/TradeReview.css', '.trade-review-note-toggle'],
    ['components/trade/TradeReview.css', '.trade-tray-cta'],
    // The profile's "Resume" link in the saved-draft line (E586): inline text.
    ['components/profile/ProfileHeader.css', '.public-profile-resume-link'],
    // The trade "+" on a card tile: a 30px circle in the tile's caption corner,
    // between the art above and the neighboring tile, so it ghosts. Hit-test
    // reasoning (measured geometry, phone 3-up grid with an 8px gap): the
    // button sits 4px from the cell's right edge and 3px above its bottom, so
    // the 44px ghost reaches 3px past the right edge and 4px below the bottom,
    // both inside the 8px grid gap, never into the neighboring tile or the
    // row below; upward it reaches 4px into the art's bottom edge, which holds
    // no control on this surface (the corner badges sit above that).
    ['components/trade/TradeAddButton.tsx', '.trade-add::after'],
    // The incoming review's Counter / Decline pair answer a real offer, so they
    // take the floor on their real boxes (`.btn` is 32-36px by default).
    ['components/trade/TradeIncomingReview.css', '.trade-incoming-actions .btn'],
  ];

  // The shared kebab trigger is its own control, not one crowded into a dense
  // row: it takes the floor on its REAL box, on BOTH axes. The width half alone
  // let the pod hub's header trigger ship at 44×20 (playtest batch 9), and the
  // generic check below is satisfied by either axis — so this one names both.
  it('.overflow-menu-trigger takes the 44px coarse floor on both axes', () => {
    const found = blocks(read('components/overlays/OverflowMenu.css'), '.overflow-menu-trigger');
    expect(found.some((b) => /min-width:\s*(?:44px|2\.75rem)/.test(b))).toBe(true);
    expect(found.some((b) => /min-height:\s*(?:44px|2\.75rem)/.test(b))).toBe(true);
  });

  /**
   * The collection tile's binder/deck badges are the one control where the
   * 44px floor is unreachable on BOTH axes, so they carry their own guard with
   * the measured numbers rather than sitting in CONTROLS above.
   *
   *  - Vertically, the ghost is capped at the badge row's 36px because a 44px
   *    ghost overhangs the card art in a 118x208 tile and steals the tile's
   *    own tap, which is what opens the card (board E316).
   *  - Horizontally, the two badges sit 33.8px apart in the tile corner. A
   *    44px-wide ghost overlapped its sibling by ~10px, and the badge painted
   *    later won that strip — measured 2026-09-20 with elementFromPoint, and
   *    caught by the nightly journey's overlapping-target check: a tap on the
   *    deck badge opened the BINDER sheet.
   *
   * 33.8x36 clears WCAG 2.5.8's 24x24 AA target for a secondary action nested
   * inside a primary one. Anything bigger has to come from moving the badges
   * out of the art overlay, not from a floor.
   */
  it('the collection tile badges ghost to their own pitch, not to 44px', () => {
    for (const selector of ['.card-list-binder-badge::after', '.card-list-deck-badge::after']) {
      const found = blocks(read('styles/collection.css'), selector);
      expect(found, `no rule for ${selector}`).not.toEqual([]);
      expect(
        found.some((b) => /width:\s*calc\(100% \+ var\(--space-1\)\)/.test(b)),
        `${selector} must ghost to its pitch — a 44px width overlaps the sibling badge`
      ).toBe(true);
      expect(
        found.some((b) => /height:\s*36px/.test(b)),
        `${selector} must stay capped at the row height — 44px overhangs the card art`
      ).toBe(true);
    }
  });

  /**
   * A .tsx entry in CONTROLS is a control that takes its ghost from the shared
   * `.touch-ghost` class (forms-banners.css) instead of a rule of its own: the
   * module must put `touch-ghost` in the same class string as the host, and
   * the shared rule must still be a 44px box inside a coarse-pointer block.
   */
  function ghostApplied(tsx: string, host: string): boolean {
    const token = host.replace(/::after$/, '').replace(/^\./, '');
    const hostRe = new RegExp(`(?<![\\w-])${token}(?![\\w-])`);
    return [...read(tsx).matchAll(/["'`]([^"'`\n]*)["'`]/g)].some(
      (m) => hostRe.test(m[1]) && /(?<![\w-])touch-ghost(?![\w-])/.test(m[1])
    );
  }

  it('.touch-ghost is a centered 44px box on coarse pointers', () => {
    const css = read('styles/forms-banners.css');
    const at = css.indexOf('.touch-ghost::after');
    expect(css.lastIndexOf('@media (pointer: coarse)', at)).toBeGreaterThan(-1);
    const found = blocks(css, '.touch-ghost::after');
    expect(found.some((b) => /width:\s*44px/.test(b) && /height:\s*44px/.test(b))).toBe(true);
    expect(found.some((b) => /position:\s*absolute/.test(b))).toBe(true);
    expect(found.some((b) => /translate\(-50%,\s*-50%\)/.test(b))).toBe(true);
  });

  for (const [file, selector] of CONTROLS) {
    if (file.endsWith('.tsx')) {
      it(`${selector} reaches 44px on touch through .touch-ghost`, () => {
        expect(
          ghostApplied(file, selector),
          `${selector}'s host in ${file} lost its touch-ghost class`
        ).toBe(true);
      });
      continue;
    }
    it(`${selector} reaches 44px on touch`, () => {
      const found = blocks(read(file), selector);
      expect(found, `no rule for ${selector} in ${file}`).not.toEqual([]);
      expect(
        // 2.75rem is the same 44px at the default root size, and is the
        // better spelling (it scales with the user's font-size preference),
        // so the floor must be expressible either way — otherwise the guard
        // quietly pushes authors toward the px form to get a green tick.
        found.some((b) => /(?:min-)?(?:width|height):\s*(?:44px|2\.75rem)/.test(b)),
        `${selector} (${file}) stays below the 44px coarse-pointer floor — ` +
          `add a @media (pointer: coarse) block sizing it to 44px`
      ).toBe(true);
    });
  }
});

describe('segmented-control options carry the coarse floor on the SPAN', () => {
  // Label-wrapping-a-hidden-radio segmented controls (the config-surface kit,
  // binder mode toggle, rule editor pills, scry mode): the inner <span> owns
  // the padding and text. A 44px floor on the LABEL wrapper grows the pill but
  // leaves the span text-height and top-aligned inside it — the Private /
  // Public toggle shipped that way on phones (2026-09-10). The floor lives on
  // the span, and the span centers (same placement as .home-hero-scope-option).
  // The kit's span selector is a child combinator: a descendant one also hit
  // spans nested in a caller's label (segmented-option-span.test.ts).
  const OPTIONS: Array<[string, string, string]> = [
    ['components/shared/form.css', '.segmented-option', ' > span'],
    ['playtest/components/ScrySheet.css', '.playtest-scry-mode', ' span'],
  ];

  for (const [file, option, spanSel] of OPTIONS) {
    it(`${option} span reaches 44px on touch and centers its text`, () => {
      const css = read(file);
      const span = blocks(css, `${option}${spanSel}`);
      expect(span, `no rule for ${option} span in ${file}`).not.toEqual([]);
      expect(
        span.some((b) => /min-height:\s*(?:44px|2\.75rem)/.test(b)),
        `${option} span (${file}) has no coarse 44px floor — put it on the span, not the label`
      ).toBe(true);
      expect(
        span.some((b) => /display:\s*(?:inline-)?flex/.test(b) && /align-items:\s*center/.test(b)),
        `${option} span (${file}) must be a centering flex box, or the floor top-aligns its text`
      ).toBe(true);
      expect(
        blocks(css, option).some((b) => /min-height:\s*(?:44px|2\.75rem)/.test(b)),
        `${option} (${file}) carries the floor on the label wrapper — move it to the span`
      ).toBe(false);
    });
  }
});

// Every page's overlays render inside `.app-main`, a scroller. In iOS Safari
// 18.3 `-webkit-overflow-scrolling: touch` on a scroller clips its
// `position: fixed` descendants to the scroller's box whatever their z-index,
// so the tab bar covered the bottom of the life counter and playtest boards
// and their menus. Momentum scrolling has been the default since iOS 13, so
// the property buys nothing anywhere. happy-dom cannot paint: this only keeps
// the declaration out; the clip itself was shown in the iOS 18.3 simulator.
describe('no scroller opts into -webkit-overflow-scrolling', () => {
  const sources = (readdirSync(srcRoot, { recursive: true }) as string[]).filter(
    (f) => /\.(css|tsx?)$/.test(f) && !/\.test\.tsx?$/.test(f)
  );

  it('finds the stylesheets it is asserting against', () => {
    expect(sources).toContain(join('styles', 'base-layout.css'));
  });

  it('declares it nowhere, in CSS or inline styles', () => {
    const offenders = sources.filter((f) =>
      /-webkit-overflow-scrolling\s*:|WebkitOverflowScrolling/.test(
        read(f).replace(/\/\*[\s\S]*?\*\//g, '')
      )
    );
    expect(offenders).toEqual([]);
  });
});
