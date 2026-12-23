/**
 * When a failed request's taps are sent again (E1196), what is said when they
 * are not, and a request still out when the player changes tables.
 */
import { describe, it, expect, vi } from 'vitest';
import { applyAction, type GameState } from '@spellcontrol/game-core';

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

import { createGame, getGame, leaveGame, patchGame } from '@/lib/play/games-api';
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

const PART_LOST = 'Only part of that went through. Check your totals.';
const other = (seat: number) => {
  meanwhile((server) => applyAction(server, { type: 'life', seat, delta: -1, actorSeat: seat }));
};
const MOVED = "That didn't go through. The game changed first, so check your totals.";

describe('when only other seats changed', () => {
  it('a queued tap goes out after its lost reply', async () => {
    await setup(3);
    vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
      await tick();
      commit(version, actions);
      other(1);
      throw offline();
    });
    const a = tap(life(-1));
    const b = tap(life(-7));
    expect([await a, await b]).toEqual([true, true]);
    expect(me()).toEqual([32, 0]);
    expect(st().onlineError).toBeNull();
  });

  it('a refused tap and the queue are sent again, under the same ids', async () => {
    await setup(3);
    const go = hold('answered');
    const a = tap(life(-5));
    const b = tap(poison(2));
    other(1);
    await go();
    expect([await a, await b]).toEqual([true, true]);
    expect(me()).toEqual([35, 2]);
    expect(st().onlineError).toBeNull();
    const [first, again] = vi.mocked(patchGame).mock.calls;
    expect(again[2][0]).toBe(first[2][0]);
    expect([await undo(), await undo()]).toEqual([true, true]);
    expect(me()).toEqual([40, 0]);
  });

  it('a tap refused twice is dropped, not sent a third time', async () => {
    await setup(3);
    vi.mocked(patchGame).mockImplementation(async (_code, version, actions) => {
      other(1);
      return commit(version, actions);
    });
    expect(await tap(life(-5))).toBe(false);
    expect(patchGame).toHaveBeenCalledTimes(2);
    expect(me()).toEqual([40, 0]);
    expect(st().onlineError).toBe(MOVED);
    expect(await undo()).toBe('nothing');
  });

  it('a refused tap is not resent when my own total moved', async () => {
    await setup(3);
    other(0);
    expect(await tap(life(-5))).toBe(false);
    expect(patchGame).toHaveBeenCalledTimes(1);
    expect(me()).toEqual([39, 0]);
    expect(st().onlineError).toBe(MOVED);
  });

  it('a refused tap on a guest seat is not resent when that seat moved', async () => {
    await setup(3);
    const players = server.players.map((p) => (p.seat === 2 ? { ...p, userId: null } : p));
    meanwhile((server) => ({ ...server, players, version: server.version + 1 }));
    await st().refreshOnline();
    other(2);
    expect(await tap({ type: 'life', seat: 2, delta: -5, actorSeat: 2 })).toBe(false);
    expect(server.players[2].life).toBe(39);
  });
});

describe('a request that got no answer', () => {
  const SLOW = 'That took too long. Check your totals.';

  it('is not sent again, and the message goes if it lands after all', async () => {
    await setup();
    let arrive!: () => void;
    vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
      arrive = () => void commit(version, actions);
      throw new Error(SLOW);
    });
    expect(await tap(life(-5))).toBe(false);
    expect(patchGame).toHaveBeenCalledTimes(1);
    expect(st().onlineError).toBe(SLOW);
    arrive();
    await st().refreshOnline();
    expect(me(st().online!)).toEqual([35, 0]);
    expect(st().onlineError).toBeNull();
  });
});

describe('a request still out when I move to another game', () => {
  async function moveOn(outcome: 'lost-reply' | 'answered') {
    await setup();
    const go = hold(outcome);
    const a = tap(life(-1));
    await tick();
    st().clearOnline();
    meanwhile((server) => ({ ...server, id: 'next', code: 'WXYZ', version: server.version + 5 }));
    vi.mocked(createGame).mockResolvedValue(server);
    await st().hostOnline({} as never);
    st().stopPolling();
    return { a, go };
  }

  it.each(['lost-reply', 'answered'] as const)(
    'sends the new game its tap and leaves the old one gone (%s)',
    async (outcome) => {
      const { a, go } = await moveOn(outcome);
      expect(await tap(life(-7))).toBe(true);
      await go();
      await a;
      expect(st().online!.id).toBe('next');
      expect(st().onlineError).toBe(ELSEWHERE);
      expect(await tap(life(-2))).toBe(true);
      expect(me()).toEqual([31, 0]);
    }
  );

  it('ignores a poll of the old game that answers late', async () => {
    await setup();
    const old = { ...server, version: 99 };
    let answer!: (g: GameState) => void;
    vi.mocked(getGame).mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const poll = st().refreshOnline();
    st().clearOnline();
    vi.mocked(createGame).mockResolvedValue({ ...server, id: 'next', code: 'WXYZ' });
    await st().hostOnline({} as never);
    st().stopPolling();
    answer(old);
    await poll;
    expect(st().online!.id).toBe('next');
  });
});

