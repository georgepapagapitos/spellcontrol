import { describe, it, expect } from 'vitest';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameState,
} from '@spellcontrol/game-core';
import { afterFailure, createRefusals } from './flush-queue';

const tap = (): GameAction => ({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });

describe('createRefusals', () => {
  it('answers a dropped action before the flush ends, and the rest after it', async () => {
    const refusals = createRefusals();
    const [first, second] = [tap(), tap()];
    let end!: () => void;
    const flush = new Promise<void>((r) => (end = r));
    const answers: string[] = [];
    const a = refusals.answer([first], flush).then((ok) => answers.push(`first ${ok}`));
    const b = refusals.answer([second], flush).then((ok) => answers.push(`second ${ok}`));
    refusals.add([first]);
    await a;
    expect(answers).toEqual(['first false']);
    end();
    await b;
    expect(answers).toEqual(['first false', 'second true']);
  });
});

describe('afterFailure', () => {
  const base = applyAction(
    createGameState({
      id: 'g',
      code: 'ABCD',
      mode: 'online',
      hostUserId: 'u0',
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: true,
      players: [0, 1].map((seat) =>
        makePlayer({ id: `p${seat}`, userId: `u${seat}`, seat, name: `P${seat}`, startingLife: 40 })
      ),
      ts: 1,
    }),
    { type: 'start', ts: 2 }
  );
  const sent: GameAction = { ...tap(), clientId: 'a' } as GameAction;
  const landed = applyAction(base, sent);
  const behind = tap();

  it('sends the queue when the table is exactly as it was tapped on', () => {
    expect(afterFailure([sent], [behind], base, landed).keep).toEqual([behind]);
  });

  // Each on its own, with the version held equal so no other check can cover for it.
  it.each<[string, GameState]>([
    ['the game is over', { ...landed, status: 'finished' }],
    ['the game was restarted', { ...landed, startedAt: 999 }],
    ['the seat is gone', { ...landed, players: landed.players.slice(1) }],
    ['the version moved', { ...landed, version: landed.version + 1 }],
  ])('drops it when %s', (_why, fresh) => {
    expect(afterFailure([sent], [behind], base, fresh)).toEqual({ keep: [], lost: [behind] });
  });
});
