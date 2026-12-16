// @vitest-environment happy-dom
/**
 * The fan is placed beside (or above) the pile row by the row's MEASURED box,
 * published on the board as `--pt-pile-span` and `--pt-shelf-h`. They used to
 * be sums of a 5.5rem button and card-width tiles; at 200% text the labels
 * made the real row twice that, and the fan covered the Hand button at every
 * size (overlay audit 2026-12-16, P2-5).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { DndContext } from '@dnd-kit/core';
import { Hand } from './Hand';

class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** A board on an 820px felt, with its pile row (stubRects sets where). */
function renderTable() {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  const view = render(
    <div className="playtest-board" style={{ ['--pt-card-w' as string]: '90px' }}>
      <div className="playtest-battlefield-wrap">
        <DndContext>
          <Hand cards={[{ id: 'c1', name: 'Card' }]} fan />
        </DndContext>
        <aside className="playtest-piles" />
      </div>
    </div>
  );
  return view;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubRects(rowLeft: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.classList.contains('playtest-piles')) return rect(rowLeft, 1000, 808, 1180);
    if (this.classList.contains('playtest-battlefield-wrap')) return rect(0, 0, 820, 1180);
    return rect(0, 0, 0, 0);
  });
}

describe('the pile row the fan stands beside', () => {
  it('publishes the measured row, not a sum of its parts', () => {
    stubRects(420);
    const { container } = renderTable();
    const board = container.querySelector<HTMLElement>('.playtest-board')!;
    expect(board.style.getPropertyValue('--pt-pile-span')).toBe('400px');
    expect(board.style.getPropertyValue('--pt-shelf-h')).toBe('180px');
    expect(board.dataset.fanRow).toBeUndefined();
  });

  it('gives the hand a row of its own when less than two cards of felt are left', () => {
    stubRects(40);
    const { container } = renderTable();
    const board = container.querySelector<HTMLElement>('.playtest-board')!;
    expect(board.style.getPropertyValue('--pt-pile-span')).toBe('780px');
    expect(board.dataset.fanRow).toBe('own');
  });
});
