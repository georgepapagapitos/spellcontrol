/**
 * Taps made while an online request is in flight, when that request fails
 * (E1183). The client store runs against a fake server that runs the real
 * reducer, and taps and Undo go through the undo stack as the view does.
 */
import { describe, it, expect, vi } from 'vitest';
import { applyAction, type GameAction, type GameState } from '@spellcontrol/game-core';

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
import { usePlayStore } from './play';
import {
  FAILED,
  server,
  st,
  tick,
  offline,
  conflict,
  commit,
  setup,
  hold,
  tap,
  undo,
  life,
  poison,
  me,
  bothDropped,
  meanwhile,
} from './play.online.fixtures';

const PART_LOST = 'Only part of that went through. Check the totals.';
const MOVED = "That didn't go through. The game changed first, so check the totals.";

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
    ['my life was changed elsewhere', [{ type: 'life', seat: 0, delta: -1, actorSeat: 0 }]],
  ])('are dropped when %s', async (_why, others) => {
    await setup(3);
    vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
      await tick();
      commit(version, actions);
      meanwhile((server) => others.reduce(applyAction, server));
      throw offline();
    });
    const a = tap(life(-1));
    const b = tap(life(-7));
    expect([await a, await b]).toEqual([true, false]);
    expect(patchGame).toHaveBeenCalledTimes(1);
    expect(st().onlineError).toBe(PART_LOST);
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
    expect(st().onlineError).toBe(PART_LOST);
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
    meanwhile((server) => applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 }));
    await st().refreshOnline();
    expect(st().online!.players[1].life).toBe(39);
    expect(st().onlineError).toBe(FAILED);
    later();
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
    meanwhile((server) => others.reduce(applyAction, server));
    const after = server;
    await go();
    await bothDropped(a, b);
    expect(server).toBe(after);
    expect(st().onlineError).toBe(MOVED);
  });

  it('are reported when a conflict cannot be refetched', async () => {
    await setup();
    meanwhile((server) => applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 }));
    vi.mocked(getGame).mockRejectedValue(offline());
    expect(await tap(life(-1))).toBe(false);
    expect(st().onlineError).toBe(MOVED);
    expect(me(st().online!)).toEqual([40, 0]);
  });
});

/** Let the message's time on screen run out. */
let clock = 0;
const later = () => {
  clock += 60_000;
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + clock);
};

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
    expect(st().onlineError).toBe(PART_LOST);
  });

  it('stays when a later poll shows the tap never arrived', async () => {
    await setup();
    const go = lostBoth(false);
    const a = tap(poison(2));
    await go();
    await a;
    meanwhile((server) => applyAction(server, { type: 'life', seat: 1, delta: -1, actorSeat: 1 }));
    await st().refreshOnline();
    expect(st().onlineError).toBe(FAILED);
  });

  it('stays through the taps that follow it, then goes', async () => {
    await setup();
    const go = hold('lost-request');
    const a = tap(life(-5));
    await go();
    expect(await a).toBe(false);
    for (let i = 0; i < 4; i++) {
      const next = tap(life(-1));
      expect(st().onlineError).toBe(FAILED);
      expect(await next).toBe(true);
      expect(st().onlineError).toBe(FAILED);
    }
    later();
    const last = tap(life(-1));
    expect(st().onlineError).toBe(FAILED); // not before the tap is answered
    await last;
    expect(st().onlineError).toBeNull();
  });

  it('still says part was lost when a later unanswered tap turns out to have landed', async () => {
    await setup();
    const first = hold('lost-request');
    const a = tap(life(-5));
    await first();
    await a;
    const second = lostBoth(true);
    const b = tap(poison(2));
    await second();
    await b;
    await st().refreshOnline();
    expect(st().onlineError).toBe(PART_LOST);
  });

  it('counts each loss, the same words or not, and no successful tap', async () => {
    await setup();
    const before = st().onlineLosses;
    for (let i = 0; i < 2; i++) {
      const go = hold('lost-request');
      const a = tap(life(-1));
      await go();
      await a;
      expect(st().onlineLosses).toBe(before + i + 1);
    }
    await tap(life(-1));
    expect(st().onlineLosses).toBe(before + 2);
  });

  it('can be put away, and does not come back with the next tap', async () => {
    await setup();
    const go = hold('lost-request');
    const a = tap(life(-5));
    await go();
    await a;
    st().dismissOnlineError();
    expect(st().onlineError).toBeNull();
    await tap(life(-1));
    expect(st().onlineError).toBeNull();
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
      later();
      await tap(life(-1));
    }
    stop();
    expect(seen).toEqual([FAILED, null, FAILED, null]);
  });

  it('is up when a queued horde step is lost to a conflict', async () => {
    await setup();
    meanwhile((server) => ({ ...server, horde: { steps: [] } }) as unknown as GameState);
    vi.mocked(getGame).mockImplementation(async () => server);
    st().clearOnline();
    vi.mocked(createGame).mockResolvedValue(server);
    await st().hostOnline({} as never);
    st().stopPolling();
    const sent: GameAction[] = [];
    let release!: () => void;
    vi.mocked(patchGame).mockImplementation(async (_code, _version, actions) => {
      sent.push(...actions);
      meanwhile((server) => ({ ...server, version: server.version + 1 }));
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
    expect(st().onlineError).toBe(MOVED);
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
