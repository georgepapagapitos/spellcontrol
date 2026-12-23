// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { CubeDetailPage } from './CubeDetailPage';

// E1199: an emptied cube read "180 cards · 4 players", drew health bars, and
// its shopping list said nothing on the market outranked the cards in it.
const ZERO = { W: 0, U: 0, B: 0, R: 0, G: 0, multicolor: 0, colorless: 0, land: 0 };
const empty: SavedCube = {
  id: 'e',
  name: 'Emptied',
  size: 180,
  cube: {
    size: 180,
    picks: [],
    byBucket: ZERO,
    targetByBucket: ZERO,
    gaps: [],
    shortfall: 180,
    poolSize: 0,
  },
  picks: [],
  isPhysical: false,
  savedAt: Date.now(),
};

beforeEach(() => {
  useCubeStore.setState({ size: 540, result: null, loadedId: null, saved: [empty] });
  useCollectionStore.setState({ cards: [], binders: [], hydrating: false });
});

describe('an empty cube', () => {
  it('says it is empty on every tab and judges nothing', () => {
    render(
      <MemoryRouter initialEntries={['/decks/cube/e']}>
        <Routes>
          <Route path="/decks/cube/:id" element={<CubeDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText(/0 cards/)).toBeTruthy();
    expect(screen.queryByText(/players|180/)).toBeNull();
    expect(screen.queryByText('Cube health')).toBeNull();
    for (const tab of ['Cards', 'Shopping list', 'Pull list by binder']) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(screen.getByText('This cube is empty.')).toBeTruthy();
      expect(screen.queryByText('No upgrades to buy.')).toBeNull();
    }
  });
});
