// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBannerLane } from './use-banner-lane';

// happy-dom lays nothing out, so the geometry is stubbed: a phone's table with
// the life panel at its start and the menu column at its end. The panel's
// width holds the running change only while that is in the row, as in CSS.
let bare = 0;
let menuEnd = 0;
let menuWidth = 0;
let deltaWidth = 35;
/** Runs every live ResizeObserver callback, as a resize of the panel would. */
let resized = () => {};

/** `change` keys the element: LifeStrip mounts one per change. */
function Table({ delta, change = 0 }: { delta: string | null; change?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useBannerLane(ref);
  return (
    <div data-testid="table">
      <div ref={ref} />
      <div className="playtest-trackers--corner">
        <div>
          {delta && (
            <span key={change} className="playtest-life-table__delta">
              {delta}
            </span>
          )}
        </div>
      </div>
      <div className="playtest-corner--tr" />
    </div>
  );
}

const rect = (left: number, width: number) =>
  ({ left, width, right: left + width, top: 12, bottom: 112, height: 100 }) as DOMRect;

beforeEach(() => {
  deltaWidth = 35;
  const callbacks = new Set<() => void>();
  resized = () => callbacks.forEach((cb) => cb());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private cb: () => void) {}
      observe() {
        callbacks.add(this.cb);
      }
      disconnect() {
        callbacks.delete(this.cb);
      }
    }
  );
  // As in a browser: offsetWidth is a whole number, the rect is not.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() =>
    Math.round(deltaWidth)
  );
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    if (!el.classList.contains('playtest-life-table__delta')) return real(el);
    const floats = el.closest('[data-delta="float"]') !== null;
    return { position: floats ? 'absolute' : 'static', marginLeft: '0px' } as CSSStyleDeclaration;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.classList.contains('playtest-life-table__delta')) return rect(0, deltaWidth);
    if (this.classList.contains('playtest-trackers--corner')) {
      const inRow = this.querySelector('.playtest-life-table__delta') !== null;
      const floats = this.closest('[data-delta="float"]') !== null;
      return rect(12, bare + (inRow && !floats ? deltaWidth : 0));
    }
    if (this.classList.contains('playtest-corner--tr')) return rect(menuEnd - menuWidth, menuWidth);
    return rect(0, 390);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const flags = (el: HTMLElement) => [el.getAttribute('data-corners'), el.getAttribute('data-delta')];

describe('useBannerLane: where the running change stands', () => {
  it('stays in the row where the row has room (390px, 100% text)', async () => {
    [bare, menuEnd, menuWidth] = [158, 338, 45];
    const { getByTestId, rerender } = render(<Table delta={null} />);
    await act(async () => rerender(<Table delta="−3" />));
    expect(flags(getByTestId('table'))).toEqual([null, null]);
  });

  it('floats where only the change does not fit, and never stacks the table for it', async () => {
    [bare, menuEnd, menuWidth] = [158, 240, 45];
    const { getByTestId, rerender } = render(<Table delta={null} />);
    expect(flags(getByTestId('table'))).toEqual([null, null]);
    await act(async () => rerender(<Table delta="−3" />));
    expect(flags(getByTestId('table'))).toEqual([null, 'float']);
    // The answer holds on its own result, and goes with the change.
    await act(async () => rerender(<Table delta="−4" />));
    expect(flags(getByTestId('table'))).toEqual([null, 'float']);
    await act(async () => rerender(<Table delta={null} />));
    expect(flags(getByTestId('table'))).toEqual([null, null]);
  });

  it('floats wherever the stacks are stacked', () => {
    [bare, menuEnd, menuWidth] = [194, 234, 88];
    const { getByTestId } = render(<Table delta={null} />);
    expect(flags(getByTestId('table'))).toEqual(['stacked', 'float']);
  });

  // At 390px and 150% text, +20 measured 50.375px in the row and 50px floated,
  // with 0.2px of room between them, so each answer asked for the other.
  it('changes place at most once per change when the room is a fraction of a pixel', async () => {
    [bare, menuEnd, menuWidth, deltaWidth] = [158, 249.7, 45, 35.4];
    const { getByTestId, rerender } = render(<Table delta={null} />);
    const table = getByTestId('table');
    await act(async () => rerender(<Table delta="+20" />));
    const seen = [table.getAttribute('data-delta')];
    for (let i = 0; i < 20; i++) {
      resized();
      seen.push(table.getAttribute('data-delta'));
    }
    expect(seen.filter((v, i) => i > 0 && v !== seen[i - 1])).toEqual([]);
    expect(flags(table)).toEqual([null, 'float']);
  });

  it('keeps a floated change floating when its next number is narrower', async () => {
    [bare, menuEnd, menuWidth, deltaWidth] = [158, 249.7, 45, 34];
    const { getByTestId, rerender } = render(<Table delta="−19" />);
    const table = getByTestId('table');
    const seen = [table.getAttribute('data-delta')];
    for (const [text, width] of [
      ['−20', 37],
      ['−21', 34],
      ['−22', 37],
      ['−31', 33],
    ] as const) {
      deltaWidth = width;
      await act(async () => rerender(<Table delta={text} />));
      resized();
      seen.push(table.getAttribute('data-delta'));
    }
    expect(seen).toEqual([null, 'float', 'float', 'float', 'float']);
    await act(async () => rerender(<Table delta={null} />));
    expect(flags(table)).toEqual([null, null]);
  });

  it('starts the next change in the row, even straight after a floated one', async () => {
    [bare, menuEnd, menuWidth, deltaWidth] = [158, 249.7, 45, 37];
    const { getByTestId, rerender } = render(<Table delta="−20" change={1} />);
    expect(flags(getByTestId('table'))).toEqual([null, 'float']);
    deltaWidth = 30;
    await act(async () => rerender(<Table delta="+1" change={2} />));
    expect(flags(getByTestId('table'))).toEqual([null, null]);
  });

  it('lets go of the flag after the table unstacks during a change', async () => {
    [bare, menuEnd, menuWidth] = [194, 234, 88];
    const { getByTestId, rerender } = render(<Table delta="−3" />);
    const table = getByTestId('table');
    expect(flags(table)).toEqual(['stacked', 'float']);
    menuEnd = 800; // turned to landscape
    resized();
    expect(flags(table)).toEqual([null, 'float']);
    await act(async () => rerender(<Table delta={null} />));
    expect(flags(table)).toEqual([null, null]);
  });
});
