import { describe, it, expect } from 'vitest';
import {
  applyAction,
  isWinningSeat,
  cmdDamageKey,
  createGameState,
  gameClockStart,
  gameToRecord,
  isClockPaused,
  makePlayer,
  cardsToBottom,
  normalizeCounterName,
  seatCounters,
  selectNotableEvents,
  tableCounters,
  MAX_COUNTERS_PER_SCOPE,
  MAX_COUNTER_NAME_LENGTH,
  MAX_HORDE_STEPS,
  nextHostSeat,
  type GameEvent,
  type GamePlayer,
  type GameState,
  type HordeSettings,
} from './index';

function lobby(players = 2, opts: Partial<Parameters<typeof createGameState>[0]> = {}) {
  return createGameState({
    id: 'g1',
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'u0',
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: false,
    players: Array.from({ length: players }, (_, i) =>
      makePlayer({
        id: `u${i}`,
        userId: `u${i}`,
        seat: i,
        name: `P${i}`,
        startingLife: 40,
        isHost: i === 0,
      })
    ),
    ts: 1000,
    ...opts,
  });
}

describe('applyAction', () => {
  it('starts a lobby game and stamps version + event', () => {
    const s0 = lobby();
    const s1 = applyAction(s0, { type: 'start', ts: 2000 });
    expect(s1.status).toBe('active');
    expect(s1.startedAt).toBe(2000);
    expect(s1.version).toBe(1);
    expect(s1.events.at(-1)?.kind).toBe('start');
  });

  it('decrements life and appends an event', () => {
    const s0 = applyAction(lobby(), { type: 'start' });
    const s1 = applyAction(s0, { type: 'life', seat: 1, delta: -3, actorSeat: 0 });
    expect(s1.players[1].life).toBe(37);
    expect(s1.events.at(-1)).toMatchObject({
      kind: 'life',
      delta: -3,
      targetSeat: 1,
      actorSeat: 0,
    });
  });

  it('commander damage reduces life and tracks per-source', () => {
    const s0 = applyAction(lobby(), { type: 'start' });
    const s1 = applyAction(s0, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 7, actorSeat: 0 });
    expect(s1.players[1].life).toBe(33);
    expect(s1.players[1].commanderDamage[0]).toBe(7);
  });

  it('auto-eliminates at 21 commander damage from one source', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 21, actorSeat: 0 });
    expect(s.players[1].eliminated).toBe(true);
    // 2-player → last-one-standing → finished with seat 0 winning.
    expect(s.status).toBe('finished');
    expect(s.winnerSeat).toBe(0);
  });

  it('auto-eliminates at 0 life', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'life', seat: 2, delta: -40, actorSeat: 1 });
    expect(s.players[2].eliminated).toBe(true);
    expect(s.status).toBe('active'); // two still alive
  });

  it('does not auto-eliminate in lobby', () => {
    const s = applyAction(lobby(), {
      type: 'cmd-dmg',
      seat: 1,
      fromSeat: 0,
      delta: 25,
      actorSeat: 0,
    });
    expect(s.players[1].eliminated).toBe(false);
  });

  it('reset returns players to starting life and clears damage', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, { type: 'life', seat: 1, delta: -20, actorSeat: 0 });
    s = applyAction(s, { type: 'reset' });
    expect(s.status).toBe('lobby');
    expect(s.players[1].life).toBe(40);
    expect(s.players[1].commanderDamage).toEqual({});
  });

  it('reset with an id starts a new game id; without one the id stays', () => {
    const s0 = applyAction(lobby(), { type: 'start' });
    expect(applyAction(s0, { type: 'reset' }).id).toBe(s0.id);
    expect(applyAction(s0, { type: 'reset', id: 'game_next' }).id).toBe('game_next');
  });

  it('settings.startingLife rebases life in lobby', () => {
    const s = applyAction(lobby(), {
      type: 'settings',
      patch: { startingLife: 20 },
    });
    expect(s.startingLife).toBe(20);
    expect(s.players[0].life).toBe(20);
  });

  it('settings.startingLife does NOT rebase life mid-game', () => {
    const started = applyAction(lobby(), { type: 'start' });
    const s = applyAction(started, { type: 'settings', patch: { startingLife: 20 } });
    expect(s.players[0].life).toBe(40);
  });

  it('throws on unknown seat', () => {
    expect(() =>
      applyAction(lobby(), { type: 'life', seat: 99, delta: -1, actorSeat: 0 })
    ).toThrow();
  });

  it('gameToRecord captures players + winner + duration', () => {
    let s = applyAction(lobby(), { type: 'start', ts: 1_000_000 });
    s = applyAction(s, { type: 'life', seat: 1, delta: -40, actorSeat: 0, ts: 2_000_000 });
    const rec = gameToRecord(s, 3_000_000);
    expect(rec.winnerSeat).toBe(0);
    // The clock began at the first life change, not at Start game.
    expect(rec.durationMs).toBe(1_000_000);
    expect(rec.players).toHaveLength(2);
  });

  it('gameToRecord with no startedAt yields zero duration', () => {
    const s = applyAction(lobby(), { type: 'end', winnerSeat: null });
    const rec = gameToRecord(s, 9999);
    expect(rec.durationMs).toBe(0);
    expect(rec.startedAt).toBeNull();
    expect(rec.winnerSeat).toBeNull();
  });

  it('gameToRecord carries coopOutcome and hordeId when the state sets them, and omits them otherwise', () => {
    const s = applyAction(lobby(2, { format: 'horde' }), { type: 'end', winnerSeat: null });
    const withCoop = { ...s, coopOutcome: 'won' as const, hordeId: 'zombies' };
    const rec = gameToRecord(withCoop, 9999);
    expect(rec.coopOutcome).toBe('won');
    expect(rec.hordeId).toBe('zombies');
    expect(rec.winnerSeat).toBeNull();

    const plain = gameToRecord(s, 9999);
    expect(plain.coopOutcome).toBeUndefined();
    expect(plain.hordeId).toBeUndefined();
  });

  it('gameToRecord carries turnOrder when the state sets it, and omits it otherwise', () => {
    const s = applyAction(lobby(), { type: 'end', winnerSeat: null });
    const ccw = { ...s, turnOrder: 'counterclockwise' as const };
    expect(gameToRecord(ccw, 9999).turnOrder).toBe('counterclockwise');
    expect(gameToRecord(s, 9999).turnOrder).toBeUndefined();
  });

  it('update-player carries a seat’s published deck facts, and null clears them', () => {
    let s = lobby(2);
    expect(s.players[1].deckFacts).toBeUndefined();
    const facts = { gameChangers: 2, combos: 1, winTurn: 7 };
    s = applyAction(s, { type: 'update-player', seat: 1, patch: { deckFacts: facts } });
    expect(s.players[1].deckFacts).toEqual(facts);
    expect(s.players[0].deckFacts).toBeUndefined();
    s = applyAction(s, { type: 'update-player', seat: 1, patch: { deckFacts: null } });
    expect(s.players[1].deckFacts).toBeNull();
    // Facts are a lobby read, never part of the finished-game record.
    s = applyAction(s, { type: 'end', winnerSeat: null });
    expect(JSON.stringify(gameToRecord(s, 9999))).not.toContain('deckFacts');
  });

  it('gameToRecord carries the rule toggles and each seat is partner + colorIdentity', () => {
    let s = lobby(2, { commanderDamageEnabled: false, poisonEnabled: true });
    s = applyAction(s, {
      type: 'update-player',
      seat: 1,
      patch: { partner: 'Silas Renn', colorIdentity: ['U', 'B'] },
    });
    s = applyAction(s, { type: 'end', winnerSeat: null });
    const rec = gameToRecord(s, 9999);
    expect(rec.commanderDamageEnabled).toBe(false);
    expect(rec.poisonEnabled).toBe(true);
    expect(rec.players[0].partner).toBeNull();
    expect(rec.players[0].colorIdentity).toEqual([]);
    expect(rec.players[1].partner).toBe('Silas Renn');
    expect(rec.players[1].colorIdentity).toEqual(['U', 'B']);
  });

  it('gameToRecord carries each seat deckVersion, and omits it for a seat without one', () => {
    let s = lobby(2);
    s = applyAction(s, {
      type: 'update-player',
      seat: 0,
      patch: { deckId: 'd1', deckVersion: '99:0a1b2c3d' },
    });
    s = applyAction(s, { type: 'end', winnerSeat: 0 });
    const rec = gameToRecord(s, 9999);
    expect(rec.players[0].deckVersion).toBe('99:0a1b2c3d');
    expect('deckVersion' in rec.players[1]).toBe(false);
  });

  it('end is a no-op when already finished', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, { type: 'end', winnerSeat: 0 });
    const v = s.version;
    const again = applyAction(s, { type: 'end', winnerSeat: 1 });
    expect(again).toBe(s); // identity — short-circuit returns prev
    expect(again.version).toBe(v);
  });

  it('start is a no-op when not in lobby', () => {
    const started = applyAction(lobby(), { type: 'start' });
    const again = applyAction(started, { type: 'start' });
    expect(again).toBe(started);
  });

  it('set-life replaces life and logs set-life event', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, { type: 'set-life', seat: 0, value: 12, actorSeat: 0 });
    expect(s.players[0].life).toBe(12);
    expect(s.events.at(-1)?.kind).toBe('set-life');
  });

  it('set-life throws on unknown seat', () => {
    expect(() =>
      applyAction(lobby(), { type: 'set-life', seat: 99, value: 1, actorSeat: 0 })
    ).toThrow();
  });

  it('poison cannot go below 0', () => {
    const s = applyAction(lobby(), { type: 'poison', seat: 0, delta: -5, actorSeat: 0 });
    expect(s.players[0].poison).toBe(0);
  });

  it('poison throws on unknown seat', () => {
    expect(() =>
      applyAction(lobby(), { type: 'poison', seat: 99, delta: 1, actorSeat: 0 })
    ).toThrow();
  });

  it('cmd-dmg negative delta clamps at 0, and refunds only the damage applied', () => {
    const s0 = applyAction(lobby(), { type: 'start' });
    const startingLife = s0.players[1].life;
    let s = applyAction(s0, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 5, actorSeat: 0 });
    s = applyAction(s, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: -20, actorSeat: 0 });
    expect(s.players[1].commanderDamage[0]).toBe(0);
    // The 15 points the clamp swallowed must not become bonus life.
    expect(s.players[1].life).toBe(startingLife);
  });

  it('records the on-the-play seat, and clears it on reset', () => {
    let s = applyAction(lobby(), { type: 'start' });
    expect(s.startingSeat).toBeNull();

    s = applyAction(s, { type: 'settings', patch: { startingSeat: 1 } });
    expect(s.startingSeat).toBe(1);
    // Not a rules change, so it earns no log row — the tool already writes its
    // own note, and a duplicate "Settings changed" would bury real moments.
    expect(s.events.some((e) => e.kind === 'settings')).toBe(false);

    // A reset is a fresh game at the same table: last game's first player is
    // stale, not inherited.
    s = applyAction(s, { type: 'reset' });
    expect(s.startingSeat).toBeNull();
  });

  it('drops the on-the-play seat when that player leaves', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'settings', patch: { startingSeat: 2 } });

    // Seats are reusable by a later joiner, so a stale seat number would
    // credit "went first" to whoever sits there next.
    s = applyAction(s, { type: 'remove-player', seat: 2 });
    expect(s.startingSeat).toBeNull();
  });

  it('leaves the on-the-play seat alone when a DIFFERENT player leaves', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'settings', patch: { startingSeat: 0 } });

    s = applyAction(s, { type: 'remove-player', seat: 2 });
    expect(s.startingSeat).toBe(0);
  });

  it('reads a legacy state with no startingSeat as null rather than undefined', () => {
    const legacy = applyAction(lobby(), { type: 'start' });
    // Simulate a persisted state written before the field existed.
    delete (legacy as { startingSeat?: number | null }).startingSeat;

    const s = applyAction(legacy, { type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(s.startingSeat).toBeNull();
  });

  it('tracks a partner pair as two independent commanders', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 7, actorSeat: 0 });
    s = applyAction(s, {
      type: 'cmd-dmg',
      seat: 1,
      fromSeat: 0,
      fromPartner: true,
      delta: 4,
      actorSeat: 0,
    });

    expect(s.players[1].commanderDamage[cmdDamageKey(0)]).toBe(7);
    expect(s.players[1].commanderDamage[cmdDamageKey(0, true)]).toBe(4);
    // Both still drain life 1:1 — the split is about the 21 rule, not damage.
    expect(s.players[1].life).toBe(40 - 11);
  });

  it('does NOT kill at 21 combined across a partner pair (rule 903.10a)', () => {
    let s = applyAction(lobby(), { type: 'start' });
    // 11 + 10 = 21 total, but neither commander reached 21 on its own, so
    // nobody dies. This is the false kill the per-seat bucket used to fire.
    s = applyAction(s, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 11, actorSeat: 0 });
    s = applyAction(s, {
      type: 'cmd-dmg',
      seat: 1,
      fromSeat: 0,
      fromPartner: true,
      delta: 10,
      actorSeat: 0,
    });

    expect(s.players[1].eliminated).toBe(false);
    expect(s.status).toBe('active');
  });

  it('kills at 21 from ONE partner even with the other untouched', () => {
    let s = applyAction(lobby(), { type: 'start' });
    s = applyAction(s, {
      type: 'cmd-dmg',
      seat: 1,
      fromSeat: 0,
      fromPartner: true,
      delta: 21,
      actorSeat: 0,
    });

    expect(s.players[1].eliminated).toBe(true);
  });

  it('reads a pre-partner state as the primary commander (no migration)', () => {
    let s = applyAction(lobby(), { type: 'start' });
    // Exactly what a row written before partners existed looks like: a bare
    // seat number as the key, because JSON object keys were always strings.
    s = {
      ...s,
      players: s.players.map((p) => (p.seat === 1 ? { ...p, commanderDamage: { '0': 9 } } : p)),
    };

    s = applyAction(s, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 2, actorSeat: 0 });

    expect(s.players[1].commanderDamage[cmdDamageKey(0)]).toBe(11);
    expect(s.players[1].commanderDamage[cmdDamageKey(0, true)]).toBeUndefined();
  });

  it('cmd-dmg throws on unknown seat', () => {
    expect(() =>
      applyAction(lobby(), { type: 'cmd-dmg', seat: 99, fromSeat: 0, delta: 1, actorSeat: 0 })
    ).toThrow();
  });

  it('eliminate manual and revive cycle (mid-game)', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'eliminate', seat: 1, eliminated: true });
    expect(s.players[1].eliminated).toBe(true);
    expect(s.events.at(-1)?.kind).toBe('eliminate');
    s = applyAction(s, { type: 'eliminate', seat: 1, eliminated: false });
    expect(s.players[1].eliminated).toBe(false);
    expect(s.events.at(-1)?.kind).toBe('revive');
  });

  it('manual eliminate of the second-to-last alive triggers auto-win', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'eliminate', seat: 1, eliminated: true });
    s = applyAction(s, { type: 'eliminate', seat: 2, eliminated: true });
    expect(s.status).toBe('finished');
    expect(s.winnerSeat).toBe(0);
  });

  it('eliminate throws on unknown seat (F23: no phantom no-op event)', () => {
    const s = applyAction(lobby(), { type: 'start' });
    expect(() => applyAction(s, { type: 'eliminate', seat: 99, eliminated: true })).toThrow();
  });

  it('end ignores an eliminated seat as winner (F3: no forged self-win)', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'eliminate', seat: 2, eliminated: true });
    // Eliminated seat 2 tries to declare itself the winner.
    s = applyAction(s, { type: 'end', winnerSeat: 2 });
    expect(s.status).toBe('finished');
    expect(s.winnerSeat).toBeNull();
    expect(s.events.at(-1)).toMatchObject({ kind: 'end', targetSeat: null });
  });

  it('end ignores a nonexistent seat as winner', () => {
    const s = applyAction(applyAction(lobby(), { type: 'start' }), {
      type: 'end',
      winnerSeat: 99,
    });
    expect(s.winnerSeat).toBeNull();
  });

  it('end honors a live seat as winner', () => {
    const s = applyAction(applyAction(lobby(3), { type: 'start' }), {
      type: 'end',
      winnerSeat: 1,
    });
    expect(s.winnerSeat).toBe(1);
  });

  it('add-player inserts and sorts by seat; remove-player drops', () => {
    let s = lobby(2);
    const extra = {
      id: 'u9',
      userId: 'u9',
      seat: 3,
      name: 'late',
      deckId: null,
      deckName: null,
      commander: null,
      partner: null,
      colorIdentity: [],
      panelColorKey: null,
      life: 40,
      poison: 0,
      commanderDamage: {},
      eliminated: false,
      isHost: false,
      connected: true,
    };
    s = applyAction(s, { type: 'add-player', player: extra });
    expect(s.players.map((p) => p.seat)).toEqual([0, 1, 3]);
    expect(s.events.at(-1)?.kind).toBe('join');

    s = applyAction(s, { type: 'remove-player', seat: 3 });
    expect(s.players).toHaveLength(2);
    expect(s.events.at(-1)?.kind).toBe('leave');
  });

  it('add-player throws on a taken seat', () => {
    const player = {
      id: 'x',
      userId: 'x',
      seat: 0,
      name: 'x',
      deckId: null,
      deckName: null,
      commander: null,
      partner: null,
      colorIdentity: [],
      panelColorKey: null,
      life: 40,
      poison: 0,
      commanderDamage: {},
      eliminated: false,
      isHost: false,
      connected: true,
    };
    expect(() => applyAction(lobby(), { type: 'add-player', player })).toThrow();
  });

  it('remove-player throws on unknown seat', () => {
    expect(() => applyAction(lobby(), { type: 'remove-player', seat: 9 })).toThrow();
  });

  it('update-player patches profile fields', () => {
    const s = applyAction(lobby(), {
      type: 'update-player',
      seat: 0,
      patch: { name: 'Renamed', deckName: 'D' },
    });
    expect(s.players[0].name).toBe('Renamed');
    expect(s.players[0].deckName).toBe('D');
  });

  it('update-player throws on unknown seat', () => {
    expect(() =>
      applyAction(lobby(), { type: 'update-player', seat: 9, patch: { name: 'x' } })
    ).toThrow();
  });

  it('note appends to event log without changing players', () => {
    const before = lobby();
    const s = applyAction(before, { type: 'note', actorSeat: 0, message: 'hello' });
    expect(s.players).toEqual(before.players);
    expect(s.events.at(-1)).toMatchObject({ kind: 'note', message: 'hello' });
  });

  it('settings without startingLife leaves life alone', () => {
    const s = applyAction(lobby(), { type: 'settings', patch: { poisonEnabled: true } });
    expect(s.poisonEnabled).toBe(true);
    expect(s.players[0].life).toBe(40);
  });

  it('event log is bounded to MAX_EVENTS', () => {
    let s = applyAction(lobby(), { type: 'start' });
    for (let i = 0; i < 600; i++) {
      s = applyAction(s, { type: 'note', actorSeat: null, message: `n${i}` });
    }
    expect(s.events.length).toBeLessThanOrEqual(500);
    // Newest events should be retained
    expect(s.events.at(-1)?.message).toBe('n599');
  });

  it('auto-win seat-0 wins when all opponents draw to 0', () => {
    // 3p game; eliminate both opponents simultaneously via lethal damage and
    // verify last-one-standing wins.
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'life', seat: 1, delta: -40, actorSeat: 0 });
    expect(s.status).toBe('active');
    s = applyAction(s, { type: 'life', seat: 2, delta: -40, actorSeat: 0 });
    expect(s.status).toBe('finished');
    expect(s.winnerSeat).toBe(0);
  });
});

