// How the event log records who sent what, and an Undo. Split out of index.ts.
import { teamOf } from './teams';
import type { GameAction, GameEvent, GameState } from './index';

const MAX_CLIENT_ID = 100;
const clientIdOf = (action: GameAction) =>
  'clientId' in action &&
  typeof action.clientId === 'string' &&
  action.clientId.length <= MAX_CLIENT_ID
    ? action.clientId
    : undefined;

/**
 * Whether this very action is already in the log. A client that lost the reply
 * can't know whether its request landed, so it sends the same `clientId` again
 * and the second copy changes nothing.
 * ponytail: the log is bounded (MAX_EVENTS), so a resend that arrives after the
 * event has been trimmed applies again; keep a separate id set if that matters.
 */
export function isLogged(state: GameState, action: GameAction): boolean {
  const id = clientIdOf(action);
  return id !== undefined && state.events.some((e) => e.clientId === id);
}

/** The log with the action's own event (still the last one) stamped. */
export function recordSender(state: GameState, action: GameAction): GameEvent[] {
  const events =
    'undoOf' in action && typeof action.undoOf === 'string'
      ? markUndone(state, action.undoOf)
      : state.events;
  const clientId = clientIdOf(action);
  if (clientId === undefined) return events;
  return events.map((e, i) => (i === events.length - 1 ? { ...e, clientId } : e));
}

/**
 * An Undo just appended its compensating event (the last one): flag it `undo`,
 * and flag the events after `anchorId` (the last one standing when the undone
 * change was made) that it takes back as `undone`: same seat and same counter
 * (a 2HG elimination or revive covers the teammate too). What the table did elsewhere since stands.
 * Earlier compensating events keep their `undo` mark. An anchor the bounded log
 * has already trimmed away flags nothing beyond the compensating event itself:
 * better to under-report an undo than to void the whole game.
 */
function markUndone(state: GameState, anchorId: string): GameEvent[] {
  const events = state.events;
  const last = events.length - 1;
  const undo = events[last];
  const anchor = events.findIndex((e) => e.id === anchorId);
  const family = (e: GameEvent) =>
    e.kind === 'set-life' ? 'life' : e.kind === 'revive' ? 'eliminate' : e.kind;
  const takesBack = (e: GameEvent) =>
    family(e) === family(undo) &&
    e.fromSeat === undo.fromSeat &&
    !e.fromPartner === !undo.fromPartner &&
    (e.targetSeat === undo.targetSeat ||
      (state.format === '2hg' &&
        family(undo) === 'eliminate' &&
        e.targetSeat !== null &&
        undo.targetSeat !== null &&
        teamOf(e.targetSeat) === teamOf(undo.targetSeat)));
  return events.map((e, i) => {
    if (i === last) return { ...e, undo: true };
    if (anchor === -1 || i <= anchor || e.undo || e.undone || !takesBack(e)) return e;
    return { ...e, undone: true };
  });
}
