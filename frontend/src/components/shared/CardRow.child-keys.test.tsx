// @vitest-environment happy-dom
/**
 * Enter and Space on a button inside a row (its ⋮, a badge) belong to that
 * button. The row used to take them: it cancelled the button's own click and
 * opened the card instead, so the card menu could not be opened from the
 * keyboard at all.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { EnrichedCard } from '@/types/index';
import { selectInteraction } from '@/components/app-shell/BulkSelectBar';
import { cubeRowKeyDown } from '@/pages/cube/shared';
import { CardRow } from './CardRow';

const card: EnrichedCard = {
  copyId: 'c1',
  name: 'Sol Ring',
  setCode: 'CMR',
  setName: 'Commander Legends',
  collectorNumber: '1',
  rarity: 'uncommon',
  scryfallId: 's1',
  purchasePrice: 1,
  sourceCategory: '',
  sourceFormat: 'plain',
  foil: false,
  finish: 'nonfoil',
};

/** True when the keydown kept its default, which for a button is its click. */
const press = (el: Element, key: string) => fireEvent.keyDown(el, { key });

describe.each(['Enter', ' '])('the %j key', (key) => {
  it('is left to a button inside a card row, and still opens the card from the row', () => {
    const onActivate = vi.fn();
    render(
      <MemoryRouter>
        <CardRow
          card={card}
          qty={1}
          onActivate={onActivate}
          menu={<button type="button">Card actions</button>}
        />
      </MemoryRouter>
    );
    const menu = screen.getByRole('button', { name: 'Card actions' });
    expect(press(menu, key)).toBe(true);
    expect(onActivate).not.toHaveBeenCalled();

    expect(press(menu.closest('.collection-list-row')!, key)).toBe(false);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('is left to a button inside a tile in select mode', () => {
    const toggle = vi.fn();
    render(
      <div {...selectInteraction(true, false, toggle)} data-testid="tile">
        <button type="button">More</button>
      </div>
    );
    expect(press(screen.getByText('More'), key)).toBe(true);
    expect(toggle).not.toHaveBeenCalled();
    expect(press(screen.getByTestId('tile'), key)).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('is left to a button inside a cube row', () => {
    const open = vi.fn();
    render(
      <div
        role="button"
        tabIndex={0}
        data-testid="row"
        onKeyDown={(e) => cubeRowKeyDown(e, 3, open)}
      >
        <button type="button">Swap</button>
      </div>
    );
    expect(press(screen.getByRole('button', { name: 'Swap' }), key)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    press(screen.getByTestId('row'), key);
    expect(open).toHaveBeenCalledWith(3);
  });
});