describe('pass-turn', () => {
  it('from null starts at the first non-eliminated seat', () => {
    const s0 = applyAction(lobby(3), { type: 'start' });
    expect(s0.activeSeat).toBeNull();
    const s1 = applyAction(s0, { type: 'pass-turn', actorSeat: null, ts: 2000 });
    expect(s1.activeSeat).toBe(0); // seat 0 is the lowest seat
    expect(s1.events.at(-1)?.kind).toBe('turn');
    expect(s1.events.at(-1)?.targetSeat).toBe(0);
  });

  it('advances to the next seat in order', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // → seat 0
    s = applyAction(s, { type: 'pass-turn', actorSeat: 0 }); // → seat 1
    expect(s.activeSeat).toBe(1);
    s = applyAction(s, { type: 'pass-turn', actorSeat: 1 }); // → seat 2
    expect(s.activeSeat).toBe(2);
  });

  it('wraps from last seat back to first', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    // Start at seat 2 manually by passing turn twice.
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // seat 0
    s = applyAction(s, { type: 'pass-turn', actorSeat: 0 }); // seat 1
    s = applyAction(s, { type: 'pass-turn', actorSeat: 1 }); // seat 2
    s = applyAction(s, { type: 'pass-turn', actorSeat: 2 }); // wraps → seat 0
    expect(s.activeSeat).toBe(0);
  });

  it('skips eliminated seats', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // → seat 0
    s = applyAction(s, { type: 'pass-turn', actorSeat: 0 }); // → seat 1
    // Eliminate seat 2 — next pass should skip it and wrap to seat 0.
    s = applyAction(s, { type: 'life', seat: 2, delta: -40, actorSeat: 0 });
    expect(s.players[2].eliminated).toBe(true);
    s = applyAction(s, { type: 'pass-turn', actorSeat: 1 }); // seat 2 is out → seat 0
    expect(s.activeSeat).toBe(0);
  });

  it('toSeat sets the marker directly ("start turn here" on any live seat)', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    // From null, a targeted move lands on the target, not the lowest seat.
    s = applyAction(s, { type: 'pass-turn', actorSeat: 2, toSeat: 2 });
    expect(s.activeSeat).toBe(2);
    expect(s.events.at(-1)?.targetSeat).toBe(2);
    // From a live marker, a targeted move also lands on the target.
    s = applyAction(s, { type: 'pass-turn', actorSeat: 1, toSeat: 1 });
    expect(s.activeSeat).toBe(1);
  });

  it('toSeat falls back to advance when the target is eliminated or unknown', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // → seat 0
    s = applyAction(s, { type: 'life', seat: 2, delta: -40, actorSeat: 0 });
    expect(s.players[2].eliminated).toBe(true);
    // Targeting the eliminated seat 2 falls back to advancing 0 → 1.
    s = applyAction(s, { type: 'pass-turn', actorSeat: 0, toSeat: 2 });
    expect(s.activeSeat).toBe(1);
    // Targeting a nonexistent seat also falls back to the advance.
    s = applyAction(s, { type: 'pass-turn', actorSeat: 1, toSeat: 9 });
    expect(s.activeSeat).toBe(0);
  });

  it('returns null activeSeat when all players are eliminated', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    // Eliminate both players manually (bypasses auto-win by using eliminate directly).
    // We need to test the helper in isolation; in practice the game ends when the last
    // player falls. Use the internal scenario where we force both eliminated.
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // → seat 0
    // Eliminate seat 0 directly — in a 2-player game seat 1 auto-wins, so we test
    // with a pre-built state that has both eliminated.
    const allElim: GameState = {
      ...s,
      players: s.players.map((p) => ({ ...p, eliminated: true })),
      status: 'finished',
    };
    // pass-turn on an all-eliminated state: activeSeat should become null.
    const res = applyAction(allElim, { type: 'pass-turn', actorSeat: null });
    expect(res.activeSeat).toBeNull();
  });

  it('reset clears activeSeat', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'pass-turn', actorSeat: null }); // activeSeat = 0
    s = applyAction(s, { type: 'reset' });
    expect(s.activeSeat).toBeNull();
    expect(s.status).toBe('lobby');
  });

  it('legacy state missing activeSeat defaults to null and passes turn correctly', () => {
    const base = lobby(3);
    // Simulate a legacy persisted state by removing activeSeat and designations.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const legacy: GameState = { ...base } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (legacy as any).activeSeat;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (legacy as any).designations;
    const started = applyAction(legacy, { type: 'start' });
    expect(started.activeSeat).toBeNull(); // legacy tolerance
    expect(started.designations).toEqual({ monarch: null, initiative: null });
    const passed = applyAction(started, { type: 'pass-turn', actorSeat: null });
    expect(passed.activeSeat).toBe(0);
  });
});

