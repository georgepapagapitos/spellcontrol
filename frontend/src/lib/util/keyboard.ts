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
  /** Whether the on-screen keyboard is currently shown. */
  isOpen: boolean;
}

let state: KeyboardState = {
  inset: 0,
  viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
  isOpen: false,
};

let initialized = false;
const subscribers = new Set<() => void>();

function emit(next: KeyboardState): void {
  const wasOpen = state.isOpen;
  state = next;
  const root = document.documentElement;
  root.style.setProperty('--keyboard-inset', `${next.inset}px`);
  root.classList.toggle('keyboard-open', next.isOpen);
  // On the leading edge of the keyboard opening, pull the focused field clear
  // of it. Covers inputs inside fixed containers (sheets, modal headers) that
  // the native resize repositions but doesn't auto-scroll within.
  if (next.isOpen && !wasOpen) scrollFocusedIntoView();
  subscribers.forEach((fn) => fn());
}

function recompute(): void {
  const vv = window.visualViewport;
  let inset = 0;
  let viewportHeight = window.innerHeight;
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
      inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    }
    viewportHeight = Math.round(vv.height);
  }
  emit({ inset, viewportHeight, isOpen: inset > 0 });
}

function scrollFocusedIntoView(): void {
  requestAnimationFrame(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && isTextInput(el)) {
      // `nearest`, not `center`: a field already in view (a sticky toolbar's
      // search, a sheet header) stays where it is instead of jumping.
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
  recompute();
}

/**
 * Open the phone keyboard now, for a text field that mounts after this tap.
 * iOS opens the keyboard only for a focus inside the user's gesture, and a
 * field on a lazily loaded route mounts after it, so the Search tab focuses
 * this off-screen input in its own tap. Moving focus from one input to
 * another keeps the keyboard up, so the page's field takes it over on mount
 * (`keyboardPrimed()` says it should). If nothing claims it, it lets go.
 */
let primer: HTMLInputElement | null = null;
const PRIMER_HOLD_MS = 3000;

export function primeKeyboard(): void {
  if (typeof document === 'undefined') return;
  if (!primer) {
    primer = document.createElement('input');
    primer.type = 'text';
    primer.tabIndex = -1;
    primer.setAttribute('aria-hidden', 'true');
    primer.className = 'keyboard-primer';
    // 16px so iOS doesn't zoom; on screen (fixed, top) so iOS doesn't scroll to it.
    primer.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px;pointer-events:none';
  }
  if (!primer.isConnected) document.body.appendChild(primer);
  const el = primer;
  el.focus({ preventScroll: true });
  window.setTimeout(() => {
    if (document.activeElement === el) el.blur();
  }, PRIMER_HOLD_MS);
}

/** Whether `primeKeyboard()` is holding the keyboard for a field about to mount. */
export function keyboardPrimed(): boolean {
  return primer !== null && typeof document !== 'undefined' && document.activeElement === primer;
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
