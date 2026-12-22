/**
 * Single keyboard layer for the whole app.
 *
 * Replaces the old split between `platform.initKeyboard()` (a `.keyboard-open`
 * class + a blunt scrollIntoView) and the one-off `useVisualViewport` hook
 * (consumed by exactly one component). There is now one writer of keyboard
 * state, consumed from CSS: `--keyboard-inset` (px) and the `.keyboard-open`
 * class on <html>. A fixed bottom sheet docks at `bottom: var(--keyboard-inset)`,
 * a scroll region sets `scroll-padding-bottom`, and so on. There is no JS hook;
 * add one the day a component has to compute geometry from the inset.
 *
 * The inset reads only where the keyboard floats over the layout viewport
 * (iOS Safari). Chrome for Android follows `interactive-widget=resizes-content`
 * in index.html and shrinks the layout viewport instead, so the inset stays 0
 * there and fixed surfaces move up with the resize on their own.
 *
 * Why `visualViewport` is the primitive: the on-screen keyboard floats over
 * the layout viewport, so the inset is the gap a `position: fixed; bottom: 0`
 * element must clear.
 */

export interface KeyboardState {
  /** Pixels the on-screen keyboard occupies at the bottom of the layout
   *  viewport. */
  inset: number;
  /** Visible viewport height in px (excludes the keyboard). */
  viewportHeight: number;
  /** Whether a phone's on-screen keyboard is currently shown: more than
   *  KEYBOARD_MIN covered. A tablet's hardware-keyboard bar is an `inset`
   *  (content clears it), not this. */
  isOpen: boolean;
}

let state: KeyboardState = {
  inset: 0,
  viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
  isOpen: false,
};

/** A visual viewport this much shorter than the layout one is a keyboard, not
 *  a browser toolbar or the bar a hardware keyboard leaves on screen (px). */
const KEYBOARD_MIN = 150;

let initialized = false;
/** The layout viewport's height at the last recompute. */
let lastLayoutHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
const subscribers = new Set<() => void>();

function emit(next: KeyboardState): void {
  const was = state;
  state = next;
  const root = document.documentElement;
  root.style.setProperty('--keyboard-inset', `${next.inset}px`);
  // The height left above the keyboard, for a sheet to fit in.
  if (next.isOpen) root.style.setProperty('--keyboard-room', `${next.viewportHeight}px`);
  else root.style.removeProperty('--keyboard-room');
  root.classList.toggle('keyboard-open', next.isOpen);
  // On the leading edge of the keyboard opening (or anything else covering the
  // bottom), pull the focused field clear of it. Covers inputs inside fixed
  // containers (sheets, modal headers) that the native resize repositions but
  // doesn't auto-scroll within.
  if ((next.isOpen && !was.isOpen) || (next.inset > 0 && was.inset === 0)) {
    scrollFocusedIntoView(next.isOpen);
  }
  subscribers.forEach((fn) => fn());
}

function recompute(): void {
  const vv = window.visualViewport;
  let inset = 0;
  let viewportHeight = window.innerHeight;
  let isOpen = false;
  if (vv) {
    // The visual viewport spans [offsetTop, offsetTop + height] of the layout
    // viewport; whatever remains at the bottom is the keyboard. Only while a
    // text field has focus and the page isn't pinch-zoomed, though: a zoomed
    // visual viewport is smaller by the zoom factor, and that gap read as an
    // open keyboard, lifting every sheet off the bottom edge (STYLE_GUIDE
    // requires pinch-zoom to work).
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && isTextInput(active);
    if (typing && vv.scale <= 1.01) {
      // Measured against the layout viewport. iOS scrolls the page to reveal
      // the field and shrinks `innerHeight` as it does, so that sum went
      // negative and the keyboard read as closed.
      const layout = document.documentElement.clientHeight || window.innerHeight;
      inset = Math.max(0, Math.round(layout - vv.height - vv.offsetTop));
      // Open is not the same as covering: once the page has scrolled by the
      // whole keyboard, nothing at the bottom is left to clear. And covering is
      // not the same as open: an iPad's hardware-keyboard bar is an inset, but
      // it takes no room worth rearranging the page for.
      isOpen = layout - vv.height > KEYBOARD_MIN;
    }
    viewportHeight = Math.round(vv.height);
  }
  // Chrome for Android resizes the layout viewport for the keyboard instead
  // (interactive-widget=resizes-content), so the inset stays 0 and the
  // leading edge in emit() never fires. A layout viewport that shrank while a
  // text field has focus is that keyboard: pull the field clear the same way,
  // so a field in a dialog body that the resize left below its scroll edge
  // comes back into view (1024 x 768 to 1024 x 400 with Notes focused).
  const shrank = window.innerHeight < lastLayoutHeight;
  lastLayoutHeight = window.innerHeight;
  const active = document.activeElement;
  if (shrank && inset === 0 && active instanceof HTMLElement && isTextInput(active)) {
    scrollFocusedIntoView(true);
  }
  emit({ inset, viewportHeight, isOpen });
}