describe('phase', () => {
  it('is absent until set', () => {
    const s = applyAction(lobby(2), { type: 'start' });
    expect(s.phase).toBeUndefined();
  });

  it('sets the phase verbatim and pushes a phase event', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'phase', phase: 'combat', actorSeat: 0, ts: 2000 });
    expect(s.phase).toBe('combat');
    expect(s.events.at(-1)).toMatchObject({
      kind: 'phase',
      actorSeat: 0,
      targetSeat: null,
      message: 'combat',
    });
  });

  it('allows jumping to any phase — no order validation', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'phase', phase: 'end', actorSeat: 0 });
    expect(s.phase).toBe('end');
    // A table correcting itself: jump backward is allowed too.
    s = applyAction(s, { type: 'phase', phase: 'main1', actorSeat: 1 });
    expect(s.phase).toBe('main1');
  });

  it('pass-turn resets an already-running clock to beginning', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'phase', phase: 'combat', actorSeat: 0 });
    s = applyAction(s, { type: 'pass-turn', actorSeat: 0 });
    expect(s.phase).toBe('beginning');
  });

  it('pass-turn leaves an unstarted clock absent', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    expect(s.phase).toBeUndefined();
    s = applyAction(s, { type: 'pass-turn', actorSeat: null });
    expect(s.phase).toBeUndefined();
  });
});

describe('clock', () => {
  it('is never paused before any clock event, including legacy states', () => {
    const s = applyAction(lobby(2), { type: 'start' });
    expect(isClockPaused(s)).toBe(false);
    // A row with no `events` field at all reads through the same fold.
    expect(isClockPaused({ ...s, events: [] })).toBe(false);
  });

  it('pauses and resumes, pushing one event per tap', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'clock-start', ts: 1500 });
    s = applyAction(s, { type: 'clock', paused: true, actorSeat: null, ts: 2000 });
    expect(isClockPaused(s)).toBe(true);
    expect(s.events.at(-1)).toMatchObject({
      kind: 'clock',
      paused: true,
      actorSeat: null,
      targetSeat: null,
    });
    s = applyAction(s, { type: 'clock', paused: false, actorSeat: null, ts: 3000 });
    expect(isClockPaused(s)).toBe(false);
    expect(s.events.at(-1)).toMatchObject({ kind: 'clock', paused: false });
  });

  it('is a no-op when the requested state already holds — no duplicate event, no version bump', () => {
    let s = applyAction(lobby(2), { type: 'start' });
    s = applyAction(s, { type: 'clock-start', ts: 1500 });
    s = applyAction(s, { type: 'clock', paused: true, actorSeat: null });
    const beforeVersion = s.version;
    const beforeEvents = s.events.length;
    const same = applyAction(s, { type: 'clock', paused: true, actorSeat: null });
    expect(same).toBe(s);
    expect(same.version).toBe(beforeVersion);
    expect(same.events.length).toBe(beforeEvents);
  });

  it('is a no-op in the lobby and once the game has finished', () => {
    const lobbyState = lobby(2);
    expect(applyAction(lobbyState, { type: 'clock', paused: true, actorSeat: null })).toBe(
      lobbyState
    );
    let s = applyAction(lobbyState, { type: 'start' });
    s = applyAction(s, { type: 'end', winnerSeat: null });
    expect(applyAction(s, { type: 'clock', paused: true, actorSeat: null })).toBe(s);
  });
});

describe('set-ready', () => {
  it("flips only the actor's own seat and announces it as a system note", () => {
    const s = applyAction(lobby(3), { type: 'set-ready', actorSeat: 1, ready: true, ts: 2000 });
    expect(s.players.map((p) => p.ready === true)).toEqual([false, true, false]);
    const ev = s.events[s.events.length - 1];
    expect(ev.kind).toBe('note');
    // actorSeat null = a system line, not something P1 typed.
    expect(ev.actorSeat).toBeNull();
    expect(ev.targetSeat).toBe(1);
    expect(ev.message).toBe('P1 is ready');
  });

  it('un-readies and says so', () => {
    let s = applyAction(lobby(2), { type: 'set-ready', actorSeat: 0, ready: true });
    s = applyAction(s, { type: 'set-ready', actorSeat: 0, ready: false });
    expect(s.players[0].ready).toBe(false);
    expect(s.events[s.events.length - 1].message).toBe('P0 is not ready');
  });

  it('is a no-op when the flag already reads that way — no duplicate log rows', () => {
    const s = applyAction(lobby(2), { type: 'set-ready', actorSeat: 0, ready: true });
    expect(applyAction(s, { type: 'set-ready', actorSeat: 0, ready: true })).toBe(s);
    // Legacy rows read `undefined`, which must mean the same as `false`.
    const legacy = lobby(2);
    expect(legacy.players[0].ready).toBeUndefined();
    expect(applyAction(legacy, { type: 'set-ready', actorSeat: 0, ready: false })).toBe(legacy);
  });

  it('throws on an unknown seat', () => {
    expect(() => applyAction(lobby(2), { type: 'set-ready', actorSeat: 7, ready: true })).toThrow();
  });

  it('clears on start and on reset', () => {
    let s = applyAction(lobby(2), { type: 'set-ready', actorSeat: 0, ready: true });
    s = applyAction(s, { type: 'start' });
    expect(s.players.every((p) => p.ready === false)).toBe(true);
    s = applyAction(s, { type: 'set-ready', actorSeat: 1, ready: true });
    s = applyAction(s, { type: 'reset' });
    expect(s.players.every((p) => p.ready === false)).toBe(true);
  });
});

describe('set-designation', () => {
  it('claims monarch — single holder', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 1, actorSeat: 1 });
    expect(s.designations.monarch).toBe(1);
    expect(s.events.at(-1)?.kind).toBe('designation');
    expect(s.events.at(-1)?.targetSeat).toBe(1);
    expect(s.events.at(-1)?.message).toBe('monarch');
  });

  it('transfers monarch from previous holder', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 0, actorSeat: 0 });
    expect(s.designations.monarch).toBe(0);
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 2, actorSeat: 2 });
    expect(s.designations.monarch).toBe(2); // transferred; seat 0 no longer holds it
  });

  it('claims initiative independently of monarch', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 0, actorSeat: 0 });
    s = applyAction(s, {
      type: 'set-designation',
      designation: 'initiative',
      seat: 1,
      actorSeat: 1,
    });
    expect(s.designations.monarch).toBe(0);
    expect(s.designations.initiative).toBe(1);
  });

  it('explicitly clears a designation with seat: null', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 0, actorSeat: 0 });
    s = applyAction(s, {
      type: 'set-designation',
      designation: 'monarch',
      seat: null,
      actorSeat: 0,
    });
    expect(s.designations.monarch).toBeNull();
    // Event should record the clear: targetSeat = null, fromSeat = previous holder.
    const ev = s.events.at(-1)!;
    expect(ev.kind).toBe('designation');
    expect(ev.targetSeat).toBeNull();
    expect(ev.fromSeat).toBe(0);
  });

  it('throws when target seat does not exist', () => {
    const s = applyAction(lobby(3), { type: 'start' });
    expect(() =>
      applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 99, actorSeat: 0 })
    ).toThrow();
  });

  it('reset clears all designations', () => {
    let s = applyAction(lobby(3), { type: 'start' });
    s = applyAction(s, { type: 'set-designation', designation: 'monarch', seat: 0, actorSeat: 0 });
    s = applyAction(s, {
      type: 'set-designation',
      designation: 'initiative',
      seat: 1,
      actorSeat: 1,
    });
    s = applyAction(s, { type: 'reset' });
    expect(s.designations.monarch).toBeNull();
    expect(s.designations.initiative).toBeNull();
  });

  it('legacy state missing designations tolerates set-designation', () => {
    const base = lobby(2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const legacy: GameState = { ...base } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (legacy as any).designations;
    const s = applyAction(legacy, {
      type: 'set-designation',
      designation: 'monarch',
      seat: 0,
      actorSeat: 0,
    });
    expect(s.designations.monarch).toBe(0);
    expect(s.designations.initiative).toBeNull();
  });
});

