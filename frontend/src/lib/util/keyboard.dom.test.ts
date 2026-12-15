// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initKeyboardLayer, isTextInput, keyboardPrimed, primeKeyboard } from './keyboard';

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
  afterEach(() => vi.useRealTimers());

  it('holds focus for a field about to mount, then lets go if none claims it', () => {
    vi.useFakeTimers();
    expect(keyboardPrimed()).toBe(false);
    primeKeyboard();
    expect(keyboardPrimed()).toBe(true);
    expect(document.activeElement?.getAttribute('aria-hidden')).toBe('true');
    vi.advanceTimersByTime(3000);
    expect(keyboardPrimed()).toBe(false);
  });

  it('hands off: once a real field takes focus, it is no longer primed', () => {
    primeKeyboard();
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    expect(keyboardPrimed()).toBe(false);
    expect(document.activeElement).toBe(field);
  });
});

// A pinch-zoomed page has a smaller visual viewport, which read as an open
// keyboard and lifted every sheet off the bottom edge.
describe('keyboard inset', () => {
  it('reads 0 while pinch-zoomed or with no text field focused', () => {
    const vv = Object.assign(new EventTarget(), { height: 400, offsetTop: 0, scale: 2 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    initKeyboardLayer();
    const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset');
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    vv.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('0px');

    vv.scale = 1;
    vv.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('400px');

    field.blur();
    vv.dispatchEvent(new Event('resize'));
    expect(inset()).toBe('0px');
  });
});
