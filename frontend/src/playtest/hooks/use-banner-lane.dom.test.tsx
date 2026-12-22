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
const DELTA = 35;

function Table({ delta }: { delta: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useBannerLane(ref);
  return (
    <div data-testid="table">
      <div ref={ref} />
      <div className="playtest-trackers--corner">
        <div>{delta && <span className="playtest-life-table__delta">{delta}</span>}</div>
      </div>
      <div className="playtest-corner--tr" />
    </div>
  );
}

const rect = (left: number, width: number) =>
  ({ left, width, right: left + width, top: 12, bottom: 112, height: 100 }) as DOMRect;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(DELTA);
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    if (!el.classList.contains('playtest-life-table__delta')) return real(el);
    const floats = el.closest('[data-delta="float"]') !== null;
    return { position: floats ? 'absolute' : 'static', marginLeft: '0px' } as CSSStyleDeclaration;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.classList.contains('playtest-trackers--corner')) {
      const inRow = this.querySelector('.playtest-life-table__delta') !== null;
      const floats = this.closest('[data-delta="float"]') !== null;
      return rect(12, bare + (inRow && !floats ? DELTA : 0));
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
});