function ev(kind: GameEvent['kind'], overrides: Partial<GameEvent> = {}): GameEvent {
  return {
    id: `evt_${Math.random().toString(36).slice(2)}`,
    ts: 0,
    kind,
    actorSeat: null,
    targetSeat: null,
    ...overrides,
  };
}

describe('selectNotableEvents', () => {
  it('keeps only eliminate/end/designation, dropping every other kind', () => {
    const events: GameEvent[] = [
      ev('join'),
      ev('eliminate'),
      ev('life'),
      ev('note', { message: 'gg' }),
      ev('end'),
      ev('leave'),
      ev('designation'),
      ev('turn'),
      ev('set-life'),
      ev('poison'),
      ev('cmd-dmg'),
      ev('revive'),
      ev('start'),
      ev('reset'),
      ev('settings'),
    ];
    expect(selectNotableEvents(events).map((e) => e.kind)).toEqual([
      'eliminate',
      'end',
      'designation',
    ]);
  });

  it('never includes a note event, even one carrying free player-typed text', () => {
    // HARD PRIVACY BINDING: 'note' is player-typed free text (see GameTools'
    // announce()) with no consent from whoever it names — it must never reach
    // a shareable payload. This is the whitelist-exclusion test for that.
    const events: GameEvent[] = [
      ev('note', { actorSeat: 0, message: 'Player B rage-quit' }),
      ev('eliminate', { targetSeat: 1 }),
    ];
    const out = selectNotableEvents(events);
    expect(out.some((e) => e.kind === 'note')).toBe(false);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('eliminate');
  });

  it('preserves chronological input order', () => {
    const events: GameEvent[] = [
      ev('designation', { ts: 1 }),
      ev('eliminate', { ts: 2 }),
      ev('end', { ts: 3 }),
    ];
    expect(selectNotableEvents(events).map((e) => e.ts)).toEqual([1, 2, 3]);
  });

  it('caps at 20, keeping the most recent 20 when more qualify', () => {
    const events: GameEvent[] = Array.from({ length: 25 }, (_, i) =>
      ev('eliminate', { ts: i, targetSeat: i })
    );
    const out = selectNotableEvents(events);
    expect(out).toHaveLength(20);
    expect(out.map((e) => e.targetSeat)).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
  });

  it('returns [] for empty input', () => {
    expect(selectNotableEvents([])).toEqual([]);
  });

  it('returns [] when none of the input events are notable', () => {
    const events: GameEvent[] = [ev('start'), ev('join'), ev('life'), ev('note')];
    expect(selectNotableEvents(events)).toEqual([]);
  });
});

// ── Free-form counters ─────────────────────────────────────────────────────

describe('free-form counters', () => {
  function active(players = 2) {
    return applyAction(lobby(players), { type: 'start' });
  }

  it('springs a seat counter into existence on first use', () => {
    const s = applyAction(active(), {
      type: 'counter',
      seat: 0,
      name: 'Energy',
      delta: 3,
      actorSeat: 0,
    });
    expect(seatCounters(s.players[0])).toEqual({ Energy: 3 });
    // Only the acting seat gets it — a counter is not a table-wide schema.
    expect(seatCounters(s.players[1])).toEqual({});
  });

  it('creates at zero with a zero delta, so "add counter" needs no second action', () => {
    const s = applyAction(active(), {
      type: 'counter',
      seat: 0,
      name: 'Rad',
      delta: 0,
      actorSeat: 0,
    });
    expect(seatCounters(s.players[0])).toEqual({ Rad: 0 });
  });

  it('accumulates and clamps at zero rather than going negative', () => {
    let s = active();
    for (const delta of [2, 2, -10]) {
      s = applyAction(s, { type: 'counter', seat: 0, name: 'Energy', delta, actorSeat: 0 });
    }
    expect(seatCounters(s.players[0]).Energy).toBe(0);
  });

  it('keys a table counter separately from an identically named seat counter', () => {
    let s = applyAction(active(), {
      type: 'counter',
      seat: null,
      name: 'Storm',
      delta: 4,
      actorSeat: 0,
    });
    s = applyAction(s, { type: 'counter', seat: 0, name: 'Storm', delta: 1, actorSeat: 0 });
    expect(tableCounters(s)).toEqual({ Storm: 4 });
    expect(seatCounters(s.players[0])).toEqual({ Storm: 1 });
  });

  it('normalizes the name so whitespace variants are one counter, not two', () => {
    let s = applyAction(active(), {
      type: 'counter',
      seat: 0,
      name: '  Rad  counters ',
      delta: 1,
      actorSeat: 0,
    });
    s = applyAction(s, { type: 'counter', seat: 0, name: 'Rad counters', delta: 1, actorSeat: 0 });
    expect(seatCounters(s.players[0])).toEqual({ 'Rad counters': 2 });
  });

  it('rejects an empty or whitespace-only name instead of keying on ""', () => {
    expect(() => normalizeCounterName('   ')).toThrow();
    expect(() =>
      applyAction(active(), { type: 'counter', seat: 0, name: '', delta: 1, actorSeat: 0 })
    ).toThrow();
  });

  it('truncates an over-long name to the cap', () => {
    const name = normalizeCounterName('x'.repeat(MAX_COUNTER_NAME_LENGTH + 40));
    expect(name).toHaveLength(MAX_COUNTER_NAME_LENGTH);
  });

  it('caps the number of counters per scope but still allows adjusting existing ones', () => {
    let s = active();
    for (let i = 0; i < MAX_COUNTERS_PER_SCOPE; i++) {
      s = applyAction(s, { type: 'counter', seat: 0, name: `C${i}`, delta: 1, actorSeat: 0 });
    }
    expect(() =>
      applyAction(s, { type: 'counter', seat: 0, name: 'one-too-many', delta: 1, actorSeat: 0 })
    ).toThrow(/maximum/i);
    // The cap is on distinct counters, not on using them.
    const bumped = applyAction(s, { type: 'counter', seat: 0, name: 'C0', delta: 5, actorSeat: 0 });
    expect(seatCounters(bumped.players[0]).C0).toBe(6);
  });

  it('remove deletes the counter outright, distinct from decrementing to zero', () => {
    let s = applyAction(active(), {
      type: 'counter',
      seat: 0,
      name: 'Energy',
      delta: 2,
      actorSeat: 0,
    });
    s = applyAction(s, { type: 'counter', seat: 0, name: 'Energy', delta: -2, actorSeat: 0 });
    expect(seatCounters(s.players[0])).toEqual({ Energy: 0 });
    s = applyAction(s, { type: 'counter-remove', seat: 0, name: 'Energy', actorSeat: 0 });
    expect(seatCounters(s.players[0])).toEqual({});
  });

  it('removing a counter that was never there is a no-op, not a throw', () => {
    const s = applyAction(active(), {
      type: 'counter-remove',
      seat: 0,
      name: 'Nope',
      actorSeat: 0,
    });
    expect(seatCounters(s.players[0])).toEqual({});
  });

  it('throws for an unknown seat', () => {
    expect(() =>
      applyAction(active(), { type: 'counter', seat: 9, name: 'Energy', delta: 1, actorSeat: 0 })
    ).toThrow(/No player at seat 9/);
  });

  it('never causes a loss, even for a counter a user names "poison"', () => {
    let s = applyAction(lobby(2, { poisonEnabled: true }), { type: 'start' });
    s = applyAction(s, { type: 'counter', seat: 0, name: 'poison', delta: 50, actorSeat: 0 });
    expect(s.players[0].eliminated).toBe(false);
    expect(s.status).toBe('active');
  });

  it('logs a counter event carrying the normalized name and delta', () => {
    const s = applyAction(active(), {
      type: 'counter',
      seat: 1,
      name: ' Experience ',
      delta: 2,
      actorSeat: 0,
    });
    const last = s.events[s.events.length - 1];
    expect(last.kind).toBe('counter');
    expect(last.message).toBe('Experience');
    expect(last.delta).toBe(2);
    expect(last.targetSeat).toBe(1);
  });

  it('reset clears seat and table counters along with poison', () => {
    let s = active();
    s = applyAction(s, { type: 'counter', seat: 0, name: 'Energy', delta: 5, actorSeat: 0 });
    s = applyAction(s, { type: 'counter', seat: null, name: 'Storm', delta: 5, actorSeat: 0 });
    s = applyAction(s, { type: 'reset' });
    expect(seatCounters(s.players[0])).toEqual({});
    expect(tableCounters(s)).toEqual({});
  });

  it('reads a legacy state with no counters fields as empty and writes into it', () => {
    // A row persisted before this feature: neither field exists on the JSON.
    const legacy = active();
    const stripped: GameState = {
      ...legacy,
      tableCounters: undefined,
      players: legacy.players.map((p) => {
        const { counters: _drop, ...rest } = p;
        return rest as GamePlayer;
      }),
    };
    expect(seatCounters(stripped.players[0])).toEqual({});
    expect(tableCounters(stripped)).toEqual({});
    const s = applyAction(stripped, {
      type: 'counter',
      seat: 0,
      name: 'Energy',
      delta: 1,
      actorSeat: 0,
    });
    expect(seatCounters(s.players[0])).toEqual({ Energy: 1 });
  });
});

