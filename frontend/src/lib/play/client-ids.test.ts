import { describe, it, expect } from 'vitest';
import type { GameAction, GameState } from '@spellcontrol/game-core';
import { notLogged, stillSendable } from './client-ids';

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

describe('stillSendable', () => {
  const tap = act({ clientId: 'a' });
  const undo = act({ clientId: 'u:life:0', undoOf: 'evt' });
  const set = { type: 'set-life', seat: 0, value: 5, actorSeat: 0 } as GameAction;

  it('keeps taps, and an Undo only while nothing before it was lost', () => {
    expect(stillSendable([tap, undo], true)).toEqual([tap, undo]);
    expect(stillSendable([tap, undo], false)).toEqual([tap]);
    expect(stillSendable([set, tap, undo], true)).toEqual([tap]);
  });
});
