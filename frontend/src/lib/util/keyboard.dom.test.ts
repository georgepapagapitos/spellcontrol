// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dismissKeyboard,
  initKeyboardLayer,
  isTextInput,
  keyboardPrimed,
  primeKeyboard,
  releaseKeyboardPrimer,
  virtualKeyboardOpen,
} from './keyboard';

describe('isTextInput', () => {
  it('counts typing controls and skips the rest', () => {
    const input = (type: string) => Object.assign(document.createElement('input'), { type });
    expect(isTextInput(input('text'))).toBe(true);
    expect(isTextInput(input('search'))).toBe(true);
    expect(isTextInput(input('number'))).toBe(true);
    expect(isTextInput(input('datetime-local'))).toBe(true);
    expect(isTextInput(document.createElement('textarea'))).toBe(true);
    for (const t of ['checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color']) {
      expect(isTextInput(input(t))).toBe(false);
    }
    expect(isTextInput(document.createElement('button'))).toBe(false);
  });
});

// E1162: the phone's Search tab opens the keyboard inside its own tap, on an
// off-screen input the page's field takes focus from on mount.
describe('primeKeyboard', () => {
  afterEach(() => {
    releaseKeyboardPrimer();
    vi.useRealTimers();
  });
  const primers = () => document.querySelectorAll('input[aria-label="Search"]').length;

  it('holds focus as a labelled field with the keyboard extras off', () => {
    primeKeyboard();
    expect(keyboardPrimed()).toBe(true);
    const el = document.activeElement as HTMLInputElement;
    expect(el.getAttribute('aria-hidden')).toBeNull();
    expect(el.getAttribute('aria-label')).toBe('Search');
    expect(el.getAttribute('autocomplete')).toBe('off');
    expect(el.getAttribute('autocorrect')).toBe('off');
    expect(el.getAttribute('spellcheck')).toBe('false');
  });

  it('leaves the DOM the moment the page claims focus', () => {
    primeKeyboard();
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    expect(keyboardPrimed()).toBe(false);
    expect(document.activeElement).toBe(field);
    expect(primers()).toBe(0);
    field.remove();
  });

  it('a second tap resets the hold instead of being cut short by the first', () => {
    vi.useFakeTimers();
    primeKeyboard();
    vi.advanceTimersByTime(6000);
    primeKeyboard();
    vi.advanceTimersByTime(6000);
    expect(keyboardPrimed(), 'still held 6s after the second tap').toBe(true);
    vi.advanceTimersByTime(2000);
    expect(keyboardPrimed()).toBe(false);
    expect(primers()).toBe(0);
  });

  it('the page releases one it did not claim', () => {
    primeKeyboard();
    releaseKeyboardPrimer();
    expect(keyboardPrimed()).toBe(false);
    expect(primers()).toBe(0);
  });
});

describe('keyboard layer', () => {
  const vv = Object.assign(new EventTarget(), { height: 400, offsetTop: 0, scale: 2 });
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  initKeyboardLayer();
  const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset');

  // A pinch-zoomed page has a smaller visual viewport, which read as an open
  // keyboard and lifted every sheet off the bottom edge.
  it('reads 0 while pinch-zoomed or with no text field focused', () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    vv.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('0px');

    vv.scale = 1;
    vv.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('400px');
    expect(virtualKeyboardOpen()).toBe(true);
    field.remove();
  });

  it('recomputes when focus leaves the field, with no viewport resize', async () => {
    vv.scale = 1;
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    expect(inset()).toBe('400px');
    field.blur();
    await new Promise((r) => setTimeout(r, 0));
    expect(inset()).toBe('0px');
    expect(virtualKeyboardOpen()).toBe(false);
    field.remove();
  });

  // Chrome for Android shrinks the layout viewport for the keyboard, so the
  // inset stays 0. The focused field must still be pulled back into view: a
  // dialog body's Notes field ended below its scroll edge at 1024 x 400.
  it('scrolls the focused field into view when the layout viewport shrinks', async () => {
    // Start with no keyboard: the visual viewport fills the layout viewport.
    vv.height = 800;
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    window.dispatchEvent(new Event('resize'));
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    const scroll = vi.fn();
    field.scrollIntoView = scroll;
    field.focus();
    await new Promise((r) => setTimeout(r, 50));
    expect(scroll, 'focusing with no keyboard scrolls nothing').not.toHaveBeenCalled();
    // Layout and visual viewports shrink together: no inset.
    vv.height = 400;
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await new Promise((r) => setTimeout(r, 50));
    expect(inset()).toBe('0px');
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
    // Growing back (the keyboard closing) does not scroll again.
    scroll.mockClear();
    vv.height = 800;
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await new Promise((r) => setTimeout(r, 50));
    expect(scroll).not.toHaveBeenCalled();
    field.remove();
  });
});

