/**
 * E1203: horde damage and card moves on a bad connection. The client store runs
 * against a fake server that runs the real reducer.
 */
import { describe, it, expect, vi } from 'vitest';
import { applyAction, createGameState, makePlayer, type GameAction } from '@spellcontrol/game-core';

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

import { createGame, patchGame } from '@/lib/play/games-api';
import {
  commit,
  conflict,
  meanwhile,
  offline,
  server,
  setup,
  st,
  tick,
} from './play.online.fixtures';

const MOVED = "That didn't go through. The game changed first, so check the totals.";

/** A three-seat horde table, past its setup turns. */
async function hordeTable() {
  await setup();
  let game = createGameState({
    id: `h${Math.random()}`,
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'u0',
    format: 'horde',
    startingLife: 60,
    commanderDamageEnabled: false,
    poisonEnabled: false,
    players: [0, 1, 2].map((seat) =>
      makePlayer({ id: `p${seat}`, userId: `u${seat}`, seat, name: `P${seat}`, startingLife: 60 })
    ),
    ts: 1,
  });
  game = applyAction(game, {
    type: 'horde-setup',
    hordeId: 'zombies',
    level: 'standard',
    settings: {
      survivors: 3,
      life: 60,
      librarySize: 100,
      setupTurns: 0,
      reveal: { kind: 'until-nontoken' },
      bossTicks: [],
      safeZone: 'off',
    },
    seed: 1,
    deckRev: 'r',
  });
  meanwhile(() => applyAction(game, { type: 'start', ts: 2 }));
  vi.mocked(createGame).mockResolvedValue(server);
  st().clearOnline();
  await st().hostOnline({} as never);
  st().stopPolling();
}

const step = (step: object, seat: number): GameAction =>
  ({ type: 'horde-step', actorSeat: seat, at: st().online!.horde!.steps.length, step }) as never;
const damage = (n: number) => st().dispatchOnline(step({ k: 'damage', n }, 0));
const move = (cardId: string) =>
  st().dispatchOnline(step({ k: 'move', cardId, to: 'graveyard' }, 0));
/** Another seat's damage reaches the server first. */
const other = (n: number) =>
  meanwhile((now) =>
    applyAction(now, {
      type: 'horde-step',
      actorSeat: 1,
      at: now.horde!.steps.length,
      step: { k: 'damage', n },
    })
  );
/** What the horde has taken, and the cards moved, from the server's log. */
const dealt = () =>
  server.horde!.steps.map((e) => (e.k === 'damage' ? e.n : e.k === 'move' ? e.cardId : e.k));

/** Hold the next PATCH until released. */
function holdPatch() {
  let release!: () => void;
  vi.mocked(patchGame).mockImplementationOnce(async (_c, version, actions) => {
    await new Promise<void>((r) => (release = r));
    return commit(version, actions);
  });
  return async () => {
    await tick();
    release();
    await tick();
  };
}

describe('horde damage behind a resend', () => {
  it.each(['damage', 'move'] as const)(
    'a queued %s is not sent at a stale length',
    async (kind) => {
      await hordeTable();
      const first = holdPatch();
      const a = damage(3);
      const b = damage(4);
      other(10);
      const resend = holdPatch();
      await first();
      // Tapped while the refused batch is going out again.
      const c = kind === 'damage' ? damage(5) : move('card-9');
      await resend();
      expect([await a, await b, await c]).toEqual([true, true, true]);
      expect(dealt()).toEqual([10, 3, 4, kind === 'damage' ? 5 : 'card-9']);
      expect(st().onlineError).toBeNull();
      expect(st().online!.horde!.steps).toHaveLength(4);
    }
  );

  it('changing tables while it is out says so', async () => {
    await hordeTable();
    const first = holdPatch();
    const a = damage(3);
    const b = damage(4);
    other(10);
    void holdPatch();
    await first();
    vi.mocked(createGame).mockResolvedValue({ ...server, id: 'next', code: 'WXYZ' });
    await st().hostOnline({} as never);
    st().stopPolling();
    expect([await a, await b]).toEqual([false, false]);
    expect(st().onlineError).toBe(
      'Taps at your last table may not have gone through. Check its totals.'
    );
  });
});

