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
