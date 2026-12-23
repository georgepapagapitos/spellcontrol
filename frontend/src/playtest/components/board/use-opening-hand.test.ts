// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { applyAction, createGameState, makePlayer, type GameState } from '@spellcontrol/game-core';
import { usePlayStore } from '@/store/play';
import type { OnlineTable } from '../../hooks/use-online-table';
import { useOpeningHand } from './use-opening-hand';

function game(): GameState {
  const g = createGameState({
    id: 'game-2',
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'a',
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: false,
    players: [0, 1].map((seat) =>
      makePlayer({ id: `p${seat}`, userId: null, seat, name: `P${seat}`, startingLife: 40 })
    ),
  });
  return applyAction(g, { type: 'start' });
}

/** The opening-hand state with one opponent whose board reads `board`. */
function opening(board: { keptHand?: boolean; gameId?: string }, pending = false) {
  const table = {
    mulliganType: 'commander',
    opponents: [{ name: 'Bo', board, pending }],
  } as unknown as OnlineTable;
  return renderHook(() => useOpeningHand(table)).result.current.openingOnline!;
}

afterEach(() => usePlayStore.setState({ online: null }));

describe('useOpeningHand at a table', () => {
  it('does not count a hand kept in the game before a rematch', () => {
    usePlayStore.setState({ online: game() });
    expect(opening({ keptHand: true, gameId: 'game-2' }).allKept).toBe(true);
    expect(opening({ keptHand: true, gameId: 'game-1' }).allKept).toBe(false);
    // A client that predates the field still counts.
    expect(opening({ keptHand: true }).allKept).toBe(true);
  });

  it('calls a seat still choosing only on its own word', () => {
    usePlayStore.setState({ online: game() });
    expect(opening({ keptHand: false }).someoneChoosing).toBe(true);
    expect(opening({}, true).someoneChoosing).toBe(false);
    expect(opening({ keptHand: false, gameId: 'game-1' }).someoneChoosing).toBe(false);
  });

  it('reads the game as under way from its first real action', () => {
    const g = game();
    usePlayStore.setState({ online: g });
    expect(opening({}).started).toBe(false);
    usePlayStore.setState({ online: applyAction(g, { type: 'pass-turn', actorSeat: 0 }) });
    expect(opening({}).started).toBe(true);
  });
});
