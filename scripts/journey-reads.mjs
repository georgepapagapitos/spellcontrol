// What the journey reads off a screen, kept apart from the walk so vitest can
// run each one against the real component (src/test and the component tests).
// The walk runs only at night, so a renamed class or a new layout used to show
// up there first, as a red run over an app that was fine.
//
// The functions run in the page: puppeteer serializes them, so none may use
// anything outside its own body.

/** The card count on the deck editor's hero meta line, or null if it isn't there. */
export function readDeckCardCount() {
  const text = document.querySelector('.binder-hero-meta')?.textContent ?? '';
  const m = text.match(/(\d+)\s+cards?\b/);
  return m ? Number(m[1]) : null;
}

/**
 * A table menu's open submenu, flown out beside the menu or (with no room on
 * either side) opened in its place behind a Back row. The parent row's
 * `is-open` class exists only in the first of those, and in the second the
 * panel itself is `display: contents`, so it has no box to be "visible". A
 * row inside the panel has one either way.
 */
export const OPEN_SUBMENU_ROW = '[data-menu-panel="1"] [role^="menuitem"]';

/** The whole submenu panel, flown out or in place. */
export const SUBMENU_PANEL = '[data-menu-panel="1"]';

/** The binder page viewer's boxes: the track, the active page and the caption. */
export function readBinderViewer() {
  const box = (sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r
      ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }
      : null;
  };
  return {
    vw: innerWidth,
    vh: innerHeight,
    track: box('.binder-pages-track'),
    page: box('.binder-pages-slide.is-active .binder-pages-page'),
    caption: box('.binder-pages-panel'),
  };
}

/**
 * The page is on screen and centered in the track, and the track plus whatever
 * sits beside it is exactly the viewport. The caption is a band under the page,
 * except on a short landscape screen, where it is a column beside it and the
 * track is that much narrower (BinderPagePreview.css).
 */
export function binderViewerFits({ vw, vh, track, page, caption }) {
  if (!track || !page || !caption) return false;
  const beside = caption.left >= track.right - 1 ? caption.width : 0;
  return (
    Math.abs(track.width + beside - vw) <= 1 &&
    caption.right <= vw + 1 &&
    page.left >= 0 &&
    page.right <= vw &&
    page.bottom <= vh &&
    Math.abs(page.left + page.width / 2 - (track.left + track.width / 2)) <= 2
  );
}
