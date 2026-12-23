// @vitest-environment happy-dom
/**
 * E1198: Back to the collection list landed on other rows. The list is
 * virtualized and forgot the heights it had measured when the page unmounted,
 * so the restored offset was read against estimates.
 */
import { act, render } from '@testing-library/react';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { useKeepMeasurements, useMeasureId, useMeasuredRows } from './list-measure-memory';

const scroller: HTMLElement = document.createElement('div');
let list: Virtualizer<HTMLElement, Element>;

function List({ order, count }: { order: string; count: number }) {
  const id = useMeasureId(order);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller,
    estimateSize: () => 50,
    initialMeasurementsCache: useMeasuredRows(id, count),
  });
  useKeepMeasurements(virtualizer, id, count);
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

const width = window.innerWidth;
const setWidth = (value: number) =>
  Object.defineProperty(window, 'innerWidth', { configurable: true, value });

afterEach(() => {
  document.documentElement.style.fontSize = '';
  setWidth(width);
});

describe('a virtualized list that was left and come back to', () => {
  it('starts from the heights it had measured, for the same order only', () => {
    leave('name');
    const back = mount('name');
    expect(list.getTotalSize()).toBe(99 * 50 + 120);
    back.unmount();
    expect(remembered('price')).toBe(false);
  });

  it('forgets them once the rows, the width or the text size changed', () => {
    leave('rows');
    expect(remembered('rows', 99)).toBe(false);

    leave('wide');
    setWidth(width + 100);
    expect(remembered('wide')).toBe(false);

    leave('text');
    document.documentElement.style.fontSize = '32px';
    expect(remembered('text')).toBe(false);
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
    expect(source).toContain('initialMeasurementsCache: useMeasuredRows(measureId, listCount)');
    expect(source).toContain('useKeepMeasurements(listVirtualizer, measureId, listCount)');
  });
});
