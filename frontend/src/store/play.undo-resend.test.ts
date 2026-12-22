/**
 * E1182: one Undo changes the server at most once, whatever is lost on the way
 * and however often it's pressed. A fake server runs the real reducer; the
 * helpers do what OnlineGameView does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameState,
} from '@spellcontrol/game-core';

vi.mock('@/lib/play/games-api', () => ({
  createGame: vi.fn(),
  getGame: vi.fn(),
  joinGame: vi.fn(),
  leaveGame: vi.fn(),
  patchGame: vi.fn(),
  raiseGameRequest: vi.fn(),
  respondGameRequest: vi.fn(),
  sendGameSignal: vi.fn(),
}));

import { createGame, getGame, patchGame } from '@/lib/play/games-api';
import { usePlayStore } from './play';
import { capture, popUndo, runSuppressed, canUndo } from '@/lib/play/undo-stack';

let server: GameState;
/** What the next PATCHes do: arrive and answer, arrive unanswered, or never arrive. */
let patch: 'ok' | 'reply-lost' | 'offline' = 'ok';
let getDown = false;
const offline = () => new TypeError('Failed to fetch');

function online(): GameState {
  const game = createGameState({
    id: `g${Math.random()}`,
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'u',
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: true,
    players: [0, 1].map((i) =>
      makePlayer({
        id: `p${i}`,
        userId: i ? 'v' : 'u',
        seat: i,
        name: `P${i}`,
        startingLife: 40,
      })
    ),
    ts: 1,
  });
  return applyAction(game, { type: 'start', ts: 2 });
}

const st = () => usePlayStore.getState();
const hit: GameAction = { type: 'life', seat: 0, delta: -5, actorSeat: 0 };
const life = () => [server.players[0].life, st().online!.players[0].life];

async function tap(action: GameAction) {
  const game = st().online!;
  const drop = capture(game.id, game, action);
  const ok = await st().dispatchOnline(action);
  if (!ok) drop();
  return ok;
}

async function undo() {
  const game = st().online!;
  const { actions, restore } = popUndo(game.id, game);
  if (!actions.length) return 'nothing';
  let sent!: Promise<boolean>;
  runSuppressed(() => {
    sent = st().dispatchOnline(actions);
  });
  if (await sent) return 'ok';
  restore();
  return 'failed';
}

beforeEach(async () => {
  server = online();
  patch = 'ok';
  getDown = false;
  vi.mocked(createGame).mockImplementation(async () => server);
  vi.mocked(getGame).mockImplementation(async (_code, version) => {
    if (getDown) throw offline();
    return version === server.version ? null : server;
  });
  vi.mocked(patchGame).mockImplementation(async (_code, version, actions) => {
    if (patch === 'offline') throw offline();
    if (version !== server.version) {
      throw Object.assign(new Error('Version conflict.'), { status: 409 });
    }
    server = actions.reduce(applyAction, server);
    if (patch === 'reply-lost') throw offline();
    return { game: server };
  });
  st().clearOnline();
  await st().hostOnline({} as Parameters<ReturnType<typeof st>['hostOnline']>[0]);
  st().stopPolling();
  await tap(hit);
});

const reconnect = () => {
  patch = 'ok';
  getDown = false;
};

describe('a lost Undo', () => {
  it('reply lost, refetch up: it counts as done', async () => {
    patch = 'reply-lost';
    expect(await undo()).toBe('ok');
    expect(life()).toEqual([40, 40]);
    expect(st().onlineError).toBeNull();
    expect(canUndo(server.id)).toBe(false);
  });

  it('reply and refetch lost, retried before any poll', async () => {
    patch = 'reply-lost';
    getDown = true;
    expect(await undo()).toBe('failed');
    expect(life()).toEqual([40, 35]);
    reconnect();
    expect(await undo()).toBe('ok');
    expect(await undo()).toBe('nothing');
    expect(life()).toEqual([40, 40]);
  });

  it('reply and refetch lost, retried after a poll', async () => {
    patch = 'reply-lost';
    getDown = true;
    await undo();
    reconnect();
    await st().refreshOnline();
    expect(await undo()).toBe('nothing');
    expect(life()).toEqual([40, 40]);
    expect(canUndo(server.id)).toBe(false);
  });

  it('pressed again and again while the replies keep getting lost', async () => {
    patch = 'reply-lost';
    getDown = true;
    await undo();
    await undo();
    await undo();
    expect(server.players[0].life).toBe(40);
  });

  it('offline: the board stays as the server has it, and one retry applies it', async () => {
    patch = 'offline';
    getDown = true;
    for (let i = 0; i < 3; i++) {
      expect(await undo()).toBe('failed');
      expect(life()).toEqual([35, 35]);
    }
    reconnect();
    expect(await undo()).toBe('ok');
    expect(life()).toEqual([40, 40]);
  });

  it('409: refused, offered again, applied once', async () => {
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    expect(await undo()).toBe('failed');
    expect(life()).toEqual([35, 35]);
    expect(await undo()).toBe('ok');
    expect(life()).toEqual([40, 40]);
  });
});

