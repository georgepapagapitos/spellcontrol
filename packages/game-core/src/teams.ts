// Two-Headed Giant: teams of two share one life total and one poison total.
// Split out of index.ts (which re-exports it).
import type { GameState } from './index';

/** Team life every 2HG team starts on. */
export const TWO_HEADED_GIANT_LIFE = 30;

/** A 2HG team loses at fifteen poison counters, not ten. */
export const TWO_HEADED_GIANT_POISON = 15;

/** Poison counters that eliminate a player (or a 2HG team) in this format. */
export function poisonLimit(format: string): number {
  return format === '2hg' ? TWO_HEADED_GIANT_POISON : 10;
}

/**
 * The team a seat belongs to: seats 0 and 1 are team 0, seats 2 and 3 team 1,
 * and so on. A fixed rule rather than a stored field, so a seating change
 * (reseat) re-teams the table with no second field to keep in step.
 */
export function teamOf(seat: number): number {
  return Math.floor(seat / 2);
}

/** Whether `seat` goes out, and comes back, with `other`: itself, or in 2HG its team. */
export function fallsWith(format: string, seat: number, other: number | null): boolean {
  return other !== null && (seat === other || (format === '2hg' && teamOf(seat) === teamOf(other)));
}

/** Two-Headed Giant needs whole teams: an even seat count of at least four. */
export function hasWholeTeams(seats: number): boolean {
  return seats >= 4 && seats % 2 === 0;
}

/** Whether a seat is on the winning side: the winner, or in 2HG its teammate. */
export function isWinningSeat(
  state: { format: string; winnerSeat: number | null },
  seat: number
): boolean {
  // Co-op Horde has no winning seat. A table ended by hand before E1204 could
  // store one survivor's, which must not read (or count) as their win.
  if (state.format === 'horde' || state.winnerSeat === null) return false;
  if (state.winnerSeat === seat) return true;
  return state.format === '2hg' && teamOf(state.winnerSeat) === teamOf(seat);
}

/**
 * A 2HG team reads one life total (CR 810.4). Commander damage used to come off
 * one teammate only, so a game saved mid-play can still hold two: take the
 * lower, since that damage is what parted them.
 */
export function joinTeamLife(state: GameState): GameState {
  if (state.format !== '2hg' || state.status !== 'active') return state;
  const low = new Map<number, number>();
  for (const p of state.players) {
    low.set(teamOf(p.seat), Math.min(p.life, low.get(teamOf(p.seat)) ?? p.life));
  }
  if (state.players.every((p) => p.life === low.get(teamOf(p.seat)))) return state;
  return {
    ...state,
    players: state.players.map((p) => ({ ...p, life: low.get(teamOf(p.seat))! })),
  };
}

/**
 * Who goes out. 2HG: one player losing loses the game for the team (CR 810.8a),
 * whether by the shared totals or by 21 from one commander dealt to that player.
 * Loss conditions alone count: a teammate merely marked out (an old save) does
 * not take the team with them.
 */
export function lossByTeam(
  state: GameState,
  meets: (player: GameState['players'][number]) => boolean
): (player: GameState['players'][number]) => boolean {
  if (state.format !== '2hg') return meets;
  const lost = new Set(
    state.players.filter((p) => meets({ ...p, eliminated: false })).map((p) => teamOf(p.seat))
  );
  return (p) => lost.has(teamOf(p.seat));
}

/**
 * Run `reduce` on a joined table. An action that changes nothing hands back the
 * state as it came: a rejoined total at the same `version` would never reach a
 * client that polls for a newer one.
 */
export function onJoinedTeams<A>(
  state: GameState,
  action: A,
  reduce: (prev: GameState, action: A) => GameState
): GameState {
  const prev = joinTeamLife(state);
  const next = reduce(prev, action);
  return next === prev ? state : next;
}