describe('undoOf — the log knows what an Undo took back', () => {
  it('flags the events after the anchor as undone and the compensating event as undo', () => {
    let g = applyAction(lobby(), { type: 'start' });
    const anchor = g.events[g.events.length - 1].id;
    g = applyAction(g, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    g = applyAction(g, { type: 'life', seat: 0, delta: -2, actorSeat: 0 });
    g = applyAction(g, { type: 'set-life', seat: 0, value: 40, actorSeat: 0, undoOf: anchor });
    expect(g.players[0].life).toBe(40);
    const tail = g.events.slice(-3);
    expect(tail.map((e) => e.kind)).toEqual(['life', 'life', 'set-life']);
    expect(tail[0].undone).toBe(true);
    expect(tail[1].undone).toBe(true);
    expect(tail[2].undo).toBe(true);
    expect(tail[2].undone).toBeUndefined();
    // the anchor itself and everything before it stand
    expect(g.events.find((e) => e.id === anchor)?.undone).toBeUndefined();
  });

  it('a second compensating action of the same Undo keeps the first one marked undo, not undone', () => {
    let g = applyAction(lobby(), { type: 'start' });
    const anchor = g.events[g.events.length - 1].id;
    g = applyAction(g, { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 4, actorSeat: 0 });
    g = applyAction(g, {
      type: 'cmd-dmg',
      seat: 1,
      fromSeat: 0,
      delta: -4,
      actorSeat: 1,
      undoOf: anchor,
    });
    g = applyAction(g, { type: 'set-life', seat: 1, value: 40, actorSeat: 1, undoOf: anchor });
    const marks = g.events.slice(-3).map((e) => [e.kind, !!e.undone, !!e.undo]);
    expect(marks).toEqual([
      ['cmd-dmg', true, false],
      ['cmd-dmg', false, true],
      ['set-life', false, true],
    ]);
  });

  it('an anchor the bounded log no longer holds voids nothing but the compensating event', () => {
    let g = applyAction(lobby(), { type: 'start' });
    g = applyAction(g, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    g = applyAction(g, { type: 'set-life', seat: 0, value: 40, actorSeat: 0, undoOf: 'evt_gone' });
    expect(g.events.slice(-2).map((e) => !!e.undone)).toEqual([false, false]);
    expect(g.events[g.events.length - 1].undo).toBe(true);
  });

  it('actions without undoOf leave the log untouched, and notable events drop undone ones', () => {
    let g = applyAction(lobby(), { type: 'start' });
    g = applyAction(g, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    expect(g.events.some((e) => e.undo || e.undone)).toBe(false);
    const anchor = g.events[g.events.length - 1].id;
    g = applyAction(g, { type: 'eliminate', seat: 1, eliminated: true });
    g = applyAction(g, { type: 'eliminate', seat: 1, eliminated: false, undoOf: anchor });
    expect(selectNotableEvents(g.events).map((e) => e.kind)).not.toContain('eliminate');
  });
});

describe('turn order', () => {
  it('is unset by default (reads as clockwise wherever consumed) and is settable, with no rules-log row', () => {
    const before = lobby();
    expect(before.turnOrder).toBeUndefined();
    const after = applyAction(before, {
      type: 'settings',
      patch: { turnOrder: 'counterclockwise' },
    });
    expect(after.turnOrder).toBe('counterclockwise');
    // Presentation, like layout/tapOrientation — not a rules change.
    expect(after.events.filter((e) => e.kind === 'settings')).toHaveLength(0);
  });

  it('a legacy state with no turnOrder field keeps working through the reducer', () => {
    const legacy = { ...lobby(), turnOrder: undefined } as unknown as GameState;
    expect(() => applyAction(legacy, { type: 'start' })).not.toThrow();
  });
});

describe('mulligan type', () => {
  it('defaults to commander, the variant legacy tables already played', () => {
    expect(lobby().mulliganType).toBe('commander');
    // A state persisted before the field existed reads as the same default.
    const legacy = { ...lobby(), mulliganType: undefined } as unknown as GameState;
    expect(applyAction(legacy, { type: 'start' }).mulliganType).toBe('commander');
  });

  it('owes the bottom a different count per variant', () => {
    // Commander: the first mulligan is free, then one per mulligan after it.
    expect([0, 1, 2, 3].map((n) => cardsToBottom('commander', n))).toEqual([0, 0, 1, 2]);
    // London: one per mulligan, from the first.
    expect([0, 1, 2, 3].map((n) => cardsToBottom('london', n))).toEqual([0, 1, 2, 3]);
    // Free: never anything owed.
    expect([0, 1, 2, 3].map((n) => cardsToBottom('free', n))).toEqual([0, 0, 0, 0]);
  });

  it('is a rules setting, so changing it logs an event', () => {
    const before = lobby();
    const after = applyAction(before, { type: 'settings', patch: { mulliganType: 'london' } });
    expect(after.mulliganType).toBe('london');
    expect(after.events.filter((e) => e.kind === 'settings')).toHaveLength(1);
  });
});

describe('turn timer', () => {
  it('is off by default and flips through settings', () => {
    const before = lobby();
    expect(before.turnTimerEnabled).toBe(false);
    expect(
      applyAction(before, { type: 'settings', patch: { turnTimerEnabled: true } }).turnTimerEnabled
    ).toBe(true);
  });
});

describe('reseat', () => {
  it('reorders seats to the given order and clears the stale on-the-play mark', () => {
    const before = applyAction(lobby(3), { type: 'settings', patch: { startingSeat: 2 } });
    const after = applyAction(before, { type: 'reseat', order: ['u2', 'u0', 'u1'] });
    expect(after.players.map((p) => [p.id, p.seat])).toEqual([
      ['u2', 0],
      ['u0', 1],
      ['u1', 2],
    ]);
    expect(after.startingSeat).toBeNull();
    expect(after.events.some((e) => e.message === 'Seats shuffled')).toBe(true);
  });

  it('refuses an order that is not a permutation of the seated players', () => {
    const before = lobby(3);
    for (const order of [
      ['u0', 'u1'],
      ['u0', 'u1', 'u1'],
      ['u0', 'u1', 'ghost'],
    ]) {
      expect(applyAction(before, { type: 'reseat', order })).toBe(before);
    }
  });

  it('refuses once the game is active, since seat numbers key live game state', () => {
    const active = applyAction(lobby(3), { type: 'start' });
    expect(applyAction(active, { type: 'reseat', order: ['u2', 'u1', 'u0'] })).toBe(active);
  });
});

describe('watching and voice', () => {
  it('starts private: a new table is seats only, with nowhere to talk', () => {
    const s = lobby();
    expect(s.visibility).toBe('private');
    expect(s.voiceUrl).toBe(null);
  });

  it('reads a game persisted before either field as private, not public', () => {
    const legacy = lobby() as Partial<GameState>;
    delete legacy.visibility;
    delete legacy.voiceUrl;
    const s = applyAction(legacy as GameState, { type: 'note', message: 'hi', actorSeat: 0 });
    expect(s.visibility).toBe('private');
    expect(s.voiceUrl).toBe(null);
  });

  it('reads a game persisted with the old spectatorsAllowed flag set, as public', () => {
    const legacy = lobby() as Partial<GameState> & { spectatorsAllowed?: boolean };
    delete legacy.visibility;
    legacy.spectatorsAllowed = true;
    const s = applyAction(legacy as GameState, { type: 'note', message: 'hi', actorSeat: 0 });
    expect(s.visibility).toBe('public');
  });

  it('opens and closes watching through settings', () => {
    const open = applyAction(lobby(), {
      type: 'settings',
      patch: { visibility: 'public' },
    });
    expect(open.visibility).toBe('public');
    const shut = applyAction(open, { type: 'settings', patch: { visibility: 'private' } });
    expect(shut.visibility).toBe('private');
  });

  it('accepts a friends-only visibility, distinct from public and private', () => {
    const friends = applyAction(lobby(), {
      type: 'settings',
      patch: { visibility: 'friends' },
    });
    expect(friends.visibility).toBe('friends');
  });

  it('tells the table when watching is opened, because the table has a right to know', () => {
    const before = lobby().events.length;
    const open = applyAction(lobby(), {
      type: 'settings',
      patch: { visibility: 'public' },
    });
    expect(open.events.length).toBe(before + 1);
    expect(open.events.at(-1)?.kind).toBe('settings');
  });

  it('carries a voice link, and clears it, without announcing either', () => {
    const withUrl = applyAction(lobby(), {
      type: 'settings',
      patch: { voiceUrl: 'https://discord.gg/example' },
    });
    expect(withUrl.voiceUrl).toBe('https://discord.gg/example');
    expect(withUrl.events.length).toBe(lobby().events.length);
    const cleared = applyAction(withUrl, { type: 'settings', patch: { voiceUrl: null } });
    expect(cleared.voiceUrl).toBe(null);
  });
});

describe('table name', () => {
  it('starts unnamed', () => {
    expect(lobby().name).toBe('');
  });

  it('takes a name at creation', () => {
    const s = lobby(2, { name: 'Bracket 3 chill' });
    expect(s.name).toBe('Bracket 3 chill');
  });

  it('reads a game persisted before the field as unnamed', () => {
    const legacy = lobby() as Partial<GameState>;
    delete legacy.name;
    const s = applyAction(legacy as GameState, { type: 'note', message: 'hi', actorSeat: 0 });
    expect(s.name).toBe('');
  });

  it('renames through settings, without announcing it', () => {
    const before = lobby().events.length;
    const renamed = applyAction(lobby(), {
      type: 'settings',
      patch: { name: 'Table Two' },
    });
    expect(renamed.name).toBe('Table Two');
    expect(renamed.events.length).toBe(before);
  });
});

function hordeSettings(overrides: Partial<HordeSettings> = {}): HordeSettings {
  return {
    survivors: 2,
    life: 50,
    librarySize: 65,
    setupTurns: 3,
    reveal: { kind: 'until-nontoken' },
    bossTicks: [0.5, 1],
    safeZone: 'reduced',
    ...overrides,
  };
}

function hordeLobby(players = 2) {
  return lobby(players, { format: 'horde' });
}

// E430: when the host leaves, the table passes on instead of ending.
describe('host handover', () => {
  const guest = (seat: number) =>
    makePlayer({ id: `g${seat}`, userId: null, seat, name: `G${seat}`, startingLife: 40 });

  it('nextHostSeat: the next seat after the host, wrapping round', () => {
    expect(nextHostSeat(lobby(3))).toBe(1);
    const hostInSeat2 = { ...lobby(4), hostUserId: 'u2' };
    expect(nextHostSeat(hostInSeat2)).toBe(3);
    const hostLast = { ...lobby(3), hostUserId: 'u2' };
    expect(nextHostSeat(hostLast)).toBe(0);
  });

  it('nextHostSeat skips guests and seats no longer at the table', () => {
    let s = lobby(4);
    s = { ...s, players: [s.players[0], guest(1), ...s.players.slice(2)] };
    s = applyAction(s, { type: 'update-player', seat: 2, patch: { connected: false } });
    expect(nextHostSeat(s)).toBe(3);
  });

  it('nextHostSeat is null when nobody with an account is left', () => {
    const s = lobby(1);
    expect(nextHostSeat(s)).toBeNull();
    const withGuest = { ...s, players: [s.players[0], guest(1)] };
    expect(nextHostSeat(withGuest)).toBeNull();
  });

  it('transfer-host moves the host id and the seat flags, and logs it by name', () => {
    const s = applyAction(lobby(3), { type: 'transfer-host', seat: 2, ts: 5000 });
    expect(s.hostUserId).toBe('u2');
    expect(s.players.map((p) => p.isHost)).toEqual([false, false, true]);
    expect(s.events.at(-1)).toMatchObject({
      kind: 'settings',
      targetSeat: 2,
      message: 'P2 is the host now',
      ts: 5000,
    });
  });

  it('transfer-host refuses a guest seat', () => {
    const s = lobby(2);
    const withGuest = { ...s, players: [s.players[0], guest(1)] };
    expect(() => applyAction(withGuest, { type: 'transfer-host', seat: 1 })).toThrow(
      "A guest seat can't host."
    );
  });

  it('a started game keeps going after a handover', () => {
    let s = applyAction(lobby(2), { type: 'start', ts: 2000 });
    s = applyAction(s, { type: 'transfer-host', seat: 1 });
    expect(s.status).toBe('active');
    expect(s.hostUserId).toBe('u1');
  });
});

/** A horde game past the lobby: `horde-setup` then `start`. */
function startedHorde(players = 2, settingsOverrides: Partial<HordeSettings> = {}): GameState {
  const s0 = hordeLobby(players);
  const s1 = applyAction(s0, {
    type: 'horde-setup',
    hordeId: 'h1',
    level: 'standard',
    settings: hordeSettings(settingsOverrides),
    seed: 42,
    deckRev: 'rev1',
    ts: 1500,
  });
  return applyAction(s1, { type: 'start', ts: 2000 });
}

describe('horde mode', () => {
  it('horde-setup only applies in a horde-format lobby', () => {
    const nonHorde = lobby(); // format: commander
    const untouched = applyAction(nonHorde, {
      type: 'horde-setup',
      hordeId: 'h1',
      level: 'standard',
      settings: hordeSettings(),
      seed: 1,
      deckRev: 'rev1',
    });
    expect(untouched).toBe(nonHorde);

    const activeHorde = applyAction(hordeLobby(), { type: 'start' });
    const stillNoOp = applyAction(activeHorde, {
      type: 'horde-setup',
      hordeId: 'h1',
      level: 'standard',
      settings: hordeSettings(),
      seed: 1,
      deckRev: 'rev1',
    });
    expect(stillNoOp).toBe(activeHorde);
  });

  it('horde-setup sets life, toggles, and the horde table', () => {
    const s0 = lobby(2, {
      format: 'horde',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: true,
    });
    const s1 = applyAction(s0, {
      type: 'horde-setup',
      hordeId: 'h1',
      level: 'brutal',
      settings: hordeSettings({ life: 60 }),
      seed: 7,
      deckRev: 'rev1',
      ts: 1500,
    });
    expect(s1.startingLife).toBe(60);
    expect(s1.commanderDamageEnabled).toBe(false);
    expect(s1.poisonEnabled).toBe(false);
    expect(s1.hordeId).toBe('h1');
    expect(s1.players.every((p) => p.life === 60)).toBe(true);
    expect(s1.horde).toMatchObject({
      hordeId: 'h1',
      level: 'brutal',
      seed: 7,
      deckRev: 'rev1',
      phase: 'survivors',
      survivorTurn: 1,
      hordeTurn: 0,
      done: [],
      steps: [],
    });
    expect(s1.events.at(-1)?.kind).toBe('settings');
  });

  it('mirrors a life delta across the whole team', () => {
    const s0 = startedHorde(3, { life: 50 });
    const s1 = applyAction(s0, { type: 'life', seat: 1, delta: -12, actorSeat: 1 });
    expect(s1.players.map((p) => p.life)).toEqual([38, 38, 38]);
  });

  it('mirrors set-life across the whole team', () => {
    const s0 = startedHorde(2, { life: 50 });
    const s1 = applyAction(s0, { type: 'set-life', seat: 0, value: 20, actorSeat: 0 });
    expect(s1.players.map((p) => p.life)).toEqual([20, 20]);
  });

  it('horde-done advances setup turns before starting the horde (setupTurns 3)', () => {
    let s = startedHorde(2, { setupTurns: 3 });

    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    s = applyAction(s, { type: 'horde-done', actorSeat: 1, done: true });
    expect(s.horde!.survivorTurn).toBe(2);
    expect(s.horde!.hordeTurn).toBe(0);
    expect(s.horde!.done).toEqual([]);

    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    s = applyAction(s, { type: 'horde-done', actorSeat: 1, done: true });
    expect(s.horde!.survivorTurn).toBe(3);
    expect(s.horde!.hordeTurn).toBe(0);

    // The team-turn-3 done is the one that starts the horde.
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    s = applyAction(s, { type: 'horde-done', actorSeat: 1, done: true });
    expect(s.horde!.survivorTurn).toBe(3);
    expect(s.horde!.hordeTurn).toBe(1);
    expect(s.horde!.phase).toBe('reveal');
    expect(s.horde!.steps).toHaveLength(1);
    expect(s.horde!.steps[0]).toMatchObject({ k: 'reveal', seat: 1 });
  });

  it('horde-done starts the horde immediately with setupTurns 0', () => {
    let s = startedHorde(2, { setupTurns: 0 });
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    s = applyAction(s, { type: 'horde-done', actorSeat: 1, done: true });
    expect(s.horde!.hordeTurn).toBe(1);
    expect(s.horde!.phase).toBe('reveal');
  });

  it('a disconnected seat never blocks horde-done', () => {
    let s = startedHorde(2, { setupTurns: 0 });
    s = applyAction(s, { type: 'update-player', seat: 1, patch: { connected: false } });
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    expect(s.horde!.phase).toBe('reveal');
  });

  // E445: the other order. Seat 0 is done, then the one survivor it was
  // waiting on leaves. Nothing sends another horde-done, and the table sat
  // at team turn 1 waiting on nobody (reproduced against a live backend).
  describe('the team turn ends when the survivor it waited on goes', () => {
    it('a leave (connected: false) advances a setup turn', () => {
      let s = startedHorde(2, { setupTurns: 3 });
      s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
      s = applyAction(s, { type: 'update-player', seat: 1, patch: { connected: false } });
      expect(s.horde!.survivorTurn).toBe(2);
      expect(s.horde!.done).toEqual([]);
      expect(s.horde!.phase).toBe('survivors');
    });

    it('after setup, a leave starts the horde turn, logged to the done seat', () => {
      let s = startedHorde(3, { setupTurns: 0 });
      s = applyAction(s, { type: 'horde-done', actorSeat: 2, done: true });
      s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
      s = applyAction(s, { type: 'update-player', seat: 1, patch: { connected: false }, ts: 9000 });
      expect(s.horde!.phase).toBe('reveal');
      expect(s.horde!.hordeTurn).toBe(1);
      expect(s.horde!.steps).toEqual([{ k: 'reveal', seat: 0, ts: 9000 }]);
    });

    it('a host kick (remove-player) and a knock-out (eliminate) do the same', () => {
      let kicked = startedHorde(2, { setupTurns: 0 });
      kicked = applyAction(kicked, { type: 'horde-done', actorSeat: 0, done: true });
      kicked = applyAction(kicked, { type: 'remove-player', seat: 1 });
      expect(kicked.horde!.phase).toBe('reveal');

      let out = startedHorde(2, { setupTurns: 0 });
      out = applyAction(out, { type: 'horde-done', actorSeat: 0, done: true });
      out = applyAction(out, { type: 'eliminate', seat: 1, eliminated: true });
      expect(out.horde!.phase).toBe('reveal');
    });

    it('waits while someone still at the table is not done', () => {
      let s = startedHorde(3, { setupTurns: 0 });
      s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
      s = applyAction(s, { type: 'update-player', seat: 1, patch: { connected: false } });
      expect(s.horde!.phase).toBe('survivors');
      expect(s.horde!.done).toEqual([0]);
    });

    it('never advances an empty team', () => {
      let s = startedHorde(2, { setupTurns: 0 });
      s = applyAction(s, { type: 'update-player', seat: 0, patch: { connected: false } });
      s = applyAction(s, { type: 'update-player', seat: 1, patch: { connected: false } });
      expect(s.horde!.phase).toBe('survivors');
      expect(s.horde!.hordeTurn).toBe(0);
    });

    it('an unrelated seat update leaves a waiting team alone', () => {
      let s = startedHorde(2, { setupTurns: 0 });
      s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
      s = applyAction(s, { type: 'update-player', seat: 0, patch: { name: 'Renamed' } });
      expect(s.horde!.phase).toBe('survivors');
      expect(s.horde!.done).toEqual([0]);
    });
  });

  it('horde-done with force ends the team turn without waiting (setup and horde turn)', () => {
    let s = startedHorde(2, { setupTurns: 2 });
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true, force: true });
    expect(s.horde!.survivorTurn).toBe(2);
    expect(s.horde!.hordeTurn).toBe(0);
    s = applyAction(s, { type: 'horde-done', actorSeat: 1, done: true, force: true });
    expect(s.horde!.phase).toBe('reveal');
    expect(s.horde!.hordeTurn).toBe(1);
    expect(s.horde!.steps[0]).toMatchObject({ k: 'reveal', seat: 1 });
  });

  it('force on an un-mark is ignored', () => {
    let s = startedHorde(2, { setupTurns: 0 });
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: false, force: true });
    expect(s.horde!.phase).toBe('survivors');
    expect(s.horde!.done).toEqual([]);
  });

  it('un-marking done removes the seat from done', () => {
    let s = startedHorde(2);
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: true });
    expect(s.horde!.done).toEqual([0]);
    s = applyAction(s, { type: 'horde-done', actorSeat: 0, done: false });
    expect(s.horde!.done).toEqual([]);
  });

  it('horde-step reveal starts the horde turn from phase survivors', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    expect(s1.horde!.phase).toBe('reveal');
    expect(s1.horde!.hordeTurn).toBe(1);
    expect(s1.horde!.steps).toHaveLength(1);
  });

  it('horde-step reveal no-ops outside phase survivors', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const after = applyAction(s1, {
      type: 'horde-step',
      step: { k: 'reveal' },
      at: 1,
      actorSeat: 0,
    });
    expect(after).toBe(s1);
  });

  it('horde-step confirm moves reveal to combat, and no-ops elsewhere', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    expect(s2.horde!.phase).toBe('combat');

    const noop = applyAction(s2, {
      type: 'horde-step',
      step: { k: 'confirm' },
      at: 2,
      actorSeat: 0,
    });
    expect(noop).toBe(s2);
  });

  it('horde-step take lowers shared life, advances the team turn, and no-ops outside combat', () => {
    const s = startedHorde(2, { setupTurns: 0, life: 50 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const noop = applyAction(s1, {
      type: 'horde-step',
      step: { k: 'take', dealt: 5 },
      at: 1,
      actorSeat: 0,
    });
    expect(noop).toBe(s1);

    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    const s3 = applyAction(s2, {
      type: 'horde-step',
      step: { k: 'take', dealt: 9 },
      at: 2,
      actorSeat: 0,
    });
    expect(s3.players.map((p) => p.life)).toEqual([41, 41]);
    expect(s3.horde!.phase).toBe('survivors');
    expect(s3.horde!.survivorTurn).toBe(2);
    expect(s3.horde!.done).toEqual([]);
    expect(s3.events.at(-1)).toMatchObject({ kind: 'note', message: 'Horde attack: 9' });
  });

  it('take validates dealt as an integer 0-999', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    expect(() =>
      applyAction(s2, { type: 'horde-step', step: { k: 'take', dealt: -1 }, at: 2, actorSeat: 0 })
    ).toThrow();
    expect(() =>
      applyAction(s2, { type: 'horde-step', step: { k: 'take', dealt: 1000 }, at: 2, actorSeat: 0 })
    ).toThrow();
    expect(() =>
      applyAction(s2, { type: 'horde-step', step: { k: 'take', dealt: 1.5 }, at: 2, actorSeat: 0 })
    ).toThrow();
  });

  it('take to 0 finishes the game as a co-op loss, never a winner', () => {
    const s = startedHorde(2, { setupTurns: 0, life: 10 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    const s3 = applyAction(s2, {
      type: 'horde-step',
      step: { k: 'take', dealt: 10 },
      at: 2,
      actorSeat: 0,
    });
    expect(s3.players.every((p) => p.life === 0)).toBe(true);
    expect(s3.players.every((p) => p.eliminated)).toBe(true);
    expect(s3.status).toBe('finished');
    expect(s3.coopOutcome).toBe('lost');
    expect(s3.winnerSeat).toBe(null);
  });

  it('one seat eliminated in a 2-seat horde game does not end it', () => {
    const s = startedHorde(2, { life: 50 });
    const s1 = applyAction(s, { type: 'eliminate', seat: 0, eliminated: true });
    expect(s1.status).toBe('active');
    expect(s1.players[0].eliminated).toBe(true);
    expect(s1.players[1].eliminated).toBe(false);
  });

  it('horde-step damage and move accept any phase and validate their fields', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, {
      type: 'horde-step',
      step: { k: 'damage', n: 3 },
      at: 0,
      actorSeat: 0,
    });
    expect(s1.horde!.steps).toHaveLength(1);
    const s2 = applyAction(s1, {
      type: 'horde-step',
      step: { k: 'move', cardId: 'card-1', to: 'graveyard' },
      at: 1,
      actorSeat: 0,
    });
    expect(s2.horde!.steps).toHaveLength(2);
    expect(s2.horde!.steps[1]).toMatchObject({ k: 'move', cardId: 'card-1', to: 'graveyard' });

    expect(() =>
      applyAction(s2, { type: 'horde-step', step: { k: 'damage', n: -1 }, at: 2, actorSeat: 0 })
    ).toThrow();
    expect(() =>
      applyAction(s2, {
        type: 'horde-step',
        step: { k: 'move', cardId: '', to: 'graveyard' },
        at: 2,
        actorSeat: 0,
      })
    ).toThrow();
    expect(() =>
      applyAction(s2, {
        type: 'horde-step',
        step: { k: 'move', cardId: 'x'.repeat(81), to: 'graveyard' },
        at: 2,
        actorSeat: 0,
      })
    ).toThrow();
    expect(() =>
      applyAction(s2, {
        type: 'horde-step',
        step: { k: 'move', cardId: 'card-1', to: 'hand' } as unknown as {
          k: 'move';
          cardId: string;
          to: 'graveyard' | 'exile' | 'library';
        },
        at: 2,
        actorSeat: 0,
      })
    ).toThrow();
  });

  it('a stale `at` is a no-op that returns the identical state', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const after = applyAction(s, {
      type: 'horde-step',
      step: { k: 'damage', n: 1 },
      at: 5,
      actorSeat: 0,
    });
    expect(after).toBe(s);
  });

  it('throws once the horde log hits MAX_HORDE_STEPS', () => {
    let s = startedHorde(2, { setupTurns: 0 });
    for (let i = 0; i < MAX_HORDE_STEPS; i++) {
      s = applyAction(s, { type: 'horde-step', step: { k: 'damage', n: 0 }, at: i, actorSeat: 0 });
    }
    expect(s.horde!.steps).toHaveLength(MAX_HORDE_STEPS);
    expect(() =>
      applyAction(s, {
        type: 'horde-step',
        step: { k: 'damage', n: 0 },
        at: MAX_HORDE_STEPS,
        actorSeat: 0,
      })
    ).toThrow();
  });

  it('horde-undo reverses take: restores life, phase, and survivorTurn', () => {
    const s = startedHorde(2, { setupTurns: 0, life: 50 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    const s3 = applyAction(s2, {
      type: 'horde-step',
      step: { k: 'take', dealt: 9 },
      at: 2,
      actorSeat: 0,
    });
    expect(s3.players.map((p) => p.life)).toEqual([41, 41]);
    const s4 = applyAction(s3, { type: 'horde-undo', at: 3, actorSeat: 0 });
    expect(s4.players.map((p) => p.life)).toEqual([50, 50]);
    expect(s4.horde!.phase).toBe('combat');
    expect(s4.horde!.survivorTurn).toBe(1);
    expect(s4.horde!.steps).toHaveLength(2);
  });

  it('horde-undo reverses confirm back to reveal', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    const s2 = applyAction(s1, { type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 });
    expect(s2.horde!.phase).toBe('combat');
    const s3 = applyAction(s2, { type: 'horde-undo', at: 2, actorSeat: 0 });
    expect(s3.horde!.phase).toBe('reveal');
    expect(s3.horde!.steps).toHaveLength(1);
  });

  it('horde-undo reverses reveal back to survivors, restoring done + hordeTurn', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, { type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });
    expect(s1.horde!.hordeTurn).toBe(1);
    const s2 = applyAction(s1, { type: 'horde-undo', at: 1, actorSeat: 0 });
    expect(s2.horde!.phase).toBe('survivors');
    expect(s2.horde!.hordeTurn).toBe(0);
    expect([...s2.horde!.done].sort()).toEqual([0, 1]);
    expect(s2.horde!.steps).toHaveLength(0);
  });

  it('horde-undo of damage/move just pops the step', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    const s1 = applyAction(s, {
      type: 'horde-step',
      step: { k: 'damage', n: 4 },
      at: 0,
      actorSeat: 0,
    });
    const s2 = applyAction(s1, { type: 'horde-undo', at: 1, actorSeat: 0 });
    expect(s2.horde!.steps).toHaveLength(0);
  });

  it('horde-undo no-ops with an empty log or a stale `at`', () => {
    const s = startedHorde(2, { setupTurns: 0 });
    expect(applyAction(s, { type: 'horde-undo', at: 0, actorSeat: 0 })).toBe(s);
    const s1 = applyAction(s, {
      type: 'horde-step',
      step: { k: 'damage', n: 1 },
      at: 0,
      actorSeat: 0,
    });
    expect(applyAction(s1, { type: 'horde-undo', at: 0, actorSeat: 0 })).toBe(s1);
  });

  it('end with a coopOutcome forces winnerSeat null in horde format', () => {
    const s0 = startedHorde(2);
    const s1 = applyAction(s0, { type: 'end', winnerSeat: 1, coopOutcome: 'won' });
    expect(s1.status).toBe('finished');
    expect(s1.winnerSeat).toBe(null);
    expect(s1.coopOutcome).toBe('won');
  });

  it('end without a coopOutcome behaves as before, even in horde format', () => {
    const s0 = startedHorde(2);
    const s1 = applyAction(s0, { type: 'end', winnerSeat: null });
    expect(s1.coopOutcome).toBeUndefined();
    expect(s1.winnerSeat).toBe(null);
  });

  it('reset clears the horde table and coopOutcome', () => {
    const s0 = startedHorde(2);
    const s1 = applyAction(s0, { type: 'end', winnerSeat: null, coopOutcome: 'lost' });
    expect(s1.horde).toBeDefined();
    const s2 = applyAction(s1, { type: 'reset' });
    expect(s2.horde).toBeUndefined();
    expect(s2.coopOutcome).toBeUndefined();
    expect(s2.status).toBe('lobby');
  });

  it('a legacy state without `horde` is untouched by ordinary actions', () => {
    const s0 = applyAction(lobby(), { type: 'start' });
    expect(s0.horde).toBeUndefined();
    const s1 = applyAction(s0, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    expect(s1.horde).toBeUndefined();
    const s2 = applyAction(s1, { type: 'set-life', seat: 1, value: 10, actorSeat: 1 });
    expect(s2.horde).toBeUndefined();
    const s3 = applyAction(s2, { type: 'pass-turn', actorSeat: null });
    expect(s3.horde).toBeUndefined();
  });

  it('gameToRecord carries coopOutcome and hordeId', () => {
    const s0 = startedHorde(2);
    const finished = applyAction(s0, { type: 'end', winnerSeat: null, coopOutcome: 'won' });
    const record = gameToRecord(finished);
    expect(record.coopOutcome).toBe('won');
    expect(record.hordeId).toBe('h1');
  });
});

