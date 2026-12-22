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
