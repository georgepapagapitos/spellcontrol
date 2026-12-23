// @vitest-environment happy-dom
/**
 * E1198: Back to the collection list landed on other rows. The list is
 * virtualized and forgot the heights it had measured when the page unmounted,
 * so the restored offset was read against estimates. Remembering them must not
 * leave a stale height uncorrected, or the rows jump on the way back up.
 */
import { act, render } from '@testing-library/react';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useKeepMeasurements, useMeasureId, useMeasuredRows } from './list-measure-memory';

const scroller: HTMLElement = document.createElement('div');
const scrolled = vi.fn();
let list: Virtualizer<HTMLElement, Element>;

function List({ order, count }: { order: string; count: number }) {
  const id = useMeasureId(order);
  const measured = useMeasuredRows(id, count);
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count,
    getScrollElement: () => scroller,
    estimateSize: () => 50,
    scrollToFn: scrolled,
    initialMeasurementsCache: measured,
  });
  useKeepMeasurements(virtualizer, id, count, measured);
  list = virtualizer;
  return null;
}

const mount = (order: string, count = 100, key = 'entry') =>
  render(
    <MemoryRouter initialEntries={[{ pathname: '/collection', key }]}>
      <List order={order} count={count} />
    </MemoryRouter>
  );

/** Leave a list that had measured one 120px row among 50px estimates. */
function leave(order: string, key?: string) {
  const view = mount(order, 100, key);
  act(() => list.resizeItem(3, 120));
  view.unmount();
}

const remembered = (order: string, count = 100, key?: string) => {
  const view = mount(order, count, key);
  const size = list.getTotalSize();
  view.unmount();
  return size !== count * 50;
};

/** How far a row's new height moves a list scrolled well past it, going up. */
function movedBy(index: number, size: number) {
  list.scrollOffset = 2000;
  list.scrollDirection = 'backward';
  scrolled.mockClear();
  const before = list.getTotalSize();
  act(() => list.resizeItem(index, size));
  expect(list.getTotalSize()).not.toBe(before);
  return scrolled.mock.calls.at(-1)?.[1].adjustments ?? 0;
}

const width = window.innerWidth;
const setWidth = (value: number) =>
  Object.defineProperty(window, 'innerWidth', { configurable: true, value });

afterEach(() => {
  document.documentElement.style.fontSize = '';
  document.documentElement.removeAttribute('data-typeset');
  setWidth(width);
  vi.restoreAllMocks();
});

describe('a virtualized list that was left and come back to', () => {
  it('starts from the heights it had measured, for the same order only', () => {
    leave('name');
    const back = mount('name');
    expect(list.getTotalSize()).toBe(99 * 50 + 120);
    back.unmount();
    expect(remembered('price')).toBe(false);
  });

  it('forgets them once the rows, width, text size or type set changed', () => {
    leave('rows');
    expect(remembered('rows', 99)).toBe(false);

    leave('wide');
    setWidth(width + 100);
    expect(remembered('wide')).toBe(false);

    leave('text');
    document.documentElement.style.fontSize = '32px';
    expect(remembered('text')).toBe(false);

    leave('type');
    document.documentElement.setAttribute('data-typeset', 'plain');
    expect(remembered('type')).toBe(false);
  });

  it('keeps the list still when a remembered height turns out stale', () => {
    leave('stale');
    const back = mount('stale');
    // Row 3 was edited while away: corrected once, like an estimate.
    expect(movedBy(3, 150)).toBe(30);
    // Measured on this visit now, so it follows the virtualizer's usual rule.
    expect(movedBy(3, 170)).toBe(0);
    back.unmount();
  });

  it('reads only the measured rows when it saves', () => {
    const view = mount('cheap');
    act(() => list.resizeItem(3, 120));
    const snapshot = vi.spyOn(list, 'takeSnapshot');
    view.unmount();
    expect(snapshot).not.toHaveBeenCalled();
    expect(remembered('cheap')).toBe(true);
  });

  it('asks for no computed style when nothing was saved', () => {
    const computed = vi.spyOn(window, 'getComputedStyle');
    const view = mount('never-left');
    expect(computed).not.toHaveBeenCalled();
    view.unmount();
  });

  it('remembers only the last few lists left', () => {
    for (let i = 0; i < 9; i++) leave('cap', `entry-${i}`);
    expect(remembered('cap', 100, 'entry-0')).toBe(false);
    expect(remembered('cap', 100, 'entry-8')).toBe(true);
  });

  it('is what the collection list does', () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'card-list-table-layout.ts'),
      'utf8'
    );
    expect(source).toContain('useMeasuredRows(measureId, listCount)');
    expect(source).toContain('initialMeasurementsCache: measured,');
    expect(source).toContain(
      'useKeepMeasurements(listVirtualizer, measureId, listCount, measured)'
    );
  });
});
