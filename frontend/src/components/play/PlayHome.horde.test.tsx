// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { GameRecord } from '@spellcontrol/game-core';
import { PlayHome } from './PlayHome';

const seat = (n: number, userId: string | null, name: string) => ({
  seat: n,
  userId,
  name,
  deckId: null,
  deckName: null,
  commander: null,
  finalLife: 10,
  eliminated: false,
});

const game = (id: string, over: Partial<GameRecord>): GameRecord => ({
  id,
  code: '',
  format: 'horde',
  startingLife: 40,
  players: [seat(0, 'me', 'Ana'), seat(1, null, 'Ben')],
  winnerSeat: null,
  startedAt: null,
  endedAt: 1_000,
  durationMs: 0,
  mode: 'online',
  ...over,
});

describe('PlayHome with co-op horde games (E1204)', () => {
  it('names the winning side and keeps horde out of the win rate', () => {
    render(
      <MemoryRouter>
        <PlayHome
          local={null}
          online={null}
          userId="me"
          isGuest={false}
          history={[
            game('h1', { coopOutcome: 'won' }),
            // Saved with one survivor as "winner" before the fix.
            game('h2', { winnerSeat: 1 }),
            game('c1', { format: 'commander', winnerSeat: 0 }),
          ]}
          nights={[]}
          nightsLoading={false}
          go={() => {}}
          resumeLocal={() => {}}
        />
      </MemoryRouter>
    );
    expect(screen.getByText(/Survivors won/)).toBeTruthy();
    expect(screen.getByText(/No result/)).toBeTruthy();
    expect(screen.queryByText(/Ben won/)).toBeNull();
    // One decided game of the three, and it was won.
    expect(screen.getByText('100%')).toBeTruthy();
  });
});