/** `roomWanted`: a keyboard took the room, not just a bar at the bottom. */
function scrollFocusedIntoView(roomWanted: boolean): void {
  requestAnimationFrame(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && isTextInput(el)) {
      // `nearest`, not `center`: a field already in view (a sticky toolbar's
      // search, a sheet header) stays where it is instead of jumping. A page's
      // search field goes to the top, so its results get the room the header
      // above it was taking. It is the pill that scrolls there, not the input:
      // its `scroll-margin-top` is what keeps it below a pinned tab strip.
      const pill = roomWanted && !el.closest('[role="dialog"]') && el.closest('.search-pill');
      (pill || el).scrollIntoView({ block: pill ? 'start' : 'nearest', behavior: 'smooth' });
    }
  });
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
  'hidden',
]);

/** Whether focusing `el` brings up the on-screen keyboard (or a date wheel): a text field. */
export function isTextInput(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * Wire the keyboard layer once at boot, before the first render so the initial
 * paint already carries `--keyboard-inset: 0px`. Idempotent.
 */
export function initKeyboardLayer(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', recompute);
    vv.addEventListener('scroll', recompute);
  }
  window.addEventListener('resize', recompute);
  // Focus leaving a text field can close the keyboard with no viewport resize
  // (a hardware keyboard, an already-settled viewport), and the inset must
  // not outlive the field. focusout fires before activeElement moves, so read
  // it a task later.
  document.addEventListener('focusin', recompute);
  document.addEventListener('focusout', () => window.setTimeout(recompute, 0));
  recompute();
}

/** Whether an on-screen keyboard is showing now. False for a hardware keyboard,
 *  and on browsers that resize the layout viewport instead (Chrome for Android). */
export function virtualKeyboardOpen(): boolean {
  return state.isOpen;
}

/**
 * Close the on-screen keyboard from `field`. Call it only when
 * `virtualKeyboardOpen()`: a hardware keyboard user (an iPad with a keyboard)
 * keeps typing where they are. Focus moves to `to` (a named results region; it gets tabindex=-1) so a
 * screen reader lands on what the keyboard was covering, not on <body>; with
 * nothing to move to, the field just blurs. A field that already lost focus
 * is left alone.
 */
export function dismissKeyboard(field: HTMLElement, to?: HTMLElement | null): void {
  if (document.activeElement !== field) return;
  if (to?.isConnected) {
    if (!to.hasAttribute('tabindex')) to.setAttribute('tabindex', '-1');
    to.focus({ preventScroll: true });
    if (document.activeElement === to) return;
  }
  field.blur();
}

/**
 * Open the phone keyboard now, for a text field that mounts after this tap.
 * iOS opens the keyboard only for a focus inside the user's gesture, and a
 * field on a lazily loaded route mounts after it, so the Search tab focuses
 * this off-screen input in its own tap. Moving focus from one input to
 * another keeps the keyboard up, so the page's field takes it over on mount
 * (`keyboardPrimed()` says it should). The primer exists only while it holds
 * the keyboard: it leaves the DOM the moment it loses focus (the page claimed
 * it), when the page calls `releaseKeyboardPrimer()` on mount, or after
 * PRIMER_MAX_MS if the route never arrives. While held it is a real labelled
 * text field, so a screen reader announces what the tap opened.
 */
let primer: HTMLInputElement | null = null;
let primerTimer: number | undefined;
const PRIMER_MAX_MS = 8000;

function dropPrimer(el: HTMLInputElement): void {
  window.clearTimeout(primerTimer);
  primerTimer = undefined;
  if (primer === el) primer = null;
  el.remove();
}

export function primeKeyboard(label = 'Search'): void {
  if (typeof document === 'undefined') return;
  window.clearTimeout(primerTimer);
  if (!primer) {
    const el = document.createElement('input');
    el.type = 'text';
    el.tabIndex = -1;
    el.setAttribute('aria-label', label);
    for (const [k, v] of [
      ['autocomplete', 'off'],
      ['autocorrect', 'off'],
      ['autocapitalize', 'none'],
      ['spellcheck', 'false'],
      ['enterkeyhint', 'search'],
    ]) {
      el.setAttribute(k, v);
    }
    // 16px so iOS doesn't zoom; on screen (fixed, top) so iOS doesn't scroll to it.
    el.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px;pointer-events:none';
    el.addEventListener('blur', () => dropPrimer(el));
    document.body.appendChild(el);
    primer = el;
  }
  const el = primer;
  el.focus({ preventScroll: true });
  // One timer, reset by every tap: a second tap is never cut short by the first.
  primerTimer = window.setTimeout(() => {
    if (document.activeElement === el) el.blur();
    else dropPrimer(el);
  }, PRIMER_MAX_MS);
}

/** Whether `primeKeyboard()` is holding the keyboard for a field about to mount. */
export function keyboardPrimed(): boolean {
  return primer !== null && typeof document !== 'undefined' && document.activeElement === primer;
}

/** The page has mounted: let go of a primer its field didn't claim. */
export function releaseKeyboardPrimer(): void {
  const el = primer;
  if (!el) return;
  if (document.activeElement === el) el.blur();
  else dropPrimer(el);
}

/**
 * `onMouseDown`/`onPointerDown` handler for a control that sits beside a focused
 * text field but must NOT steal focus from it — e.g. a show/hide-password eye
 * toggle. Pressing such a button normally blurs the input, and a blur dismisses
 * the on-screen keyboard, so the user loses the keyboard every time they peek at
 * their password. Preventing the default on the press stops the focus shift; the
 * button's `onClick` still fires, so the toggle itself is unaffected.
 */
export function preventFocusSteal(e: { preventDefault: () => void }): void {
  e.preventDefault();
}
