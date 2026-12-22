/**
 * The ids online actions are sent under. The server records each on its event
 * and applies an id once, so the log is also how a client that lost a reply
 * learns whether its request landed.
 */
import type { GameAction, GameState } from '@spellcontrol/game-core';
import { genId } from '@/lib/util/id';
import { isUndoable } from './undo-stack';

/** Give every undoable action an id, keeping one it already has. */
export function withClientIds(actions: GameAction | GameAction[]): GameAction[] {
  return (Array.isArray(actions) ? actions : [actions]).map((a) =>
    isUndoable(a) && !('clientId' in a && a.clientId) ? { ...a, clientId: genId('act') } : a
  );
}

/**
 * The actions of `batch` that `fresh` doesn't show. A batch lands whole, and
 * an Undo's ids share a prefix, so one logged id under it covers the rest.
 */
export function notLogged(batch: GameAction[], fresh: GameState | null): GameAction[] {
  const sentAs = (id?: string) => id?.split(':')[0];
  return batch.filter((a) => {
    const id = 'clientId' in a ? sentAs(a.clientId) : undefined;
    return !id || !fresh?.events.some((e) => sentAs(e.clientId) === id);
  });
}

/**
 * Which actions queued behind a failed request can still go out. A tap moves
 * an amount, so it holds against any state; anything that sets a value or
 * passes a turn may not. An Undo only goes if everything before it landed, or
 * it could take back a change the server never made.
 */
export function stillSendable(queued: GameAction[], landed: boolean): GameAction[] {
  let intact = landed;
  return queued.filter((a) => {
    const ok =
      'undoOf' in a && a.undoOf
        ? intact
        : a.type === 'life' || a.type === 'poison' || a.type === 'cmd-dmg';
    intact = intact && ok;
    return ok;
  });
}