describe('the game clock waits for the first real action', () => {
  const started = () => applyAction(lobby(), { type: 'start', ts: 5000 });

  it('does not run after Start game', () => {
    const s = started();
    expect(s.startedAt).toBe(5000);
    expect(s.clockStartedAt).toBeNull();
    expect(gameClockStart(s)).toBeNull();
  });

  it('is not started by table setup actions', () => {
    let s = started();
    s = applyAction(s, { type: 'note', message: 'hi', actorSeat: 0, ts: 6000 });
    s = applyAction(s, { type: 'update-player', seat: 0, patch: { name: 'Ann' }, ts: 6100 });
    expect(s.clockStartedAt).toBeNull();
  });

  it('starts on a life change, stamped with the action ts', () => {
    const s = applyAction(started(), { type: 'life', seat: 1, delta: -3, actorSeat: 0, ts: 9000 });
    expect(s.clockStartedAt).toBe(9000);
    expect(gameClockStart(s)).toBe(9000);
  });

  it('starts on the turn tracker and does not move afterwards', () => {
    let s = applyAction(started(), { type: 'pass-turn', actorSeat: null, toSeat: 1, ts: 8000 });
    expect(s.clockStartedAt).toBe(8000);
    s = applyAction(s, { type: 'life', seat: 0, delta: -1, actorSeat: 0, ts: 9000 });
    expect(s.clockStartedAt).toBe(8000);
  });

  it('starts by hand with clock-start, and only once', () => {
    let s = applyAction(started(), { type: 'clock-start', ts: 7000 });
    expect(s.clockStartedAt).toBe(7000);
    s = applyAction(s, { type: 'clock-start', ts: 7500 });
    expect(s.clockStartedAt).toBe(7000);
    expect(applyAction(lobby(), { type: 'clock-start', ts: 1 }).clockStartedAt).toBeUndefined();
  });

  it('cannot be paused while waiting', () => {
    const s = started();
    expect(applyAction(s, { type: 'clock', paused: true, actorSeat: 0, ts: 6000 })).toBe(s);
  });

  it('records the duration from the clock start, not from Start game', () => {
    const s = applyAction(started(), { type: 'life', seat: 1, delta: -3, actorSeat: 0, ts: 9000 });
    expect(gameToRecord(s, 19_000).durationMs).toBe(10_000);
  });

  it('falls back to startedAt for a game that ends without the clock ever starting', () => {
    const s = applyAction(started(), { type: 'end', winnerSeat: null, ts: 15_000 });
    expect(gameClockStart(s)).toBe(5000);
    expect(gameToRecord(s, 15_000).durationMs).toBe(10_000);
  });

  it('reads a legacy state without the field as running from startedAt', () => {
    const { clockStartedAt: _omit, ...legacy } = started();
    const s = legacy as GameState;
    expect(gameClockStart(s)).toBe(5000);
    expect(gameToRecord(s, 8000).durationMs).toBe(3000);
    const after = applyAction(s, { type: 'life', seat: 0, delta: -1, actorSeat: 0, ts: 6000 });
    expect(after.clockStartedAt).toBeUndefined();
  });

  it('reset clears the clock', () => {
    const live = applyAction(started(), { type: 'clock-start', ts: 7000 });
    const s = applyAction(live, { type: 'reset', ts: 9000 });
    expect(s.clockStartedAt).toBeNull();
    expect(gameClockStart(s)).toBeNull();
  });
});

