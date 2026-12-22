/**
 * E1182: Undo reverses what the undone action changed and nothing else. Each
 * case below was a way the old restore-every-seat snapshot got that wrong.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { capture, popUndo, clearUndo, canUndo } from './undo-stack';
import {
  applyAction,
  createGameState,
  makePlayer,
  teamOf,
  type GameAction,
  type GameFormat,
  type GameState,
} from '@spellcontrol/game-core';

let ids = 0;
function table(format: GameFormat, seats: number, partners = false): GameState {
  const life = format === '2hg' ? 30 : 40;
  const game = createGameState({
    id: `t${ids++}`,
    code: '',
    mode: 'local',
    hostUserId: null,
    format,
    startingLife: life,
    commanderDamageEnabled: true,
    poisonEnabled: true,
    players: Array.from({ length: seats }, (_, i) =>
      makePlayer({
        id: `p${i}`,
        userId: null,
        seat: i,
        name: `P${i}`,
        partner: partners ? 'Kraum' : null,
        startingLife: life,
      })
    ),
    ts: 1,
  });
  return applyAction(game, { type: 'start', ts: 2 });
}

/** Capture then apply, as the board does. */
function tap(game: GameState, action: GameAction): GameState {
  capture(game.id, game, action);
  return applyAction(game, action);
}

function undo(game: GameState): GameState {
  return popUndo(game.id, game).actions.reduce(applyAction, game);
}

/** The state minus its bookkeeping: log, version, timestamps and turn. */
function board(g: GameState) {
  return {
    status: g.status,
    winnerSeat: g.winnerSeat,
    designations: g.designations,
    seats: g.players.map((p) => ({
      id: p.id,
      life: p.life,
      poison: p.poison,
      eliminated: p.eliminated,
      cmd: Object.fromEntries(Object.entries(p.commanderDamage).filter(([, v]) => v !== 0)),
    })),
  };
}

