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
 * A table menu's open submenu. Flown out beside the menu, its parent row is
 * marked `is-open`. With no room on either side it opens in the menu's place,
 * the parent row is gone and a Back row stands in for it.
 */
export const OPEN_SUBMENU =
  '.playtest-ctx-action--submenu.is-open, [data-menu-panel="1"] [aria-label^="Back from"]';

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
 * The page is on screen and centered in the track, the track starts at the
 * screen's left edge, and the track plus whatever sits beside it is exactly the
 * viewport. The caption is a band under the page, except on a short landscape
 * screen, where it is a column beside it and the track is that much narrower
 * (the media query in BinderPagePreview.css).
 */
export function binderViewerFits({ vw, vh, track, page, caption }) {
  if (!track || !page || !caption) return false;
  const beside = caption.left >= track.right - 1 ? caption.width : 0;
  if (beside && !(vw > vh && vh <= 480)) return false;
  return (
    Math.abs(track.left) <= 1 &&
    Math.abs(track.width + beside - vw) <= 1 &&
    caption.right <= vw + 1 &&
    page.left >= 0 &&
    page.right <= vw &&
    page.bottom <= vh &&
    Math.abs(page.left + page.width / 2 - (track.left + track.width / 2)) <= 2
  );
}

/**
 * Answer the card scanner's match request in the page with "no match". The
 * nightly checks out without LFS, so the server has no scanner data and 503s,
 * and the scanner only posts when a frame of the fake camera looks like a card:
 * the screen failed on some runs and not others. Only that path is answered;
 * every other request, and a 503 from it, is as it was.
 */
export function answerScanMatch() {
  const real = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.pathname !== '/api/scanner/match') return real(input, init);
    return Promise.resolve(Response.json({ kind: 'miss', reason: 'no_candidates' }));
  };
}
