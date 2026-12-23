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

  it('409 from another seat: sent again, applied once', async () => {
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    expect(await undo()).toBe('ok');
    expect(life()).toEqual([40, 40]);
    expect(await undo()).toBe('nothing');
  });

  it('409 from my own seat: refused, offered again, applied once', async () => {
    server = applyAction(server, { type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(await undo()).toBe('failed');
    expect(life()).toEqual([34, 34]);
    expect(await undo()).toBe('ok');
    expect(life()).toEqual([39, 39]);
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
