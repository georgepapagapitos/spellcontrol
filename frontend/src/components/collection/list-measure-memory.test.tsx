// @vitest-environment happy-dom
/**
 * E1198: Back to the collection list landed on other rows. The list is
 * virtualized and forgot the heights it had measured when the page unmounted,
 * so the restored offset was read against estimates. Remembering them must not
 * leave a stale height uncorrected (the rows jump on the way back up), and must
 * not make a row's new height cost a walk of the whole list.
 */
import { act, render } from '@testing-library/react';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeepMeasurements, useMeasureId, useMeasuredRows } from './list-measure-memory';

const scroller: HTMLElement = document.body.appendChild(document.createElement('div'));
const scrolled = vi.fn();
let list: Virtualizer<HTMLElement, Element>;
let keysRead = 0;
const keyOf = (index: number) => {
  keysRead++;
  return index;
};

/** A ResizeObserver whose deliveries the test makes by hand. */
const observers: FakeObserver[] = [];
class FakeObserver {
  seen = new Set<Element>();
  constructor(readonly deliver: ResizeObserverCallback) {
    observers.push(this);
  }
  observe(el: Element) {
    this.seen.add(el);
  }
  unobserve(el: Element) {
    this.seen.delete(el);
  }
  disconnect() {
    this.seen.clear();
  }
}

function List({ order, count }: { order: string; count: number }) {
  const id = useMeasureId(order);
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    ...useMeasuredRows(id, count),
    count,
    getScrollElement: () => scroller,
    getItemKey: keyOf,
    estimateSize: () => 50,
    scrollToFn: scrolled,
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

/** Row elements take their heights the way the list's do: attach, then observe. */
function deliver(sizes: Array<[index: number, size: number]>) {
  const rows = sizes.map(([index]) => {
    const row = document.body.appendChild(document.createElement('div'));
    row.setAttribute('data-index', String(index));
    Object.defineProperty(row, 'offsetHeight', { value: 50 });
    act(() => list.measureElement(row));
    return row;
  });
  const observer = observers.find((o) => o.seen.has(rows[0]))!;
  act(() =>
    observer.deliver(
      rows.map(
        (target, i) =>
          ({
            target,
            borderBoxSize: [{ blockSize: sizes[i][1], inlineSize: 0 }],
          }) as unknown as ResizeObserverEntry
      ),
      observer as unknown as ResizeObserver
    )
  );
}

/** Leave a list that had measured one 120px row among 50px estimates. */
function leave(order: string, key?: string) {
  const view = mount(order, 100, key);
  deliver([[3, 120]]);
  view.unmount();
}

const remembered = (order: string, count = 100, key?: string) => {
  const view = mount(order, count, key);
  const size = list.getTotalSize();
  view.unmount();
  return size !== count * 50;
};

/** How far new row heights move a list scrolled well past them, going up. */
function movedBy(sizes: Array<[index: number, size: number]>) {
  list.scrollOffset = 2000;
  list.scrollDirection = 'backward';
  const last = () => scrolled.mock.calls.at(-1)?.[1].adjustments ?? 0;
  const before = last();
  deliver(sizes);
  return last() - before;
}

const width = window.innerWidth;
const setWidth = (value: number) =>
  Object.defineProperty(window, 'innerWidth', { configurable: true, value });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver);
  scrolled.mockClear();
});

afterEach(() => {
  document.documentElement.style.fontSize = '';
  document.documentElement.removeAttribute('data-typeset');
  setWidth(width);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  observers.length = 0;
});

describe('a virtualized list that was left and come back to', () => {
  it('starts from the heights it had measured, for the same order only', () => {
    leave('name');
    const back = mount('name');
    // The size cache is the library's; a rename there must fail here.
    expect(list.itemSizeCache).toBeInstanceOf(Map);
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
    // Row 3 was edited while away: corrected, as a first measurement would be.
    expect(movedBy([[3, 150]])).toBe(30);
    // Measured on this visit now, so it follows the virtualizer's usual rule.
    expect(movedBy([[3, 170]])).toBe(0);
    back.unmount();
  });

  it('keeps a remembered height that proves right', () => {
    leave('right');
    const back = mount('right');
    expect(movedBy([[3, 120]])).toBe(0);
    expect(list.getTotalSize()).toBe(99 * 50 + 120);
    expect(movedBy([[3, 150]])).toBe(0);
    back.unmount();
  });

  it('takes a stale height without walking the whole list for each row', () => {
    const rows = 13_000;
    const top = Array.from({ length: 20 }, (_, i) => i + 10);
    const changed = (size: number) => top.map((i): [number, number] => [i, size]);
    const cost = (order: string) => {
      const view = mount(order, rows);
      list.scrollOffset = 5000;
      keysRead = 0;
      deliver(changed(150));
      const read = keysRead;
      view.unmount();
      return read;
    };

    const first = mount('seeded', rows);
    deliver(changed(120));
    first.unmount();

    const fresh = cost('fresh');
    expect(cost('seeded')).toBeLessThan(fresh * 2);
  });

  it('reads only the measured rows when it saves', () => {
    const view = mount('cheap');
    deliver([[3, 120]]);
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
    expect(source).toContain('...useMeasuredRows(measureId, listCount)');
    expect(source).toContain('useKeepMeasurements(listVirtualizer, measureId, listCount)');
  });
});
