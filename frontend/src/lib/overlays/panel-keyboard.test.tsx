// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useMenuKeyboard } from './use-menu-keyboard';
import { fitToBand, watchPanelKeyboard } from './panel-keyboard';

function pointer(coarse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse, media: query }));
}

/** A panel with a field, closed by the shared hook. */
function Harness() {
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuKeyboard({ open, onClose: () => setOpen(false), panelRef, triggerRef, dialog: true });
  return (
    <>
      <button ref={triggerRef} type="button">
        Trigger
      </button>
      {open && (
        <div ref={panelRef} role="dialog">
          <button type="button">Done</button>
          <input aria-label="Power" />
        </div>
      )}
    </>
  );
}

const scrollPage = () => act(() => void fireEvent.scroll(document));
const isOpen = () => screen.queryByRole('dialog') !== null;

describe('a popover with a field, on a touch device', () => {
  beforeEach(() => {
    pointer(true);
    // The hook attaches its scroll listener a frame late.
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const open = () => {
    render(<Harness />);
    act(() => void vi.advanceTimersByTime(50));
  };
  const field = () => screen.getByLabelText('Power');

  it('stays open when the keyboard scrolls the page for its field', () => {
    open();
    act(() => field().focus());
    scrollPage();
    expect(isOpen()).toBe(true);
  });

  it('stays open while the keyboard slides away from that field', () => {
    open();
    act(() => field().focus());
    act(() => field().blur());
    act(() => void vi.advanceTimersByTime(300));
    scrollPage();
    expect(isOpen()).toBe(true);
    act(() => void vi.advanceTimersByTime(2000));
    scrollPage();
    expect(isOpen()).toBe(false);
  });

  it('closes when the user wheels the page, field or not', () => {
    open();
    act(() => field().focus());
    fireEvent.wheel(document.body);
    scrollPage();
    expect(isOpen()).toBe(false);
  });

  it('closes when the user drags the page', () => {
    open();
    act(() => field().focus());
    fireEvent.touchStart(field(), { touches: [{ clientY: 300 }] });
    fireEvent.touchMove(field(), { touches: [{ clientY: 240 }] });
    scrollPage();
    expect(isOpen()).toBe(false);
  });

  it('closes on a page scroll when no field has been used', () => {
    open();
    scrollPage();
    expect(isOpen()).toBe(false);
  });

  it('is unchanged with a mouse', () => {
    pointer(false);
    open();
    act(() => field().focus());
    scrollPage();
    expect(isOpen()).toBe(false);
  });
});

describe('keeping the panel above the keyboard', () => {
  const band = { top: 0, bottom: 410 };

  it('leaves a panel that is already visible', () => {
    expect(fitToBand({ top: 100, bottom: 300 }, band)).toEqual({ shift: 0, maxHeight: null });
  });
  it('lifts one the keyboard covers', () => {
    expect(fitToBand({ top: 250, bottom: 460 }, band)).toEqual({ shift: -58, maxHeight: null });
  });
  it('brings back one scrolled off the top', () => {
    expect(fitToBand({ top: -60, bottom: 100 }, band)).toEqual({ shift: 68, maxHeight: null });
  });
  it('caps one taller than the room', () => {
    expect(fitToBand({ top: 100, bottom: 700 }, band)).toEqual({ shift: -92, maxHeight: 394 });
  });

  it('moves the panel on the panel element, and puts it back when it stops', () => {
    pointer(true);
    const panel = document.body.appendChild(document.createElement('div'));
    const input = panel.appendChild(document.createElement('input'));
    panel.getBoundingClientRect = () => ({ top: 250, bottom: 460 }) as DOMRect;
    vi.stubGlobal('visualViewport', {
      offsetTop: 0,
      height: 410,
      scale: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    const watch = watchPanelKeyboard(
      () => panel,
      (node) => panel.contains(node)
    );
    input.focus();
    expect(panel.style.translate).toBe('0 -58px');
    watch.stop();
    expect(panel.style.translate).toBe('');
    panel.remove();
    vi.unstubAllGlobals();
  });
});
