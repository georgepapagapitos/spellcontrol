/**
 * A fake server running the real reducer, and taps and Undo as the view makes
 * them, for the online store's tests. Each test file mocks `games-api` itself.
 */
import { expect, vi } from 'vitest';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameState,
} from '@spellcontrol/game-core';
import { createGame, getGame, patchGame } from '@/lib/play/games-api';
import { capture, popUndo, runSuppressed } from '@/lib/play/undo-stack';
import { usePlayStore } from './play';

export const FAILED = 'That may not have gone through. Check your totals.';
export let server: GameState;
let games = 0;
export const st = () => usePlayStore.getState();
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const offline = () => new TypeError('NetworkError when attempting to fetch resource.');
export const conflict = () => Object.assign(new Error('Version conflict.'), { status: 409 });

/** The server: a stale version is refused, anything else applies. */
export function commit(version: number, actions: GameAction[]) {
  if (version !== server.version) throw conflict();
  server = actions.reduce(applyAction, server);
  return { game: server };
}

export async function setup(seats = 2, life = 40) {
  server = applyAction(
    createGameState({
      id: `q${games++}`,
      code: 'ABCD',
      mode: 'online',
      hostUserId: 'h',
      format: 'commander',
      startingLife: life,
      commanderDamageEnabled: true,
      poisonEnabled: true,
      players: Array.from({ length: seats }, (_, seat) =>
        makePlayer({
          id: `p${seat}`,
          userId: `u${seat}`,
          seat,
          name: `P${seat}`,
          startingLife: life,
        })
      ),
      ts: 1,
    }),
    { type: 'start', ts: 2 }
  );
  vi.mocked(createGame).mockImplementation(async () => server);
  vi.mocked(getGame).mockImplementation(async (_code, known) =>
    known === server.version ? null : server
  );
  vi.mocked(patchGame).mockReset();
  vi.mocked(patchGame).mockImplementation(async (_code, v, actions) => commit(v, actions));
  st().clearOnline();
  await st().hostOnline({} as never);
  st().stopPolling();
}

/** Hold the next PATCH until released, then lose the request, the reply or neither. */
export function hold(outcome: 'lost-request' | 'lost-reply' | 'answered') {
  let release!: () => void;
  vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
    await new Promise<void>((r) => (release = r));
    if (outcome === 'lost-request') throw offline();
    const result = commit(version, actions);
    if (outcome === 'lost-reply') throw offline();
    return result;
  });
  return async () => {
    await tick();
    release();
  };
}

export function tap(action: GameAction) {
  const game = st().online!;
  const drop = capture(game.id, game, action);
  return st()
    .dispatchOnline(action)
    .then((ok) => {
      if (!ok) drop();
      return ok;
    });
}

export function undo() {
  const game = st().online!;
  const { actions, restore } = popUndo(game.id, game);
  if (!actions.length) return Promise.resolve('nothing' as const);
  let sent!: Promise<boolean>;
  runSuppressed(() => {
    sent = st().dispatchOnline(actions);
  });
  return sent.then((ok) => {
    if (!ok) restore();
    return ok;
  });
}

export const life = (delta: number): GameAction => ({ type: 'life', seat: 0, delta, actorSeat: 0 });
export const poison = (delta: number): GameAction => ({
  type: 'poison',
  seat: 0,
  delta,
  actorSeat: 0,
});
export const me = (game: GameState = server) => {
  const p = game.players[0];
  return [p.life, p.poison];
};
export const bothDropped = async (a: Promise<boolean>, b: Promise<boolean>) =>
  expect([await a, await b]).toEqual([false, false]);

/** Another player changes the server, as a test's "meanwhile". */
export function meanwhile(next: (now: GameState) => GameState) {
  server = next(server);
}
