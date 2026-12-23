// @vitest-environment happy-dom
/**
 * The playtest page's init effect must be idempotent under React StrictMode:
 * the dev-mode mount → cleanup → mount cycle tears the session store down in
 * between, and an earlier "already handled this deck" ref latch then skipped
 * the second init — leaving "Shuffling…" on screen forever with no board.
 */
import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

// The page has no header row (E450): its way back is the board's own, the
// game menu's "Back to …" row (covered by PlaytestBoard.test.tsx). The mock
// renders that one control so these tests can follow where it leads.
vi.mock('@/playtest/components/PlaytestBoard', () => ({
  PlaytestBoard: ({ backLabel, onBack }: { backLabel?: string; onBack?: () => void }) => (
    <div data-testid="board">
      <button type="button" onClick={onBack}>
        Back to {backLabel}
      </button>
    </div>
  ),
}));
vi.mock('@/playtest/lib/deck-to-playtest', () => ({
  deckToPlaytestInit: () => ({ library: [] }),
}));
vi.mock('@/lib/playtest/session-snapshot', () => ({
  clearPlaytestSnapshot: () => {},
  fingerprintDeck: () => 'fp',
  isResumeWorthy: () => false,
  loadPlaytestSnapshot: () => null,
}));
vi.mock('@/styles/playtest.css', () => ({}));

interface FakePlaytestStore {
  state: { turn: number } | null;
  deckId: string | null;
  init: (deckId: string) => void;
  hydrate: (deckId: string) => void;
  teardown: () => void;
  setTableGameId: () => void;
}
const fakePlaytestStore = create<FakePlaytestStore>((set) => ({
  state: null,
  deckId: null,
  init: (deckId) => set({ state: { turn: 1 }, deckId }),
  hydrate: (deckId) => set({ state: { turn: 3 }, deckId }),
  teardown: () => set({ state: null, deckId: null }),
  setTableGameId: () => {},
}));
vi.mock('@/playtest/store', () => ({
  usePlaytestStore: (selector: (s: FakePlaytestStore) => unknown) => fakePlaytestStore(selector),
  flushPendingPlaytestSnapshot: () => {},
  tryRecordSession: () => null,
}));

const deck = {
  id: 'deck-1',
  name: 'Krenko',
  cards: [{ name: 'Mountain', quantity: 1 }],
};
vi.mock('@/store/decks', () => ({
  useDecksStore: (selector: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
    selector({ decks: [deck], hydrated: true }),
}));

// Online seat: `online` is null for a solo playtest; a seated game turns
// the page's back target into the table.
const fakePlay = create<{
  online: { code: string; players: { userId: string; deckId?: string | null }[] } | null;
}>(() => ({
  online: null,
}));
vi.mock('@/store/play', () => ({
  usePlayStore: Object.assign(
    (selector: (s: ReturnType<typeof fakePlay.getState>) => unknown) => fakePlay(selector),
    { getState: () => fakePlay.getState() }
  ),
}));
vi.mock('@/store/auth', () => ({
  useAuth: Object.assign(
    (selector: (s: { user: { id: string } }) => unknown) => selector({ user: { id: 'me' } }),
    { getState: () => ({ user: { id: 'me' } }) }
  ),
}));
// The first-pull window: a cold device's store is empty while the account's
// rows are still on their way. Flipped per test.
const firstPull = { awaiting: false };
vi.mock('@/lib/sync/use-awaiting-first-pull', () => ({
  useAwaitingFirstPull: () => firstPull.awaiting,
}));

// The session waits for the collection so it can deal the printings you own
// (deck-to-playtest). `undefined` = still loading. Flipped per test.
const collection: { byId: Map<string, unknown> | undefined } = { byId: new Map() };
vi.mock('@/lib/collection/allocations', async (orig) => ({
  ...(await orig<typeof import('@/lib/collection/allocations')>()),
  useCollectionByCopyId: () => collection.byId,
}));

import { PlaytestPage } from './PlaytestPage';

function renderAt(path: string) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/decks/:id/playtest" element={<PlaytestPage />} />
          <Route path="/decks/:id" element={<div>deck page</div>} />
          <Route path="/play" element={<div>play page</div>} />
          <Route path="/play/:section" element={<div>play page</div>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>
  );
}

