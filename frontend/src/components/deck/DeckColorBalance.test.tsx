// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeckColorBalance } from './DeckColorBalance';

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

  it('calls no color short, not even one with no source', () => {
    const { container } = render(
      <DeckColorBalance
        colorRequirements={{ B: 15, R: 8, U: 60 }}
        colorProduction={{ B: 0, R: 9, U: 33 }}
      />
    );
    expect(container.textContent).not.toMatch(/short|▾/);
    expect(container.querySelector('.is-short, .is-warn')).toBeNull();
  });

  it('renders a color with no demand neutral', () => {
    const { container } = render(
      <DeckColorBalance colorRequirements={{ G: 0 }} colorProduction={{ G: 5 }} />
    );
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
