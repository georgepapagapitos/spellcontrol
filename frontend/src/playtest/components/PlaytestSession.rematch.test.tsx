// @vitest-environment happy-dom
/**
 * E1204: after a rematch the board still offered "Resume game?" for the game
 * before it, and resuming put last game's board on the table as this one's.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameState, makePlayer } from '@spellcontrol/game-core';
import { createPlaytestState } from '@/lib/playtest';
import {
  fingerprintDeck,
  loadPlaytestSnapshot,
  savePlaytestSnapshot,
  type PlaytestSnapshot,
} from '@/lib/playtest/session-snapshot';
import { useAuth } from '@/store/auth';
import { usePlayStore } from '@/store/play';
import { useDecksStore, type Deck } from '@/store/decks';
import { usePlaytestStore } from '../store';
import { PlaytestSession } from './PlaytestSession';

vi.mock('./PlaytestBoard', () => ({ PlaytestBoard: () => <div data-testid="board" /> }));

const deck = {
  id: 'deck-1',
  name: 'Krenko',
  format: 'commander',
  updatedAt: 1,
  cards: [{ slotId: 's', card: { id: 'm', name: 'Mountain' }, allocatedCopyId: null }],
} as unknown as Deck;

function seatedAt(gameId: string) {
  useAuth.setState({ user: { id: 'me', username: 'me', role: 'user' }, status: 'authed' });
  usePlayStore.setState({
    online: createGameState({
      id: gameId,
      code: 'ABCD',
      mode: 'online',
      hostUserId: 'me',
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      players: [
        makePlayer({
          id: 'me',
          userId: 'me',
          seat: 0,
          name: 'Me',
          startingLife: 40,
          deckId: deck.id,
        }),
      ],
    }),
  });
}

function saveFrom(tableGameId: string) {
  const { past: _past, ...state } = createPlaytestState({ library: [], seed: 1 });
  savePlaytestSnapshot(deck.id, {
    fingerprint: fingerprintDeck(deck),
    savedAt: 1,
    phase: 'playing',
    mulliganCount: 0,
    resistanceLevel: 'off',
    resistanceState: null,
    gameLog: [],
    state,
    tableGameId,
  } as PlaytestSnapshot);
}

function open() {
  return render(
    <MemoryRouter>
      <PlaytestSession deck={deck} external back={{ label: 'Game', to: '/' }} emptyHint="" />
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  // The board saves only a deck it can find.
  useDecksStore.setState({ decks: [deck], hydrated: true });
  usePlaytestStore.getState().teardown();
});

describe('PlaytestSession — a saved game at a table', () => {
  it('offers the save from the game still being played', async () => {
    seatedAt('game-1');
    saveFrom('game-1');
    open();
    expect(await screen.findByText('Resume game?')).toBeTruthy();
  });

  // The host presses Rematch on the end sheet with both boards still up: the
  // table's id changes under a board that still holds the finished game.
  it('keeps a board’s own game id when the table starts another under it, twice', async () => {
    for (const [dealt, next] of [
      ['game-1', 'game-2'],
      ['game-2', 'game-3'],
    ]) {
      seatedAt(dealt);
      const view = open();
      await waitFor(() => expect(screen.getByTestId('board')).toBeTruthy());
      act(() => usePlaytestStore.getState().keepOpeningHand());
      act(() => seatedAt(next));
      expect(usePlaytestStore.getState().tableGameId).toBe(dealt);
      view.unmount();
      expect(loadPlaytestSnapshot(deck.id, fingerprintDeck(deck))?.tableGameId).toBe(dealt);

      const again = open();
      await waitFor(() => expect(usePlaytestStore.getState().tableGameId).toBe(next));
      expect(screen.queryByText('Resume game?')).toBeNull();
      expect(usePlaytestStore.getState().phase).toBe('opening');
      again.unmount();
      localStorage.clear();
    }
  });

  it('restamps a board reset from the game menu', async () => {
    seatedAt('game-1');
    open();
    await waitFor(() => expect(screen.getByTestId('board')).toBeTruthy());
    act(() => usePlaytestStore.getState().keepOpeningHand());
    act(() => seatedAt('game-2'));
    act(() => usePlaytestStore.getState().dispatch({ type: 'RESET' }));
    expect(usePlaytestStore.getState().tableGameId).toBe('game-2');
  });

  it('asks the server first: a rematch made while the tab was closed deals fresh (E1204)', async () => {
    // The table kept from last time still says game-1; the server has moved on.
    seatedAt('game-1');
    const before = usePlayStore.getState().refreshOnline;
    usePlayStore.setState({ refreshOnline: async () => seatedAt('game-2') });
    saveFrom('game-1');
    open();
    await waitFor(() => expect(screen.getByTestId('board')).toBeTruthy());
    expect(screen.queryByText('Resume game?')).toBeNull();
    expect(usePlaytestStore.getState().tableGameId).toBe('game-2');
    usePlayStore.setState({ refreshOnline: before });
  });

  it('deals fresh, without asking, after a rematch', async () => {
    seatedAt('game-2');
    saveFrom('game-1');
    open();
    await waitFor(() => expect(screen.getByTestId('board')).toBeTruthy());
    expect(screen.queryByText('Resume game?')).toBeNull();
    expect(usePlaytestStore.getState().phase).toBe('opening');
  });
});
