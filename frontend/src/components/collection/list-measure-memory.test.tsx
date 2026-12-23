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
import { describe, expect, it } from 'vitest';
import { measuredRows, useKeepMeasurements, useMeasureId } from './list-measure-memory';

const scroller: HTMLElement = document.createElement('div');
let list: Virtualizer<HTMLElement, Element>;

function List({ order }: { order: string }) {
  const id = useMeasureId(order);
  const virtualizer = useVirtualizer({
    count: 100,
    getScrollElement: () => scroller,
    estimateSize: () => 50,
    initialMeasurementsCache: measuredRows(id),
  });
  useKeepMeasurements(virtualizer, id);
  list = virtualizer;
  return null;
}

const mount = (order: string) =>
  render(
    <MemoryRouter initialEntries={[{ pathname: '/collection', key: 'entry' }]}>
      <List order={order} />
    </MemoryRouter>
  );

describe('a virtualized list that was left and come back to', () => {
  it('starts from the heights it had measured, for the same order only', () => {
    const first = mount('name');
    act(() => list.resizeItem(3, 120));
    first.unmount();

    const back = mount('name');
    expect(list.getTotalSize()).toBe(99 * 50 + 120);
    back.unmount();

    mount('price');
    expect(list.getTotalSize()).toBe(100 * 50);
  });

  it('is what the collection list does', () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'card-list-table-layout.ts'),
      'utf8'
    );
    expect(source).toContain('initialMeasurementsCache: measuredRows(measureId)');
    expect(source).toContain('useKeepMeasurements(listVirtualizer, measureId)');
  });
});