describe('an ordinary tap', () => {
  it('reads as taken when the reply was lost but the log holds it', async () => {
    patch = 'reply-lost';
    expect(await tap(hit)).toBe(true);
    expect(st().onlineError).toBeNull();
    expect(life()).toEqual([30, 30]);
  });

  it('leaves the board as the server last had it when nothing answers', async () => {
    patch = 'offline';
    getDown = true;
    expect(await tap(hit)).toBe(false);
    expect(life()).toEqual([35, 35]);
  });

  it('counts a tap queued behind a failed one as not sent', async () => {
    patch = 'offline';
    const first = tap(hit);
    const second = tap(hit);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(life()).toEqual([35, 35]);
  });
});

describe('taps queued behind a failed request (E1182)', () => {
  const poison: GameAction = { type: 'poison', seat: 0, delta: 2, actorSeat: 0 };
  const seat = () => {
    const p = server.players[0];
    return [p.life, p.poison];
  };
  /** The next PATCH never answers; `commits` says whether the server got it. */
  const failNext = (commits: boolean) =>
    vi.mocked(patchGame).mockImplementationOnce(async (_code, _version, actions) => {
      if (commits) server = actions.reduce(applyAction, server);
      throw offline();
    });

  it('sends the queued tap after a lost reply, and reports both as taken', async () => {
    failNext(true);
    const first = tap(hit);
    const second = tap(poison);
    expect([await first, await second]).toEqual([true, true]);
    expect(seat()).toEqual([30, 2]);
    expect(st().online!.players[0].poison).toBe(2);
    expect(st().onlineError).toBeNull();
  });

  it('sends the queued tap when the first never arrived, and keeps the message up', async () => {
    failNext(false);
    const first = tap(hit);
    const second = tap(poison);
    expect([await first, await second]).toEqual([false, true]);
    expect(seat()).toEqual([35, 2]);
    expect(st().online!.players[0].life).toBe(35);
    expect(st().onlineError).not.toBeNull();
  });

  it('keeps the message up when a 409 drops the tap and the queued one goes out', async () => {
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    const first = tap(hit);
    const second = tap(poison);
    expect([await first, await second]).toEqual([false, true]);
    expect(seat()).toEqual([35, 2]);
    expect(st().onlineError).toBe('Someone else moved first. Refreshed.');
  });

  it('says so when a 409 cannot refetch', async () => {
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    getDown = true;
    expect(await tap(hit)).toBe(false);
    expect(st().onlineError).toBe("That didn't go through. Try again.");
    expect(life()).toEqual([35, 35]);
  });

  it('drops an Undo queued behind a tap that never arrived', async () => {
    failNext(false);
    const first = tap(hit);
    const second = undo();
    expect([await first, await second]).toEqual([false, 'failed']);
    expect(seat()).toEqual([35, 0]);
  });

  it('sends an Undo queued behind a tap that did land', async () => {
    failNext(true);
    const first = tap(hit);
    const second = undo();
    expect([await first, await second]).toEqual([true, 'ok']);
    expect(seat()).toEqual([40, 0]);
  });

  it('drops a queued value change, and says so', async () => {
    failNext(true);
    const first = tap(hit);
    const second = tap({ type: 'set-life', seat: 0, value: 10, actorSeat: 0 });
    expect([await first, await second]).toEqual([true, false]);
    expect(seat()).toEqual([30, 0]);
    expect(st().onlineError).not.toBeNull();
  });
});