describe('a full table dealing damage at once', () => {
  /** The next `times` sends each lose the race to another seat. */
  const raced = (times: number) => {
    for (let i = 0; i < times; i++) {
      vi.mocked(patchGame).mockImplementationOnce(async (_c, version, actions) => {
        other(1);
        return commit(version, actions);
      });
    }
  };

  it('is sent until it lands', async () => {
    await hordeTable();
    raced(5);
    expect(await damage(7)).toBe(true);
    expect(dealt()).toEqual([1, 1, 1, 1, 1, 7]);
    expect(st().onlineError).toBeNull();
  });

  it('gives up after a bound, and says it did not go through', async () => {
    await hordeTable();
    raced(20);
    expect(await damage(7)).toBe(false);
    expect(dealt()).not.toContain(7);
    expect(patchGame).toHaveBeenCalledTimes(9);
    expect(st().onlineError).toBe(MOVED);
  });

  it('is not repeated when nothing says whether it arrived', async () => {
    await hordeTable();
    vi.mocked(patchGame).mockImplementationOnce(async (_c, version, actions) => {
      commit(version, actions);
      throw offline();
    });
    expect(await damage(7)).toBe(false);
    expect(dealt()).toEqual([7]);
    expect(st().onlineError).toBe('That may not have gone through. Check the totals.');
  });

  it('names the seat that took the turn move', async () => {
    await hordeTable();
    vi.mocked(patchGame).mockImplementationOnce(async () => {
      meanwhile((now) =>
        applyAction(now, { type: 'horde-step', actorSeat: 1, at: 0, step: { k: 'reveal' } })
      );
      throw conflict();
    });
    const a = st().dispatchOnline(step({ k: 'reveal' }, 0));
    expect(await a).toBe(false);
    expect(st().onlineError).toBe("P1 already started the horde's turn.");
  });

  /** Both a life tap and a reveal are out when another seat reveals first. */
  it('still says a life tap was lost alongside the turn move', async () => {
    await hordeTable();
    const first = holdPatch();
    const a = st().dispatchOnline({ type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    const b = st().dispatchOnline(step({ k: 'reveal' }, 0));
    meanwhile((now) => {
      const revealed = applyAction(now, {
        type: 'horde-step',
        actorSeat: 1,
        at: 0,
        step: { k: 'reveal' },
      });
      return applyAction(revealed, { type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    });
    await first();
    expect([await a, await b]).toEqual([false, false]);
    expect(st().onlineError).toBe(MOVED);
  });

  it('names who confirmed even with damage that waited behind it', async () => {
    await hordeTable();
    await st().dispatchOnline(step({ k: 'reveal' }, 0));
    other(5);
    other(6);
    meanwhile((now) =>
      applyAction(now, { type: 'horde-step', actorSeat: 1, at: 1, step: { k: 'confirm' } })
    );
    expect(await st().dispatchOnline(step({ k: 'confirm' }, 0))).toBe(false);
    expect(st().onlineError).toBe('P1 already confirmed the reveal.');
  });

  it('sends a confirm again when only waiting damage refused it', async () => {
    await hordeTable();
    await st().dispatchOnline(step({ k: 'reveal' }, 0));
    other(5);
    expect(await st().dispatchOnline(step({ k: 'confirm' }, 0))).toBe(true);
    expect(dealt()).toEqual(['reveal', 'confirm', 5]);
    expect(st().onlineError).toBeNull();
  });

  it('drops a confirm when the reveal it was for is gone', async () => {
    await hordeTable();
    await st().dispatchOnline(step({ k: 'reveal' }, 0));
    meanwhile((now) =>
      applyAction(applyAction(now, { type: 'horde-undo', actorSeat: 1, at: 1 }), {
        type: 'horde-step',
        actorSeat: 1,
        at: 0,
        step: { k: 'reveal' },
        ts: 99,
      })
    );
    expect(await st().dispatchOnline(step({ k: 'confirm' }, 0))).toBe(false);
    expect(server.horde!.phase).toBe('reveal');
  });

  // The Undo and the Reveal ahead of it are dropped, so the Confirm would
  // confirm the reveal the player had taken back.
  it.each([
    ['refused', 409],
    ['lost', undefined],
  ])('drops a confirm tapped behind an Undo that is %s', async (_how, status) => {
    await hordeTable();
    await st().dispatchOnline(step({ k: 'reveal' }, 0));
    const patch = vi.mocked(patchGame);
    const sends = patch.mock.calls.length;
    let fail!: () => void;
    patch.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(Object.assign(new Error('x'), { status }));
        })
    );
    const undone = st().dispatchOnline({ type: 'horde-undo', actorSeat: 0, at: 1 });
    const again = st().dispatchOnline(step({ k: 'reveal' }, 0));
    const confirm = st().dispatchOnline(step({ k: 'confirm' }, 0));
    fail();
    expect([await undone, await again, await confirm]).toEqual([false, false, false]);
    expect(patch.mock.calls.length).toBe(sends + 1);
    expect(dealt()).toEqual(['reveal']);
  });
});