describe('takes back only what the action changed', () => {
  it('partner commander damage, with the elimination it caused', () => {
    const start = table('commander', 3, true);
    const hit = tap(start, {
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 1,
      fromPartner: true,
      delta: 21,
      actorSeat: 0,
    });
    expect(hit.players[0].eliminated).toBe(true);
    expect(board(undo(hit))).toEqual(board(start));
  });

  it('2HG poison: the shared total goes back by the delta, once', () => {
    const before = applyAction(table('2hg', 4), {
      type: 'poison',
      seat: 0,
      delta: 5,
      actorSeat: 0,
    });
    const after = tap(before, { type: 'poison', seat: 0, delta: 3, actorSeat: 0 });
    expect(undo(after).players.map((p) => p.poison)).toEqual([5, 5, 0, 0]);
  });

  it("keeps another player's change and writes only the acted seat", () => {
    const start = table('commander', 2);
    let g = tap(start, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    g = applyAction(g, { type: 'life', seat: 1, delta: -5, actorSeat: 1 });
    const { actions } = popUndo(g.id, g);
    expect(actions).toMatchObject([{ type: 'life', seat: 0, delta: 3 }]);
    expect(actions.reduce(applyAction, g).players.map((p) => p.life)).toEqual([40, 35]);
  });

  it('2HG commander damage, reviving the whole team', () => {
    const start = table('2hg', 6);
    const hit = tap(start, { type: 'cmd-dmg', seat: 1, fromSeat: 2, delta: 21, actorSeat: 1 });
    expect(hit.players.slice(0, 2).map((p) => p.eliminated)).toEqual([true, true]);
    expect(board(undo(hit))).toEqual(board(start));
  });

  it('keeps a later change to the same seat', () => {
    let g = tap(table('commander', 2), { type: 'life', seat: 1, delta: -3, actorSeat: 1 });
    g = applyAction(g, { type: 'life', seat: 1, delta: -4, actorSeat: 1 });
    expect(undo(g).players[1].life).toBe(36);
  });

  it("does not flag another seat's later events as taken back", () => {
    let g = tap(table('commander', 2), { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    g = applyAction(g, { type: 'life', seat: 1, delta: -5, actorSeat: 1 });
    g = undo(g);
    expect(g.events.filter((e) => e.kind === 'life').map((e) => !!e.undone)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('leaves a concede made by hand after the lethal was healed and re-declared', () => {
    let g = tap(table('commander', 3), { type: 'life', seat: 1, delta: -40, actorSeat: 1 });
    g = applyAction(g, { type: 'life', seat: 1, delta: 40, actorSeat: 1 });
    g = applyAction(g, { type: 'eliminate', seat: 1, eliminated: false });
    g = applyAction(g, { type: 'eliminate', seat: 1, eliminated: true });
    expect(undo(g).players[1].eliminated).toBe(true);
  });

  it('sends a held burst as one action, within the route batch cap', () => {
    const start = table('commander', 3);
    let g = start;
    for (let i = 0; i < 60; i++) g = tap(g, { type: 'life', seat: 1, delta: -10, actorSeat: 1 });
    const { actions } = popUndo(g.id, g);
    expect(actions.length).toBeLessThanOrEqual(2);
    expect(board(actions.reduce(applyAction, g))).toEqual(board(start));
  });

  it('follows the player after a reshuffle, and forgets a restarted game', () => {
    const lobby = applyAction(table('commander', 2), { type: 'reset', ts: 3 });
    let g = tap(lobby, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    g = applyAction(g, { type: 'reseat', order: ['p1', 'p0'] });
    expect(popUndo(g.id, g).actions).toMatchObject([{ seat: 1, delta: 3 }]);

    const played = tap(table('commander', 2), { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    const reset = applyAction(played, { type: 'reset', ts: 50 });
    const restarted = applyAction(reset, { type: 'start', ts: 60 });
    expect(popUndo(restarted.id, restarted).actions).toEqual([]);
  });

  it('drops a change that never landed and can put a refused undo back', () => {
    const start = table('commander', 2);
    const hit: GameAction = { type: 'life', seat: 0, delta: -1, actorSeat: 0 };
    capture(start.id, start, hit)();
    expect(canUndo(start.id)).toBe(false);

    const g = tap(start, hit);
    const first = popUndo(g.id, g);
    first.restore();
    expect(popUndo(g.id, g).actions).toMatchObject([{ delta: 1 }]);
  });
});

// ── Seeded property test ────────────────────────────────────────────────────

/** mulberry32: a failing seed reproduces exactly. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FORMATS: GameFormat[] = ['commander', 'standard', 'brawl', '2hg', 'horde'];

function randomTable(rand: () => number): GameState {
  const format = FORMATS[Math.floor(rand() * FORMATS.length)];
  const seats =
    format === '2hg'
      ? 4 + 2 * Math.floor(rand() * 2)
      : format === 'horde'
        ? 2 + Math.floor(rand() * 3)
        : 2 + Math.floor(rand() * 5);
  return table(format, seats, rand() < 0.5);
}

function randomAction(rand: () => number, g: GameState, seat: number): GameAction {
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const at = { seat, actorSeat: seat };
  switch (int(0, 4)) {
    case 0:
      return { type: 'life', ...at, delta: int(-25, 12) };
    case 1:
      return { type: 'set-life', ...at, value: int(-2, 45) };
    case 2:
      return { type: 'poison', ...at, delta: int(-4, 8) };
    case 3:
      return {
        type: 'cmd-dmg',
        ...at,
        fromSeat: int(0, g.players.length - 1),
        fromPartner: rand() < 0.4,
        delta: int(-8, 14),
      };
    default:
      return { type: 'eliminate', seat, eliminated: rand() < 0.6 };
  }
}

/** A mid-game state reached by random legal actions, still being played. */
function wander(rand: () => number): GameState {
  let g = randomTable(rand);
  for (let i = 0; i < 12; i++) {
    const seat = Math.floor(rand() * g.players.length);
    const next = applyAction(g, randomAction(rand, g, seat));
    if (next.status === 'active') g = next;
  }
  return g;
}

describe('a 2HG game saved with two team totals', () => {
  it('undoes the tap, not the rejoining', () => {
    const start = table('2hg', 4);
    const split = {
      ...start,
      players: start.players.map((p) => (p.seat === 0 ? { ...p, life: 9 } : p)),
    };
    const g = tap(split, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    expect(g.players[1].life).toBe(8);
    expect(undo(g).players.map((p) => p.life)).toEqual([9, 9, 30, 30]);
  });
});

describe('an Undo never knocks out what the table did not', () => {
  const act = (game: GameState, ...actions: GameAction[]) => actions.reduce(applyAction, game);
  const life = (seat: number, delta: number): GameAction => ({
    type: 'life',
    seat,
    delta,
    actorSeat: seat,
  });
  const cmd = (delta: number, fromSeat = 1, fromPartner = false): GameAction => ({
    type: 'cmd-dmg',
    seat: 0,
    fromSeat,
    fromPartner,
    delta,
    actorSeat: 0,
  });

  it('revive, then Undo three times: the undo’s own elimination is not a concede', () => {
    const start = table('commander', 3);
    let g = tap(start, { type: 'poison', seat: 0, delta: 10, actorSeat: 0 });
    g = tap(g, { type: 'poison', seat: 0, delta: -1, actorSeat: 0 });
    g = tap(g, { type: 'eliminate', seat: 0, eliminated: false });
    g = undo(undo(undo(g)));
    expect(board(g)).toEqual(board(start));
  });

  it.each([
    ['another commander', 1, false, 2, false],
    ['back again', 2, false, 1, false],
    ['the partner', 1, false, 1, true],
  ])(
    'moving damage to %s at low life ends nobody’s game',
    (_name, from, fromPartner, to, toPartner) => {
      const before = act(table('commander', 3, true), cmd(10, from, fromPartner), life(0, -22));
      let g = tap(before, cmd(-10, from, fromPartner));
      g = tap(g, cmd(10, to, toPartner));
      expect(board(undo(g))).toEqual(board(before));
    }
  );

  it('revives a player whom only the undone hit keeps down after another crossed zero', () => {
    let g = tap(table('2hg', 6), life(0, -4));
    g = tap(g, life(0, -23));
    g = act(g, life(1, -8));
    expect(g.players[1].eliminated).toBe(true);
    const back = undo(g);
    expect(back.players[0].life).toBe(22);
    expect(back.players.some((p) => p.eliminated)).toBe(false);
  });

  it('leaves them out while another loss condition still holds', () => {
    let g = tap(table('commander', 3), life(0, -30));
    g = act(g, { type: 'poison', seat: 0, delta: 10, actorSeat: 0 });
    expect(undo(g).players[0].eliminated).toBe(true);
  });

  it('revives a 2HG team with one action', () => {
    const g = tap(table('2hg', 4), life(0, -30));
    const { actions } = popUndo(g.id, g);
    expect(actions.filter((a) => a.type === 'eliminate')).toHaveLength(1);
  });

  it('leaves a 2HG teammate’s concede alone', () => {
    let g = tap(table('2hg', 6), life(0, -30));
    g = act(g, { type: 'eliminate', seat: 1, eliminated: false }, life(1, 30), {
      type: 'eliminate',
      seat: 1,
      eliminated: true,
    });
    const { actions } = popUndo(g.id, g);
    expect(actions.map((a) => a.type)).toEqual(['life']);
  });

  it('leaves a hand elimination that no longer reads as it was left', () => {
    // Conceded and revived in one held entry, then conceded again since.
    let g = tap(table('commander', 3), { type: 'eliminate', seat: 0, eliminated: true });
    g = tap(g, { type: 'eliminate', seat: 0, eliminated: false });
    g = act(g, { type: 'eliminate', seat: 0, eliminated: true });
    expect(popUndo(g.id, g).actions).toEqual([]);
  });

  it('starts a new stack in a restarted game', () => {
    const first = table('commander', 2);
    tap(first, life(0, -1));
    const restarted = { ...first, startedAt: 999 };
    tap(restarted, life(1, -2));
    const g = applyAction(restarted, life(1, -2));
    popUndo(g.id, g);
    expect(canUndo(g.id)).toBe(false);
  });

  it('leaves out a tap in a held burst that never landed', () => {
    const start = table('commander', 2);
    const g = tap(start, life(0, -1));
    capture(g.id, g, life(0, -1))();
    expect(popUndo(g.id, g).actions).toMatchObject([{ type: 'life', delta: 1 }]);
  });

  it('sends a retry under the same ids, and nothing once the log holds them', () => {
    const g = tap(table('commander', 2), life(0, -5));
    const first = popUndo(g.id, g);
    first.restore();
    const second = popUndo(g.id, g);
    expect(second.actions).toEqual(first.actions);
    second.restore();
    const landed = first.actions.reduce(applyAction, g);
    expect(popUndo(g.id, landed).actions).toEqual([]);
    expect(canUndo(g.id)).toBe(false);
  });

  it('keeps a tap made after a failed Undo out of the entry already sent', () => {
    const g = tap(table('commander', 2), life(0, -5));
    popUndo(g.id, g).restore();
    const after = tap(g, life(0, -1));
    expect(popUndo(g.id, after).actions).toMatchObject([{ delta: 1 }]);
    expect(popUndo(g.id, after).actions).toMatchObject([{ delta: 5 }]);
  });
});

describe('undo property (seeded)', () => {
  beforeEach(() => ids++);

  it('undoing right away returns the earlier state', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const rand = rng(seed);
      const start = wander(rand);
      clearUndo(start.id);
      const seat = Math.floor(rand() * start.players.length);
      const action = randomAction(rand, start, seat);
      const after = tap(start, action);
      if (after.status !== 'active') continue; // a finished game has no Undo
      expect(board(undo(after)), `seed ${seed} ${JSON.stringify(action)}`).toEqual(board(start));
    }
  });

  it("undoing after another player acts keeps that player's change", () => {
    let checked = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const rand = rng(seed * 7919);
      const start = wander(rand);
      clearUndo(start.id);
      const shared = (a: number, b: number) =>
        a === b || (start.format === '2hg' && teamOf(a) === teamOf(b));
      const seat = Math.floor(rand() * start.players.length);
      const others = start.players.map((p) => p.seat).filter((s) => !shared(s, seat));
      const other = others[Math.floor(rand() * others.length)];
      const mine = randomAction(rand, start, seat);
      let theirs = randomAction(rand, start, other);
      // A horde's life is one number, so their change to it must be relative too.
      if (start.format === 'horde' && theirs.type === 'set-life') {
        theirs = { type: 'life', seat: other, delta: -2, actorSeat: other };
      }
      const after = applyAction(tap(start, mine), theirs);
      const without = applyAction(start, theirs);
      if (after.status !== 'active' || without.status !== 'active') continue;
      const { actions } = popUndo(after.id, after);
      for (const a of actions) {
        if (a.type !== 'eliminate') expect(a).toMatchObject({ seat });
      }
      expect(
        board(actions.reduce(applyAction, after)),
        `seed ${seed} ${JSON.stringify([mine, theirs])}`
      ).toEqual(board(without));
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
  });
});
