// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useToastsStore } from '../../store/toasts';
import type { GeneratedCube, Pick } from '../../lib/cube/generate';

vi.mock('../../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: vi.fn(() => Promise.resolve(new Map())),
}));
const { generate, poolFor } = vi.hoisted(() => ({ generate: vi.fn(), poolFor: vi.fn() }));
vi.mock('../../lib/cube/generate-async', () => ({ generateCubeAsync: generate }));
vi.mock('../../lib/cube/use-owned-pool', () => ({
  useOwnedCubePool: (_filters: unknown, ownCubeId: string) => {
    poolFor(ownCubeId);
    return { pool: [], loading: false, error: '', load: async () => [] };
  },
}));

import { CubeDetailPage } from './CubeDetailPage';
import { offeredSizeFloor } from './use-cube-rebuild';

const picks = (n: number, prefix: string, reason = 'goodstuff'): Pick[] =>
  Array.from({ length: n }, (_, i) => ({
    card: {
      name: `${prefix} ${i}`,
      oracleId: `${prefix}-${i}`,
      colors: ['R'],
      cmc: 1,
      typeLine: 'Instant',
      role: null,
    },
    bucket: 'R',
    reason,
  }));
const ZERO = { W: 0, U: 0, B: 0, R: 0, G: 0, multicolor: 0, colorless: 0, land: 0 };
const generated = (
  size: number,
  list: Pick[],
  format: 'limited' | 'commander' = 'limited'
): GeneratedCube => ({
  size: size as GeneratedCube['size'],
  format,
  picks: list,
  byBucket: ZERO,
  targetByBucket: ZERO,
  gaps: [],
  shortfall: 0,
  poolSize: list.length,
});
const saved = (id: string, cube: GeneratedCube): SavedCube => ({
  id,
  name: id,
  size: cube.size,
  cube,
  picks: [],
  isPhysical: false,
  savedAt: 0,
});

function Nav() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/decks/cube/b')}>
        go to b
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        browser back
      </button>
    </>
  );
}
function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Nav />
      <Routes>
        <Route path="/decks/cube/:id" element={<CubeDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}
const rebuild = () => fireEvent.click(screen.getByRole('button', { name: 'Rebuild the rest' }));
const row = (id: string) => useCubeStore.getState().saved.find((c) => c.id === id)!;
const undoToast = () => useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');

beforeEach(() => {
  generate.mockReset();
  poolFor.mockReset();
  useCollectionStore.setState({ cards: [], binders: [], hydrating: false });
  useDecksStore.setState({ decks: [] });
  useToastsStore.setState({ toasts: [] });
});

describe('a rebuild belongs to the cube it was started on', () => {
  it.each(['result', 'error'])('drops a %s that arrives after leaving', async (outcome) => {
    const b = saved('b', generated(180, picks(3, 'B')));
    useCubeStore.setState({ saved: [saved('a', generated(180, picks(3, 'A'))), b] });
    let settle!: () => void;
    generate.mockReturnValue(
      new Promise((resolve, reject) => {
        settle = () =>
          outcome === 'result'
            ? resolve(generated(180, picks(3, 'New')))
            : reject(new Error('boom'));
      })
    );
    renderAt('/decks/cube/a');
    fireEvent.click(screen.getByRole('button', { name: 'go to b' }));
    rebuild();
    await waitFor(() => expect(generate).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'browser back' }));
    await act(async () => settle());

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).toBeNull();
    expect(screen.getByRole('heading', { name: 'a' })).toBeTruthy();
    expect(row('a').cube.picks[0].card.name).toBe('A 0');
    expect(row('b')).toEqual(b);
  });

  it('asks for the pool as the cube being edited', () => {
    useCubeStore.setState({ saved: [saved('a', generated(180, picks(3, 'A')))] });
    renderAt('/decks/cube/a');
    expect(poolFor).toHaveBeenLastCalledWith('a');
  });
});

describe('the size a rebuild builds to', () => {
  it.each([
    ['a cube with cards removed', generated(180, picks(175, 'A')), 180],
    ['a cube with cards added', generated(180, picks(184, 'A')), 184],
    ['a 45-card paste stored as 180', generated(180, picks(45, 'A', 'From your pasted list')), 45],
    ['a big paste stored as 720', generated(720, picks(1080, 'A', 'From your pasted list')), 1080],
  ])('%s', async (_what, cube, size) => {
    useCubeStore.setState({ saved: [saved('a', cube)] });
    generate.mockResolvedValue(generated(size, picks(size, 'New')));
    renderAt('/decks/cube/a');
    rebuild();
    const dialog = await screen.findByRole('dialog');
    expect(generate.mock.calls[0][1]).toBe(size);
    expect(dialog.textContent).toContain(
      `goes from ${cube.picks.length.toLocaleString()} cards to ${size.toLocaleString()} cards.`
    );
  });

  it('never stores a size older builds have no legend target for', async () => {
    useCubeStore.setState({
      saved: [saved('a', generated(180, picks(184, 'A'), 'commander'))],
    });
    generate.mockResolvedValue(generated(184, picks(184, 'New'), 'commander'));
    renderAt('/decks/cube/a');
    rebuild();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    expect(row('a').size).toBe(180);
    expect(row('a').cube.picks).toHaveLength(184);
  });

  it('offers no rebuild to nothing, and keeps the card list', async () => {
    useCubeStore.setState({ saved: [saved('a', generated(180, picks(90, 'A')))] });
    generate.mockResolvedValue(generated(180, []));
    renderAt('/decks/cube/a');
    rebuild();
    expect(await screen.findByText(/No eligible cards to rebuild from/)).toBeTruthy();
    expect(screen.getByText('Color balance')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row('a').cube.picks).toHaveLength(90);
  });
});

describe('an emptied cube', () => {
  it('can be rebuilt back to its size', async () => {
    useCubeStore.setState({ saved: [saved('a', generated(180, []))] });
    generate.mockResolvedValue(generated(180, picks(180, 'New')));
    renderAt('/decks/cube/a');
    rebuild();
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('goes from 0 cards to 180 cards.');
  });
});

describe('offeredSizeFloor', () => {
  it('is the offered size a cube fills, or its own below them all', () => {
    expect([offeredSizeFloor(184), offeredSizeFloor(45)]).toEqual([180, 45]);
  });
});

describe('Undo after a rebuild', () => {
  it.each([
    ['lock', () => useCubeStore.getState().toggleLock('a', 'New-0')],
    ['ban', () => useCubeStore.getState().banCard('a', 'New-0')],
  ])('is withdrawn once a %s edits the cube', async (_what, edit) => {
    useCubeStore.setState({ saved: [saved('a', generated(180, picks(3, 'A')))] });
    generate.mockResolvedValue(generated(180, picks(3, 'New')));
    renderAt('/decks/cube/a');
    rebuild();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    const offered = undoToast()!;
    expect(offered).toBeTruthy();
    // A rename, or a synced row coming back with its keys reordered, is no edit.
    act(() => {
      useCubeStore.getState().renameSaved('a', 'Renamed');
      useCubeStore.setState((s) => ({
        saved: s.saved.map((c) => Object.fromEntries(Object.entries(c).reverse()) as SavedCube),
      }));
    });
    expect(undoToast()).toBeTruthy();

    act(edit);
    expect(undoToast()).toBeUndefined();
    const edited = row('a');
    act(() => offered.onAction!());
    expect(row('a')).toEqual(edited);
  });
});
