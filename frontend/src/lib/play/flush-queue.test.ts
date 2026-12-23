import { describe, it, expect } from 'vitest';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameState,
} from '@spellcontrol/game-core';
import {
  afterFailure,
  createNotice,
  createRefusals,
  GAME_MOVED,
  MAYBE_LOST,
  PART_LOST,
} from './flush-queue';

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

describe('the lost-tap messages', () => {
  it("don't claim a guest's total is yours", () => {
    for (const said of [PART_LOST, MAYBE_LOST, GAME_MOVED]) {
      expect(said).toContain('the totals');
      expect(said).not.toContain('your');
    }
  });
});

describe('createNotice', () => {
  const sent = (clientId: string) => ({ ...tap(), clientId }) as GameAction;
  const logging = (...ids: string[]) =>
    ({ events: ids.map((clientId) => ({ clientId })) }) as unknown as GameState;

  it('keeps the message until every action of the batch is logged', () => {
    const notice = createNotice();
    notice.lose('Lost.', { batch: [sent('a'), sent('b')], alsoLost: false });
    expect(notice.seen(logging('a'))).toBe('Lost.');
    expect(notice.seen(logging('a', 'b'))).toBeNull();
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

  const run = (fresh: GameState | null, conflict = false, batch = [sent]) =>
    afterFailure({ batch, queued: [behind], base, fresh, conflict, me: 'u0' });
  const moved = (game: GameState, seat: number) =>
    applyAction(game, { type: 'life', seat, delta: -3, actorSeat: seat });

  it('sends the queue when the batch landed, whatever other seats did since', () => {
    expect(run(landed).keep).toEqual([behind]);
    expect(run(moved(landed, 1)).keep).toEqual([behind]);
  });

  it('sends a refused batch and the queue again once, then gives up', () => {
    const batch = [{ ...tap(), clientId: 'once' } as GameAction];
    const fresh = moved(base, 1);
    const first = run(fresh, true, batch);
    expect(first).toEqual({ keep: [...batch, behind], lost: [] });
    expect(run(moved(fresh, 1), true, first.keep).keep).toEqual([]);
  });

  it('counts my own seat even when the tap was on another', () => {
    const guest = [{ type: 'life', seat: 1, delta: -1, actorSeat: 1, clientId: 'g' } as GameAction];
    const failed = { batch: guest, queued: [], base, conflict: true, me: 'u0' };
    expect(afterFailure({ ...failed, fresh: moved(base, 0) }).keep).toEqual([]);
  });

  it('does not resend a batch that may still be on its way', () => {
    expect(run(moved(base, 1))).toEqual({ keep: [], lost: [sent, behind] });
  });

  it('drops it when the log no longer reaches back to the tap', () => {
    const trimmed = { ...landed, events: landed.events.slice(base.events.length) };
    expect(run(trimmed).keep).toEqual([]);
  });

  // Each on its own, so no other check can cover for it.
  it.each<[string, GameState]>([
    ['the game is over', { ...landed, status: 'finished' }],
    ['the game was restarted', { ...landed, startedAt: 999 }],
    ['my seat is gone', { ...landed, players: landed.players.slice(1) }],
    ['my life moved', moved(landed, 0)],
    ['my poison moved', applyAction(landed, { type: 'poison', seat: 0, delta: 1, actorSeat: 0 })],
    [
      'I took commander damage',
      applyAction(landed, { type: 'cmd-dmg', seat: 0, fromSeat: 1, delta: 1, actorSeat: 0 }),
    ],
    ['I was called out', applyAction(landed, { type: 'eliminate', seat: 0, eliminated: true })],
  ])('drops it when %s', (_why, fresh) => {
    expect(run(fresh)).toEqual({ keep: [], lost: [behind] });
  });
});
