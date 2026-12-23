// @vitest-environment happy-dom
/**
 * E1198: Back in the phone list landed up to 133 rows off. A clipped mana cost
 * gets its "…" from a ResizeObserver, which reports after the scroll position
 * is restored; the cue widens its column, the line beside it wraps, and over a
 * thousand rows grow. The cues must be on before the offset is applied.
 */
import { act } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeCostClip } from '@/components/shared/mana-cost-clip';
import { useScrollRestoration } from './use-scroll-restoration';

// A browser reports to a ResizeObserver only after layout, never during commit.
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

/** A cost cell whose second symbol wrapped out of sight. */
const clippedCell = (cell: HTMLDivElement | null) => {
  if (!cell) return undefined;
  cell.querySelectorAll('.ms').forEach((symbol, i) => {
    symbol.getBoundingClientRect = () =>
      ({ top: i * 20, bottom: i * 20 + 13, left: 0, right: 13 }) as DOMRect;
  });
  return observeCostClip(cell);
};

describe('restoring a scroll position', () => {
  it('puts the clipped-cost cues on first, so the list is its final height', () => {
    const cuedAtRestore: boolean[] = [];
    let go: (to: string | number) => void = () => {};
    const scroller = document.createElement('div');
    scroller.scrollTo = ((options: ScrollToOptions) => {
      const cell = document.querySelector('.cost');
      if (options.top && cell) cuedAtRestore.push(cell.classList.contains('is-clipped'));
    }) as HTMLElement['scrollTo'];

    function App() {
      const navigate = useNavigate();
      go = navigate as typeof go;
      useScrollRestoration(scroller);
      return (
        <Routes>
          <Route
            path="/list"
            element={
              <div className="cost" ref={clippedCell}>
                <span className="ms" />
                <span className="ms" />
              </div>
            }
          />
          <Route path="/other" element={null} />
        </Routes>
      );
    }
    render(
      <MemoryRouter initialEntries={['/list']}>
        <App />
      </MemoryRouter>
    );
    Object.defineProperty(scroller, 'scrollTop', { value: 500, configurable: true });
    fireEvent.scroll(scroller);
    act(() => go('/other'));
    act(() => go(-1));
    expect(cuedAtRestore).toEqual([true]);
  });
});
