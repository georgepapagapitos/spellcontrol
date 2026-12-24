// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeckColorBalance } from './DeckColorBalance';

/** The shortfall flag: the ▾ glyph plus "short" in words. */
const flag = () => document.querySelector('.deck-color-balance-flag');

describe('DeckColorBalance', () => {
  it('renders a row for each color that has demand or production', () => {
    const { container } = render(
      <DeckColorBalance
        colorRequirements={{ W: 20, U: 0, B: 15, R: 8, G: 12 }}
        colorProduction={{ W: 18, U: 0, B: 14, R: 9, G: 11 }}
      />
    );
    const rows = container.querySelectorAll('.deck-color-balance-row');
    // W, B, R, G are present; U has neither demand nor production → omitted.
    expect(rows.length).toBe(4);
    expect(screen.getByText('White')).toBeTruthy();
    expect(screen.getByText('Black')).toBeTruthy();
    expect(screen.getByText('Red')).toBeTruthy();
    expect(screen.getByText('Green')).toBeTruthy();
    expect(screen.queryByText('Blue')).toBeNull();
  });

  it('shows cards and sources per color, in words', () => {
    const { container } = render(
      <DeckColorBalance colorRequirements={{ W: 20 }} colorProduction={{ W: 18 }} />
    );
    const values = Array.from(container.querySelectorAll('.deck-color-balance-value')).map(
      (n) => n.textContent
    );
    expect(values).toEqual(['20 cards', '18 sources']);
  });

  it('flags only the colors the castability read says spells miss', () => {
    render(
      <DeckColorBalance
        colorRequirements={{ B: 15, R: 8 }}
        colorProduction={{ B: 4, R: 9 }}
        shortColors={new Set(['B'])}
      />
    );
    expect(document.querySelectorAll('.deck-color-balance-flag')).toHaveLength(1);
  });

  it('flags nothing on the counts alone: more cards than sources is not a shortfall', () => {
    // Mono-blue Talrand: more blue cards than blue sources, every spell castable.
    render(<DeckColorBalance colorRequirements={{ U: 60 }} colorProduction={{ U: 33 }} />);
    expect(flag()).toBeNull();
  });

  it('never flags a color with zero demand and renders it neutral', () => {
    const { container } = render(
      <DeckColorBalance
        colorRequirements={{ G: 0 }}
        colorProduction={{ G: 5 }}
        shortColors={new Set(['G'])}
      />
    );
    expect(flag()).toBeNull();
    const row = container.querySelector('.deck-color-balance-row');
    expect(row?.classList.contains('deck-color-balance-row-neutral')).toBe(true);
  });

  it('shows an empty message with no colored mana', () => {
    render(<DeckColorBalance colorRequirements={{}} colorProduction={{}} />);
    expect(screen.getByText('No colored mana to balance.')).toBeTruthy();
  });

  it('links the sources count and adds a colorless row when sources are provided', () => {
    render(
      <DeckColorBalance
        colorRequirements={{ W: 10 }}
        colorProduction={{ W: 8, C: 3 }}
        sourcesByColor={{
          W: [{ name: 'Plains', count: 7 }],
          C: [{ name: 'Sol Ring', count: 1 }],
        }}
        onShowSources={() => {}}
      />
    );

    // White has a source list → its sources count opens it.
    expect(screen.getByRole('button', { name: 'Show the 8 white mana sources' })).toBeTruthy();
    // Colorless production surfaces its own row, with its sources count linked.
    expect(screen.getByText('Colorless')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show the 3 colorless mana sources' })).toBeTruthy();
  });

  it('shows a colorless row even when there is no colored demand', () => {
    render(<DeckColorBalance colorRequirements={{}} colorProduction={{ C: 5 }} />);
    expect(screen.queryByText('No colored mana to balance.')).toBeNull();
    expect(screen.getByText('Colorless')).toBeTruthy();
  });
});