describe('Two-Headed Giant commander damage (E1183)', () => {
  const table = () => applyAction(lobby(4, { format: '2hg', ts: 1 }), { type: 'start', ts: 2 });
  const hit = (s: GameState, seat: number, delta: number, fromSeat = 2, ts?: number) =>
    applyAction(
      { ...s },
      { type: 'cmd-dmg', seat, fromSeat, delta, actorSeat: seat, ...(ts ? { ts } : {}) }
    );
  const joined = () => {
    const s = table();
    return { ...s, players: s.players.map((p) => ({ ...p, life: 30 })) };
  };

  it('comes off the shared total and is tracked on the player who took it', () => {
    let s = hit(joined(), 0, 10);
    expect(s.players.map((p) => p.life)).toEqual([20, 20, 30, 30]);
    expect(s.players.map((p) => p.commanderDamage['2'] ?? 0)).toEqual([10, 0, 0, 0]);
    s = applyAction(s, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    expect(s.players.map((p) => p.life)).toEqual([19, 19, 30, 30]);
    // Undoing at zero hands out no life.
    expect(hit(s, 1, -5).players[1].life).toBe(19);
  });

  it('is not summed across teammates', () => {
    const s = hit(hit(joined(), 0, 11), 1, 11);
    expect(s.players.some((p) => p.eliminated)).toBe(false);
  });

  it('takes the whole team out at 21 on one player, and names the winner', () => {
    const s = hit(joined(), 1, 21, 2, 5000);
    expect(s.players.map((p) => p.eliminated)).toEqual([true, true, false, false]);
    expect(s).toMatchObject({ status: 'finished', winnerSeat: 2, endedAt: 5000 });
  });

  it('revives a team together, and only if neither still meets a loss', () => {
    let s = applyAction(lobby(6, { format: '2hg' }), { type: 'start' });
    s = hit(s, 0, 21);
    expect(s.players.slice(0, 2).map((p) => p.eliminated)).toEqual([true, true]);
    const still = applyAction(s, { type: 'eliminate', seat: 1, eliminated: false });
    expect(still.players.slice(0, 2).map((p) => p.eliminated)).toEqual([true, true]);
    s = hit(s, 0, -21);
    s = applyAction(s, { type: 'eliminate', seat: 1, eliminated: false });
    expect(s.players.slice(0, 2).map((p) => [p.eliminated, p.life])).toEqual([
      [false, 40],
      [false, 40],
    ]);
  });

  it('joins a saved game whose teammates had drifted apart', () => {
    const s = joined();
    const drifted = {
      ...s,
      players: s.players.map((p) =>
        p.seat === 0 ? { ...p, life: 9, commanderDamage: { '2': 21 }, eliminated: true } : p
      ),
    };
    const next = applyAction(drifted, { type: 'life', seat: 1, delta: -1, actorSeat: 1 });
    expect(next.players.map((p) => p.life)).toEqual([8, 8, 30, 30]);
    expect(next.players.map((p) => p.eliminated)).toEqual([true, true, false, false]);
  });
});

describe('an old 2HG save (E1183)', () => {
  const saved = (patch: (seat: number) => Partial<GameState['players'][number]>) => {
    const s = applyAction(lobby(4, { format: '2hg' }), { type: 'start' });
    return { ...s, players: s.players.map((p) => ({ ...p, life: 30, ...patch(p.seat) })) };
  };
  const note = { type: 'note', actorSeat: 2, message: 'gg' } as const;

  it('does not take a healed team out because one teammate is still marked out', () => {
    const s = saved((seat) => (seat < 2 ? { life: 12, eliminated: seat === 0 } : {}));
    const next = applyAction(s, note);
    expect(next.players.map((p) => p.eliminated)).toEqual([true, false, false, false]);
    expect(next.status).toBe('active');
  });

  it('hands a no-op back unchanged, so the totals never move under one version', () => {
    const s = saved((seat) => (seat === 0 ? { life: 9 } : {}));
    expect(applyAction(s, { type: 'start' })).toBe(s);
  });

  it('leaves a finished game’s totals as they were recorded', () => {
    const s = { ...saved((seat) => (seat === 0 ? { life: 9 } : {})), status: 'finished' as const };
    expect(applyAction(s, note).players.map((p) => p.life)).toEqual([9, 30, 30, 30]);
  });
});

describe('counters and timestamps (E1183)', () => {
  it('counts a stored null counter from zero', () => {
    const s = applyAction(lobby(), { type: 'start' });
    const stored = { ...s, tableCounters: { Storm: null as unknown as number } };
    const next = applyAction(stored, {
      type: 'counter',
      seat: null,
      name: 'Storm',
      delta: 2,
      actorSeat: 0,
    });
    expect(next.tableCounters).toEqual({ Storm: 2 });
  });

  it('leaves the counters alone when removing one that only the prototype has', () => {
    const s = { ...applyAction(lobby(), { type: 'start' }), tableCounters: { Storm: 1 } };
    const next = applyAction(s, {
      type: 'counter-remove',
      seat: null,
      name: 'constructor',
      actorSeat: 0,
    });
    expect(next.tableCounters).toBe(s.tableCounters);
  });

  it('counts a counter named like a built-in property', () => {
    let s = applyAction(lobby(), { type: 'start' });
    for (const name of ['constructor', 'toString', '__proto__']) {
      s = applyAction(s, { type: 'counter', seat: 0, name, delta: 2, actorSeat: 0 });
      s = applyAction(s, { type: 'counter', seat: null, name, delta: 1, actorSeat: 0 });
      expect(Object.getOwnPropertyDescriptor(s.players[0].counters, name)?.value).toBe(2);
      expect(Object.getOwnPropertyDescriptor(s.tableCounters, name)?.value).toBe(1);
    }
  });

  it("ends a game at the action's time", () => {
    const s = applyAction(lobby(), { type: 'start' });
    const over = applyAction(s, { type: 'life', seat: 1, delta: -40, actorSeat: 1, ts: 5000 });
    expect(over).toMatchObject({ status: 'finished', endedAt: 5000 });
  });
});

describe('undoOf flags only what was taken back (E1182)', () => {
  const marks = (s: GameState) =>
    s.events.slice(1).map((e) => `${e.targetSeat}:${e.kind}${e.undone ? ':undone' : ''}`);

  it("leaves other seats' and other counters' later events standing", () => {
    let s = applyAction(lobby(2, { poisonEnabled: true }), { type: 'start' });
    const anchor = s.events.at(-1)!.id;
    s = applyAction(s, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    s = applyAction(s, { type: 'poison', seat: 0, delta: 1, actorSeat: 0 });
    s = applyAction(s, { type: 'life', seat: 1, delta: -5, actorSeat: 1 });
    s = applyAction(s, { type: 'life', seat: 0, delta: 3, actorSeat: 0, undoOf: anchor });
    expect(marks(s)).toEqual(['0:life:undone', '0:poison', '1:life', '0:life']);
  });

  it('flags commander damage from that commander only', () => {
    let s = applyAction(lobby(4, { format: '2hg' }), { type: 'start' });
    const anchor = s.events.at(-1)!.id;
    s = applyAction(s, { type: 'cmd-dmg', seat: 0, fromSeat: 2, delta: 2, actorSeat: 0 });
    s = applyAction(s, { type: 'cmd-dmg', seat: 0, fromSeat: 3, delta: 4, actorSeat: 0 });
    s = applyAction(s, {
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 2,
      delta: -2,
      actorSeat: 0,
      undoOf: anchor,
    });
    expect(marks(s)).toEqual(['0:cmd-dmg:undone', '0:cmd-dmg', '0:cmd-dmg']);
  });

  it("leaves a 2HG teammate's own life change standing", () => {
    let s = applyAction(lobby(4, { format: '2hg' }), { type: 'start' });
    const anchor = s.events.at(-1)!.id;
    s = applyAction(s, { type: 'life', seat: 0, delta: -3, actorSeat: 0 });
    s = applyAction(s, { type: 'life', seat: 1, delta: -7, actorSeat: 1 });
    s = applyAction(s, { type: 'life', seat: 0, delta: 3, actorSeat: 0, undoOf: anchor });
    expect(marks(s)).toEqual(['0:life:undone', '1:life', '0:life']);
  });

  it("flags a 2HG teammate's elimination when the team is revived", () => {
    let s = applyAction(lobby(6, { format: '2hg' }), { type: 'start' });
    const anchor = s.events.at(-1)!.id;
    s = applyAction(s, { type: 'eliminate', seat: 1, eliminated: true });
    s = applyAction(s, { type: 'eliminate', seat: 0, eliminated: false, undoOf: anchor });
    expect(marks(s).filter((m) => m.startsWith('1:eliminate'))).toEqual(['1:eliminate:undone']);
  });
});

describe('an action sent twice is applied once (clientId)', () => {
  const hit = { type: 'life', seat: 0, delta: -5, actorSeat: 0, clientId: 'a1' } as const;

  it('records the id on the event and ignores the resend', () => {
    const once = applyAction(applyAction(lobby(2), { type: 'start' }), hit);
    expect(once.events.at(-1)!.clientId).toBe('a1');
    expect(applyAction(once, hit)).toBe(once);
    expect(applyAction(once, { ...hit, clientId: 'a2' }).players[0].life).toBe(
      once.players[0].life - 5
    );
  });

  it('keeps the id on the action’s own event when it knocks a player out', () => {
    const s = applyAction(applyAction(lobby(3), { type: 'start' }), { ...hit, delta: -99 });
    expect(s.events.map((e) => e.clientId).filter(Boolean)).toEqual(['a1']);
    expect(s.events.at(-1)!.kind).toBe('eliminate');
    expect(s.events.find((e) => e.clientId === 'a1')!.kind).toBe('life');
  });

  it('keeps no id longer than the log should hold', () => {
    const s = applyAction(applyAction(lobby(2), { type: 'start' }), {
      ...hit,
      clientId: 'x'.repeat(101),
    });
    expect(s.events.at(-1)!.clientId).toBeUndefined();
  });
});

describe('how a co-op horde table ends (E1204)', () => {
  it("drops a seat an older client names as a horde table's winner", () => {
    const s = applyAction(lobby(2, { format: 'horde' }), { type: 'end', winnerSeat: 1 });
    expect(s.status).toBe('finished');
    expect(s.winnerSeat).toBeNull();
    expect(s.coopOutcome).toBeUndefined();
  });

  it('reads no winning seat off a horde row saved with one', () => {
    expect(isWinningSeat({ format: 'horde', winnerSeat: 1 }, 1)).toBe(false);
    expect(isWinningSeat({ format: 'commander', winnerSeat: 1 }, 1)).toBe(true);
  });
});
