/**
 * Taps made while an online request is in flight, when that request fails
 * (E1183). The client store runs against a fake server that runs the real
 * reducer, and taps and Undo go through the undo stack as the view does.
 */
import { describe, it, expect, vi } from 'vitest';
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
vi.mock('@/lib/logger', () => ({ logger: { debug() {}, info() {}, warn() {}, error() {} } }));

import { createGame, getGame, patchGame } from '@/lib/play/games-api';
import { capture, popUndo, runSuppressed } from '@/lib/play/undo-stack';
import { usePlayStore } from './play';

const FAILED = "That didn't go through. Try again.";
let server: GameState;
let games = 0;
const st = () => usePlayStore.getState();
const tick = () => new Promise((r) => setTimeout(r, 0));
const offline = () => new TypeError('Failed to fetch');
const conflict = () => Object.assign(new Error('Version conflict.'), { status: 409 });

/** The server: a stale version is refused, anything else applies. */
function commit(version: number, actions: GameAction[]) {
  if (version !== server.version) throw conflict();
  server = actions.reduce(applyAction, server);
  return { game: server };
}

async function setup(seats = 2, life = 40) {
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
function hold(outcome: 'lost-request' | 'lost-reply' | 'answered') {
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

function tap(action: GameAction) {
  const game = st().online!;
  const drop = capture(game.id, game, action);
  return st()
    .dispatchOnline(action)
    .then((ok) => {
      if (!ok) drop();
      return ok;
    });
}

function undo() {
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

const life = (delta: number): GameAction => ({ type: 'life', seat: 0, delta, actorSeat: 0 });
const poison = (delta: number): GameAction => ({ type: 'poison', seat: 0, delta, actorSeat: 0 });
const me = (game: GameState = server) => {
  const p = game.players[0];
  return [p.life, p.poison];
};
const bothDropped = async (a: Promise<boolean>, b: Promise<boolean>) =>
  expect([await a, await b]).toEqual([false, false]);

describe('taps queued behind a request whose reply was lost', () => {
  it('go out when the table is as they left it, and nothing is reported lost', async () => {
    await setup();
    const go = hold('lost-reply');
    const a = tap(life(-1));
    const b = tap(life(-7));
    await go();
    expect([await a, await b]).toEqual([true, true]);
    expect(me()).toEqual([32, 0]);
    expect(st().onlineError).toBeNull();
  });

  it('take an Undo with them', async () => {
    await setup();
    const go = hold('lost-reply');
    const a = tap(life(-5));
    const u = undo();
    await go();
    expect([await a, await u]).toEqual([true, true]);
    expect(me()).toEqual([40, 0]);
  });

  it.each<[string, GameAction[]]>([
    ['another seat ended the game', [{ type: 'end', winnerSeat: 1 }]],
    ['the table started a rematch', [{ type: 'reset' }, { type: 'start' }]],
    ['the table went back to the lobby', [{ type: 'reset' }]],
    ['my seat was removed', [{ type: 'remove-player', seat: 0 }]],
    ['someone else changed anything', [{ type: 'life', seat: 1, delta: -1, actorSeat: 1 }]],
  ])('are dropped when %s', async (_why, others) => {
    await setup(3);
    vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
      await tick();
      commit(version, actions);
      server = others.reduce(applyAction, server);
      throw offline();
    });
    const a = tap(life(-1));
    const b = tap(life(-7));
    expect([await a, await b]).toEqual([true, false]);
    expect(patchGame).toHaveBeenCalledTimes(1);
    expect(st().onlineError).toBe(FAILED);
  });

  it('are all dropped when one of them sets a total', async () => {
    await setup();
    const go = hold('lost-reply');
    const a = tap(life(-1));
    const b = tap(life(-3));
    const set = tap({ type: 'set-life', seat: 0, value: 20, actorSeat: 0 });
    await go();
    expect([await a, await b, await set]).toEqual([true, false, false]);
    expect(me()).toEqual([39, 0]);
    expect(st().onlineError).toBe(FAILED);
  });
});

describe('taps queued behind a request that did not land', () => {
  it('are dropped with it, and the message outlasts the next poll', async () => {
    await setup();
    const go = hold('lost-request');
    const a = tap(life(-5));
    const b = tap(poison(2));
    await go();
    await bothDropped(a, b);
    expect(me()).toEqual([40, 0]);
    expect(me(st().online!)).toEqual([40, 0]);
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    await st().refreshOnline();
    expect(st().online!.players[1].life).toBe(39);
    expect(st().onlineError).toBe(FAILED);
    await tap(life(-1));
    expect(st().onlineError).toBeNull();
  });

  it('leave nothing for Undo to give back', async () => {
    await setup();
    const go = hold('lost-request');
    const a = tap(life(-5));
    const b = tap(poison(2));
    await go();
    await bothDropped(a, b);
    expect([await undo(), await undo()]).toEqual(['nothing', 'nothing']);
    expect(me()).toEqual([40, 0]);
  });

  it('leave nothing for Undo from a burst', async () => {
    await setup();
    const go = hold('lost-request');
    const a = tap(life(-1));
    const b = tap(life(-9));
    await go();
    await bothDropped(a, b);
    expect(await undo()).toBe('nothing');
    expect(me()).toEqual([40, 0]);
  });

  it('do not spend damage that counted on a heal that was lost', async () => {
    await setup(2, 4);
    const go = hold('lost-request');
    const a = tap(life(10));
    const b = tap(life(-5));
    await go();
    await bothDropped(a, b);
    expect(server.status).toBe('active');
    expect(me()).toEqual([4, 0]);
  });

  it('do not send a lethal tap without the Undo behind it', async () => {
    await setup(2, 5);
    const go = hold('lost-request');
    const a = tap(poison(1));
    const b = tap(life(-5));
    const u = undo();
    await go();
    await bothDropped(a, b);
    expect(await u).toBe(false);
    expect(server.status).toBe('active');
    expect(me()).toEqual([5, 0]);
  });

  it.each<[string, GameAction[]]>([
    ['the game ended', [{ type: 'end', winnerSeat: 1 }]],
    ['a rematch started', [{ type: 'reset' }, { type: 'start' }]],
    ['the table went back to the lobby', [{ type: 'reset' }]],
    ['my seat was removed', [{ type: 'remove-player', seat: 0 }]],
  ])('never land after a conflict because %s', async (_why, others) => {
    await setup(3);
    const go = hold('answered');
    const a = tap(life(-1));
    const b = tap(life(-7));
    server = others.reduce(applyAction, server);
    const after = server;
    await go();
    await bothDropped(a, b);
    expect(server).toBe(after);
    expect(st().onlineError).toBe('Someone else moved first. Refreshed.');
  });

  it('are not sent to the next game when I left before the failure', async () => {
    await setup();
    const go = hold('lost-reply');
    const a = tap(life(-1));
    await tick();
    st().clearOnline();
    vi.mocked(createGame).mockResolvedValue({ ...server, id: 'next', code: 'WXYZ' });
    await st().hostOnline({} as never);
    st().stopPolling();
    const b = tap(life(-7));
    await go();
    await Promise.all([a, b]);
    expect(patchGame).toHaveBeenCalledTimes(1);
  });

  it('are reported when a conflict cannot be refetched', async () => {
    await setup();
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    vi.mocked(getGame).mockRejectedValue(offline());
    expect(await tap(life(-1))).toBe(false);
    expect(st().onlineError).toBe(FAILED);
    expect(me(st().online!)).toEqual([40, 0]);
  });
});

describe('the lost-tap message', () => {
  /** The next PATCH and its refetch both get no answer. */
  const lostBoth = (lands: boolean) => {
    const go = hold(lands ? 'lost-reply' : 'lost-request');
    vi.mocked(getGame).mockRejectedValueOnce(offline());
    return go;
  };

  it('goes once a later poll shows the tap landed', async () => {
    await setup();
    const go = lostBoth(true);
    const a = tap(poison(2));
    await go();
    expect(await a).toBe(false);
    expect(st().onlineError).toBe(FAILED);
    await st().refreshOnline();
    expect(me(st().online!)).toEqual([40, 2]);
    expect(st().onlineError).toBeNull();
  });

  it('says part was lost when the tap landed and the one behind it was dropped', async () => {
    await setup();
    const go = lostBoth(true);
    const a = tap(poison(2));
    const b = tap(life(-3));
    await go();
    await bothDropped(a, b);
    await st().refreshOnline();
    expect(st().onlineError).toBe('Only part of that went through. Check your totals.');
  });

  it('stays when a later poll shows the tap never arrived', async () => {
    await setup();
    const go = lostBoth(false);
    const a = tap(poison(2));
    await go();
    await a;
    server = applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    await st().refreshOnline();
    expect(st().onlineError).toBe(FAILED);
  });

  it('is set again by a second identical failure, so it is announced again', async () => {
    await setup();
    const seen: (string | null)[] = [];
    const stop = usePlayStore.subscribe((s) => {
      if (s.onlineError !== (seen.at(-1) ?? null)) seen.push(s.onlineError);
    });
    for (let i = 0; i < 2; i++) {
      const go = hold('lost-request');
      const a = tap(life(-1));
      await go();
      await a;
    }
    stop();
    expect(seen).toEqual([FAILED, null, FAILED]);
  });

  it('is up when a queued horde step is lost to a conflict', async () => {
    await setup();
    server = { ...server, horde: { steps: [] } } as unknown as GameState;
    vi.mocked(getGame).mockImplementation(async () => server);
    st().clearOnline();
    vi.mocked(createGame).mockResolvedValue(server);
    await st().hostOnline({} as never);
    st().stopPolling();
    const sent: GameAction[] = [];
    let release!: () => void;
    vi.mocked(patchGame).mockImplementation(async (_code, _version, actions) => {
      sent.push(...actions);
      server = { ...server, version: server.version + 1 };
      return { game: server };
    });
    vi.mocked(patchGame).mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r));
      throw conflict();
    });
    const step = (n: number) =>
      ({ type: 'horde-step', actorSeat: 0, at: 0, step: { k: 'damage', seat: 0, n } }) as never;
    const a = st().dispatchOnline(step(3));
    const b = st().dispatchOnline(step(4));
    await tick();
    release();
    await bothDropped(a, b);
    expect(sent).toHaveLength(1);
    expect(st().onlineError).toBe('Someone else moved first. Refreshed.');
  });
});

describe('a queued tap behind my own lethal tap', () => {
  it('never reaches the finished game', async () => {
    await setup(2, 5);
    const go = hold('lost-reply');
    const a = tap(life(-5));
    const b = tap(life(2));
    await go();
    expect([await a, await b]).toEqual([true, false]);
    expect(server.status).toBe('finished');
    expect(patchGame).toHaveBeenCalledTimes(1);
  });
});
