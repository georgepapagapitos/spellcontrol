import { describe, it, expect } from 'vitest';
import type { GameAction, GameState } from '@spellcontrol/game-core';
import { notLogged } from './client-ids';

const logged = (...ids: string[]) =>
  ({ events: ids.map((clientId) => ({ clientId })) }) as unknown as GameState;
const act = (more: Partial<GameAction> & { clientId?: string; undoOf?: string }) =>
  ({ type: 'life', seat: 0, delta: 1, actorSeat: 0, ...more }) as GameAction;

describe('notLogged', () => {
  it('counts an Undo as landed when any of its actions is in the log', () => {
    // A clamped or deduped action leaves no event of its own.
    const batch = [act({ clientId: 'u1:poison:0' }), act({ clientId: 'u1:eliminate:0' })];
    expect(notLogged(batch, logged('u1:poison:0'))).toEqual([]);
  });

  it('matches a tap by its whole id, and never an action without one', () => {
    const batch = [act({ clientId: 'act_1' }), act({ clientId: 'act_2' }), act({})];
    expect(notLogged(batch, logged('act_1'))).toEqual(batch.slice(1));
    expect(notLogged(batch, null)).toEqual(batch);
  });
});