// iOS scrolls the page to reveal the field and shrinks `innerHeight` with the
// keyboard, so `innerHeight - height - offsetTop` went negative: the keyboard
// read as closed and nothing made room for it. Numbers are an iPhone 16 Pro's.
describe('an iOS page scrolled for the keyboard', () => {
  it('still reads the keyboard as open, and says how tall the room above it is', () => {
    const root = document.documentElement;
    const vv = window.visualViewport as unknown as { height: number; offsetTop: number };
    Object.defineProperty(root, 'clientHeight', { value: 678, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 455, configurable: true });
    Object.assign(vv, { height: 455, offsetTop: 223 });
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    (window.visualViewport as unknown as EventTarget).dispatchEvent(new Event('resize'));

    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('0px');
    expect(root.classList.contains('keyboard-open')).toBe(true);
    expect(root.style.getPropertyValue('--keyboard-room')).toBe('455px');

    Object.assign(vv, { height: 678, offsetTop: 0 });
    Object.defineProperty(window, 'innerHeight', { value: 678, configurable: true });
    (window.visualViewport as unknown as EventTarget).dispatchEvent(new Event('resize'));
    expect(root.classList.contains('keyboard-open')).toBe(false);
    expect(root.style.getPropertyValue('--keyboard-room')).toBe('');
    field.remove();
  });
});

// An iPad with a hardware keyboard keeps a bar of about 55px on screen. It read
// as a phone keyboard, which hid the Add cards tabs, the email banner and the
// sign-in title.
describe("a hardware keyboard's bar", () => {
  it('is something to stay clear of, not a keyboard to make room for', () => {
    const root = document.documentElement;
    const vv = window.visualViewport as unknown as { height: number; offsetTop: number };
    const resize = () =>
      (window.visualViewport as unknown as EventTarget).dispatchEvent(new Event('resize'));
    Object.defineProperty(root, 'clientHeight', { value: 678, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 678, configurable: true });
    Object.assign(vv, { height: 623, offsetTop: 0 });
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    resize();

    expect(root.style.getPropertyValue('--keyboard-inset')).toBe('55px');
    expect(root.classList.contains('keyboard-open')).toBe(false);
    expect(root.style.getPropertyValue('--keyboard-room')).toBe('');
    expect(virtualKeyboardOpen()).toBe(false);
    field.remove();
    Object.assign(vv, { height: 678 });
    resize();
  });
});

describe('a search field as the keyboard opens', () => {
  const vv = () => window.visualViewport as unknown as { height: number } & EventTarget;
  const resize = (height: number) => {
    vv().height = height;
    vv().dispatchEvent(new Event('resize'));
  };
  const scrollFor = async (dialog: boolean) => {
    Object.defineProperty(document.documentElement, 'clientHeight', {
      value: 678,
      configurable: true,
    });
    Object.defineProperty(window, 'innerHeight', { value: 678, configurable: true });
    resize(678);
    const wrap = document.createElement('div');
    if (dialog) wrap.setAttribute('role', 'dialog');
    wrap.innerHTML = '<div class="search-pill"><input></div>';
    const field = wrap.querySelector('input')!;
    const pill = wrap.querySelector<HTMLElement>('.search-pill')!;
    field.scrollIntoView = vi.fn();
    pill.scrollIntoView = vi.fn();
    document.body.appendChild(wrap);
    field.focus();
    resize(410);
    await new Promise((r) => setTimeout(r, 50));
    wrap.remove();
    resize(678);
    return { field: field.scrollIntoView, pill: pill.scrollIntoView };
  };

  // The page header was taking the room the results needed.
  it('goes to the top of the page, so results show under it', async () => {
    const scrolled = await scrollFor(false);
    // The pill, whose scroll-margin-top clears a hub's pinned tabs: a margin on
    // an ancestor does nothing for a scroll of the input.
    expect(scrolled.pill).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
    expect(scrolled.field).not.toHaveBeenCalled();
  });

  it('only comes into view in a dialog, whose own header stays', async () => {
    const scrolled = await scrollFor(true);
    expect(scrolled.field).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
    expect(scrolled.pill).not.toHaveBeenCalled();
  });
});

describe('dismissKeyboard', () => {
  it('moves focus to a named results region, else blurs', () => {
    const field = document.createElement('input');
    const region = document.createElement('ul');
    region.setAttribute('aria-label', 'Search results');
    document.body.append(field, region);
    field.focus();
    dismissKeyboard(field, region);
    expect(document.activeElement).toBe(region);
    expect(region.getAttribute('tabindex')).toBe('-1');

    field.focus();
    dismissKeyboard(field, null);
    expect(document.activeElement).not.toBe(field);
    field.remove();
    region.remove();
  });
});
