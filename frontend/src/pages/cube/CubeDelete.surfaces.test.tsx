// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';

const { deleteCube } = vi.hoisted(() => ({ deleteCube: vi.fn() }));
vi.mock('@/lib/cube/delete-cube', () => ({ deleteCube }));
vi.mock('../../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: vi.fn(() => Promise.resolve(new Map())),
}));

import { CubeDetailPage } from './CubeDetailPage';
import { CubeIndexPage } from '../CubeIndexPage';

const cube = {
  id: 'a',
  name: 'Shelf',
  size: 180,
  cube: { size: 180, picks: [], byBucket: {}, targetByBucket: {}, gaps: [], poolSize: 0 },
  picks: [],
  isPhysical: false,
  savedAt: 0,
} as unknown as SavedCube;

beforeEach(() => {
  deleteCube.mockReset();
  useCubeStore.setState({ saved: [cube] });
  useCollectionStore.setState({ cards: [], binders: [], hydrating: false });
});

describe('every cube delete binds through deleteCube', () => {
  it.each([
    ['list', '/decks/cube', 'Actions for Shelf'],
    ['cube page', '/decks/cube/a', 'More actions'],
  ])('from the %s', (_where, path, menu) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/decks/cube" element={<CubeIndexPage />} />
          <Route path="/decks/cube/:id" element={<CubeDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: menu }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(deleteCube).toHaveBeenCalledWith('a');
  });
});