const ELSEWHERE = 'Taps at your last table may not have gone through. Check its totals.';

describe('leaving the table while taps are out', () => {
  const nextTable = () => ({ ...server, id: 'next', code: 'WXYZ' });

  it.each(['lost-request', 'answered'] as const)(
    'never offers the unsent taps to Undo, and says so (first tap %s)',
    async (outcome) => {
      await setup();
      const first = server;
      const go = hold(outcome);
      const a = tap(life(-1));
      const b = tap(life(-5));
      await tick();
      vi.mocked(createGame).mockResolvedValue(nextTable());
      await st().hostOnline({} as never);
      st().stopPolling();
      await bothDropped(a, b);
      expect(st().onlineError).toBe(ELSEWHERE);
      await go();
      meanwhile((server) => (outcome === 'answered' ? server : first));
      await st().watchOnline('ABCD');
      st().stopPolling();
      expect(await undo()).toBe('nothing');
      expect(me()).toEqual(outcome === 'answered' ? [39, 0] : [40, 0]);
    }
  );

  it('a slow Leave does not clear the table hosted meanwhile', async () => {
    await setup();
    let answer!: () => void;
    vi.mocked(leaveGame).mockImplementationOnce(() => new Promise((r) => (answer = () => r({}))));
    const left = st().leaveOnline();
    vi.mocked(createGame).mockResolvedValue(nextTable());
    await st().hostOnline({} as never);
    st().stopPolling();
    answer();
    await left;
    expect(st().online?.id).toBe('next');
  });
});

describe('what the message claims', () => {
  it('says part was lost when the tap landed and the queue behind it could not go', async () => {
    await setup();
    const go = hold('lost-reply');
    const a = tap(life(-1));
    const b = tap({ type: 'set-life', seat: 0, value: 20, actorSeat: 0 });
    await go();
    expect([await a, await b]).toEqual([true, false]);
    expect(st().onlineError).toBe(PART_LOST);
  });

  it.each([
    ['no reply', offline()],
    ['a gateway error', Object.assign(new Error('Bad gateway'), { status: 502 })],
  ])('does not say try again after %s, and clears if it lands', async (_why, error) => {
    await setup();
    let arrive!: () => void;
    vi.mocked(patchGame).mockImplementationOnce(async (_code, version, actions) => {
      arrive = () => void commit(version, actions);
      throw error;
    });
    expect(await tap(life(-5))).toBe(false);
    expect(st().onlineError).toBe(FAILED);
    arrive();
    await st().refreshOnline();
    expect(st().onlineError).toBeNull();
  });

  it('stays up when a horde damage resend fails too', async () => {
    await setup();
    meanwhile((server) => ({ ...server, horde: { steps: [] } }) as unknown as GameState);
    vi.mocked(getGame).mockImplementation(async () => server);
    vi.mocked(createGame).mockResolvedValue(server);
    st().clearOnline();
    await st().hostOnline({} as never);
    st().stopPolling();
    vi.mocked(patchGame)
      .mockImplementationOnce(async () => Promise.reject(conflict()))
      .mockImplementationOnce(async () => Promise.reject(offline()));
    await st().dispatchOnline({
      type: 'horde-step',
      actorSeat: 0,
      at: 0,
      step: { k: 'damage', seat: 0, n: 3 },
    } as never);
    meanwhile((server) => ({ ...server, version: server.version + 1 }));
    await st().refreshOnline();
    expect(st().onlineError).toBe(FAILED);
  });
});

describe('Two-Headed Giant', () => {
  it('does not resend when my teammate moved our shared life', async () => {
    await setup(4);
    meanwhile((server) => ({ ...server, format: '2hg', version: server.version + 1 }));
    await st().refreshOnline();
    other(1);
    expect(await tap(life(-5))).toBe(false);
    expect(server.players[0].life).toBe(39);
  });

  it('resends when only the other team moved', async () => {
    await setup(4);
    meanwhile((server) => ({ ...server, format: '2hg', version: server.version + 1 }));
    await st().refreshOnline();
    other(2);
    expect(await tap(life(-5))).toBe(true);
    expect([server.players[0].life, server.players[1].life]).toEqual([35, 35]);
  });
});
