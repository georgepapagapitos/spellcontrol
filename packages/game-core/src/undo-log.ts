// How the event log records an Undo. Split out of index.ts.
import { teamOf } from './teams';
import type { GameEvent, GameState } from './index';

/**
 * An Undo just appended its compensating event (the last one): flag it `undo`,
 * and flag the events after `anchorId` (the last one standing when the undone
 * change was made) that it takes back as `undone`: same seat (or 2HG
 * teammate) and same counter. What the table did elsewhere since stands.
 * Earlier compensating events keep their `undo` mark. An anchor the bounded log
 * has already trimmed away flags nothing beyond the compensating event itself:
 * better to under-report an undo than to void the whole game.
 */
export function markUndone(state: GameState, anchorId: string): GameEvent[] {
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
        e.targetSeat !== null &&
        undo.targetSeat !== null &&
        teamOf(e.targetSeat) === teamOf(undo.targetSeat)));
  return events.map((e, i) => {
    if (i === last) return { ...e, undo: true };
    if (anchor === -1 || i <= anchor || e.undo || e.undone || !takesBack(e)) return e;
    return { ...e, undone: true };
  });
}
