// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { applyAction, createGameState, makePlayer } from '@spellcontrol/game-core';
import { loadHordeDeck, resolveHordeSettings, tableDeckRev } from '@/lib/horde';
import { useHordeReplay } from '@/playtest/hooks/use-horde-replay';

/** The table's replay hook against each kind of stored `deckRev`. */
describe('useHordeReplay and the table deckRev', () => {
  async function replayOf(deckRev: (deckDataRev: string) => string) {
    const def = await loadHordeDeck('battle-the-horde');
    let game = createGameState({
      id: 'g1',
      code: 'ABCD',
      mode: 'online',
      hostUserId: 'u1',
      format: 'horde',
      startingLife: 100,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        makePlayer({
          id: 'p0',
          userId: 'u1',
          seat: 0,
          name: 'Me',
          startingLife: 100,
          isHost: true,
        }),
      ],
    });
    game = applyAction(game, {
      type: 'horde-setup',
      hordeId: def.id,
      level: 'standard',
      settings: resolveHordeSettings('standard', 4),
      seed: 12345,
      deckRev: deckRev(def.rev),
    });
    game = applyAction(game, { type: 'start' });
    const hook = renderHook(() => useHordeReplay(game, null));
    await waitFor(() => expect(hook.result.current.status).not.toBe('loading'));
    return hook.result.current;
  }

  it('replays a table stamped by this version at the chosen size', async () => {
    const { status, replay } = await replayOf(tableDeckRev);
    expect(status).toBe('ready');
    expect(replay?.view.librarySizeAtStart).toBe(100);
  });

  it('replays a table stored before the .2 deal with the library it started with', async () => {
    const { status, replay } = await replayOf((rev) => rev);
    expect(status).toBe('ready');
    expect(replay?.view.librarySizeAtStart).toBe(89);
  });

  it('reads skew, with no board, for a deal this version does not know', async () => {
    const { status, replay } = await replayOf((rev) => `${rev}.3`);
    expect(status).toBe('skew');
    expect(replay).toBeNull();
  });
});
