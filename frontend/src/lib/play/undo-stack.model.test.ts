/**
 * E1182, the model check: whatever was tapped, Undo leaves the board as if the
 * undone taps had never happened. Fixed seeds, so a failure replays.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { capture, popUndo } from './undo-stack';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameFormat,
  type GameState,
} from '@spellcontrol/game-core';

afterEach(() => vi.useRealTimers());

let seed = 1;
const rnd = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
let ids = 0;

function table(formats: GameFormat[]): GameState {
  const format = formats[rnd(formats.length)];
  const seats = format === '2hg' ? [4, 6][rnd(2)] : 2 + rnd(4);
  const life = format === '2hg' ? 30 : 40;
  const partner = rnd(2) === 0 ? 'Kraum' : null;
  const game = createGameState({
    id: `m${ids++}`,
    code: '',
    mode: 'local',
    hostUserId: null,
    format,
    startingLife: life,
    // 2HG commander damage still splits the team's life here (E1183).
    commanderDamageEnabled: format !== '2hg' && format !== 'horde',
    poisonEnabled: format !== 'horde',
    players: Array.from({ length: seats }, (_, i) =>
      makePlayer({ id: `p${i}`, userId: null, seat: i, name: `P${i}`, partner, startingLife: life })
    ),
    ts: 1,
  });
  return applyAction(game, { type: 'start', ts: 2 });
}

/** A tap on `seat`. `absolute` adds the ones that pin a value (set-life, concede). */
function randomAction(game: GameState, seat: number, absolute: boolean): GameAction {
  const amount = (max: number) => (rnd(3) === 0 ? -1 : 1) * (1 + rnd(rnd(3) === 0 ? max : 4));
  const kind = rnd(10);
  if (kind >= 4 && kind < 6) return { type: 'poison', seat, delta: amount(10), actorSeat: seat };
  if (kind >= 6 && kind < 8 && game.commanderDamageEnabled) {
    const fromPartner = !!game.players[0].partner && rnd(2) === 0;
    const fromSeat = rnd(game.players.length);
    return { type: 'cmd-dmg', seat, fromSeat, fromPartner, delta: amount(21), actorSeat: seat };
  }
  if (kind === 8 && absolute) return { type: 'eliminate', seat, eliminated: rnd(3) !== 0 };
  if (kind === 9 && absolute) return { type: 'set-life', seat, value: rnd(45), actorSeat: seat };
  return { type: 'life', seat, delta: -amount(30), actorSeat: seat };
}

const board = (g: GameState) => ({
  status: g.status,
  winnerSeat: g.winnerSeat,
  seats: g.players.map((p) => ({
    life: p.life,
    poison: p.poison,
    out: p.eliminated,
    cmd: Object.fromEntries(Object.entries(p.commanderDamage).filter(([, v]) => v !== 0)),
  })),
});

/** Runs one seeded game and returns what didn't match, if anything. */
function play(n: number, mine: 'all' | 'one-seat'): string | null {
  seed = 1 + n * 7919;
  const formats: GameFormat[] =
    mine === 'all' ? ['commander', '2hg', 'casual', 'horde'] : ['commander', '2hg', 'casual'];
  const start = table(formats);
  const absolute = mine === 'all';
  const me = rnd(start.players.length);
  let game = start;
  let entries = 0;
  const history: { action: GameAction; entry: number | null }[] = [];
  const tap = (action: GameAction, captured: boolean, held: boolean) => {
    const next = applyAction(game, action);
    const changed = JSON.stringify(board(next).seats) !== JSON.stringify(board(game).seats);
    if (captured && !changed) return;
    let entry: number | null = null;
    if (captured) {
      vi.advanceTimersByTime(held ? 100 : 2000);
      capture(game.id, game, action);
      const last = history.filter((h) => h.entry !== null).at(-1)?.action;
      const joins =
        held && last?.type === action.type && 'seat' in last && 'seat' in action
          ? last.seat === action.seat
          : false;
      entry = joins ? entries - 1 : entries++;
    }
    history.push({ action, entry });
    game = next;
  };

  const taps = 1 + rnd(8);
  let seat = me;
  for (let i = 0; i < taps && game.status === 'active'; i++) {
    if (mine === 'all') {
      const held = i > 0 && rnd(2) === 0;
      if (!held) seat = rnd(game.players.length);
      tap(randomAction(game, seat, absolute), true, held);
    } else if (rnd(2) === 0) {
      tap(randomAction(game, me, false), true, false);
    } else {
      const other = (me + 1 + rnd(game.players.length - 1)) % game.players.length;
      tap(randomAction(game, other, false), false, false);
    }
  }

  const undone = new Set<number>();
  // With others' taps in between, only the newest entry has a replay to match.
  const undos = entries === 0 ? 0 : mine === 'all' ? 1 + rnd(entries) : 1;
  for (let u = 0; u < undos && game.status === 'active'; u++) {
    undone.add(entries - 1 - u);
    game = popUndo(game.id, game).actions.reduce(applyAction, game);
    const without = history.filter((h) => h.entry === null || !undone.has(h.entry));
    const want = without.map((h) => h.action).reduce(applyAction, start);
    if (JSON.stringify(board(game)) !== JSON.stringify(board(want))) {
      return `seed ${n}, undo ${u + 1}: ${JSON.stringify(history)}`;
    }
  }
  return null;
}

describe('undo matches a replay without the undone taps (seeded)', () => {
  it.each(['all', 'one-seat'] as const)('%s', (mine) => {
    vi.useFakeTimers();
    const failures: string[] = [];
    for (let n = 0; n < 1500; n++) {
      const failure = play(n, mine);
      if (failure) failures.push(failure);
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });
});