describe('PlaytestPage', () => {
  it('deals the board under StrictMode instead of sticking on "Shuffling…"', async () => {
    renderAt('/decks/deck-1/playtest');
    expect(await screen.findByTestId('board')).toBeTruthy();
    expect(screen.queryByText('Shuffling…')).toBeNull();
    expect(fakePlaytestStore.getState().deckId).toBe('deck-1');
  });

  it('backs out to the deck when playtesting solo', async () => {
    fakePlay.setState({ online: null });
    renderAt('/decks/deck-1/playtest');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Krenko' }));
    expect(await screen.findByText('deck page')).toBeTruthy();
  });

  it('backs out to the table when this deck IS the seat deck', async () => {
    fakePlay.setState({
      online: { code: 'JRA4', players: [{ userId: 'me', deckId: 'deck-1' }] },
    });
    renderAt('/decks/deck-1/playtest');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Game JRA4' }));
    expect(await screen.findByText('play page')).toBeTruthy();
  });

  it('ignores an online game this device is not seated in', async () => {
    fakePlay.setState({ online: { code: 'JRA4', players: [{ userId: 'someone-else' }] } });
    renderAt('/decks/deck-1/playtest');
    expect(await screen.findByRole('button', { name: 'Back to Krenko' })).toBeTruthy();
  });

  // Seating alone used to relabel every deck's goldfish as the table's board,
  // so a solo session offered to walk you back to a game it had nothing to do
  // with — which is how the coupling was spotted.
  it('stays a plain playtest when seated with a DIFFERENT deck', async () => {
    fakePlay.setState({
      online: { code: 'JRA4', players: [{ userId: 'me', deckId: 'deck-other' }] },
    });
    renderAt('/decks/deck-1/playtest');
    expect(await screen.findByRole('button', { name: 'Back to Krenko' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to Game JRA4' })).toBeNull();
  });

  it('stays a plain playtest when the seat has no deck yet', async () => {
    fakePlay.setState({ online: { code: 'JRA4', players: [{ userId: 'me', deckId: null }] } });
    renderAt('/decks/deck-1/playtest');
    expect(await screen.findByRole('button', { name: 'Back to Krenko' })).toBeTruthy();
  });

  it('keeps loading, not "Deck not found", while the first pull is in flight (same class as #1937)', async () => {
    // Measured in playtest batch 7: ~1s of "It may have been deleted" with a
    // live "Go to Decks" door on every cold deep link.
    firstPull.awaiting = true;
    try {
      renderAt('/decks/not-here-yet/playtest');
      expect(screen.getByRole('status')).toBeTruthy();
      expect(screen.queryByText('Deck not found')).toBeNull();
    } finally {
      firstPull.awaiting = false;
    }
  });

  it('still reaches "Deck not found" once sync has settled', () => {
    renderAt('/decks/not-here-at-all/playtest');
    expect(screen.getByText('Deck not found')).toBeTruthy();
  });

  it('names the deck in the tab title', async () => {
    renderAt('/decks/deck-1/playtest');
    await screen.findByTestId('board');
    // The title is set by an effect, which can still be pending when findBy
    // sees the board (E500), so the title gets waited for too.
    await waitFor(() => expect(document.title).toBe('Playtest · Krenko · SpellControl'));
  });

  // Dealing before the collection loads would put one printing on the table
  // and your own a moment later (or never). It waits, then deals.
  it('waits for your collection before dealing, then deals', async () => {
    fakePlaytestStore.getState().teardown();
    collection.byId = undefined;
    const { rerender } = renderAt('/decks/deck-1/playtest');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('board')).toBeNull();
    collection.byId = new Map();
    rerender(
      <MemoryRouter initialEntries={['/decks/deck-1/playtest']}>
        <Routes>
          <Route path="/decks/:id/playtest" element={<PlaytestPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByTestId('board')).toBeTruthy();
  });
});
