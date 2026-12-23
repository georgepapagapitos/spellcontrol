// @vitest-environment happy-dom
/**
 * E1204: after a rematch the board still offered "Resume game?" for the game
 * before it, and resuming put last game's board on the table as this one's.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameState, makePlayer } from '@spellcontrol/game-core';
import { createPlaytestState } from '@/lib/playtest';
import {
  fingerprintDeck,
  savePlaytestSnapshot,
  type PlaytestSnapshot,
} from '@/lib/playtest/session-snapshot';
import { useAuth } from '@/store/auth';
import { usePlayStore } from '@/store/play';
import type { Deck } from '@/store/decks';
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
  render(
    <MemoryRouter>
      <PlaytestSession deck={deck} external back={{ label: 'Game', to: '/' }} emptyHint="" />
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  usePlaytestStore.getState().teardown();
});

describe('PlaytestSession — a saved game at a table', () => {
  it('offers the save from the game still being played', async () => {
    seatedAt('game-1');
    saveFrom('game-1');
    open();
    expect(await screen.findByText('Resume game?')).toBeTruthy();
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
