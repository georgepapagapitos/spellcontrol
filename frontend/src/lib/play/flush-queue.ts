/**
 * What becomes of the online dispatch queue: who hears their action was
 * refused, and whether taps queued behind a failed request can still go out.
 */
import { applyAction, type GameAction, type GameState } from '@spellcontrol/game-core';
import { notLogged } from './client-ids';

/**
 * A dispatcher hears `false` the moment its action is dropped, not when the
 * flush ends, so a lost tap has left the undo stack before anyone can press
 * Undo on it.
 */
export function createRefusals() {
  const refused = new WeakSet<GameAction>();
  const waiting = new Set<() => void>();
  return {
    add(actions: GameAction[]): void {
      for (const a of actions) refused.add(a);
      waiting.forEach((check) => check());
    },
    /** `false` as soon as any of `list` is dropped, else `true` once `flush` ends. */
    answer(list: GameAction[], flush: Promise<void>): Promise<boolean> {
      const taken = () => !list.some((a) => refused.has(a));
      return new Promise((resolve, reject) => {
        const check = () => {
          if (taken()) return;
          waiting.delete(check);
          resolve(false);
        };
        waiting.add(check);
        flush.then(
          () => {
            waiting.delete(check);
            resolve(taken());
          },
          (err) => {
            waiting.delete(check);
            reject(err);
          }
        );
      });
    },
  };
}

/** Horde damage and card moves hold wherever the log stands, so they re-send after a 409. */
export function commutes(a: GameAction): boolean {
  return a.type === 'horde-step' && (a.step.k === 'damage' || a.step.k === 'move');
}

/** A failed batch whose refetch failed too: nobody knows yet whether it landed. */
export interface Unsure {
  batch: GameAction[];
  /** Taps queued behind it were dropped too, so those are lost for certain. */
  alsoLost: boolean;
}

export const PART_LOST = 'Only part of that went through. Check your totals.';

/** The notice to show once a later log can say whether the batch landed. */
export function laterNotice(
  notice: string | null,
  unsure: Unsure | null,
  fresh: GameState
): string | null {
  if (!unsure || notLogged(unsure.batch, fresh).length === unsure.batch.length) return notice;
  return unsure.alsoLost ? PART_LOST : null;
}

const isAmount = (a: GameAction) =>
  a.type === 'life' ||
  a.type === 'poison' ||
  a.type === 'cmd-dmg' ||
  ('undoOf' in a && a.undoOf !== undefined);

/**
 * After `batch` failed, `fresh` is what the server holds (null if unknown).
 * The queue behind it goes out only if the table is exactly the one it was
 * tapped on: the batch landed and nothing else moved, the same game is still
 * being played, and every queued action is a tap or an Undo for a seat that is
 * still there. All or nothing, since a later tap was made seeing the earlier.
 */
export function afterFailure(
  batch: GameAction[],
  queued: GameAction[],
  base: GameState,
  fresh: GameState | null
): { keep: GameAction[]; lost: GameAction[] } {
  const missing = notLogged(batch, fresh);
  const send =
    !missing.length &&
    fresh?.status === 'active' &&
    fresh.startedAt === base.startedAt &&
    // One version per change: any other is someone else's.
    fresh.version === batch.reduce(applyAction, base).version &&
    queued.every(
      (a) => isAmount(a) && (!('seat' in a) || fresh.players.some((p) => p.seat === a.seat))
    );
  return send ? { keep: queued, lost: [] } : { keep: [], lost: [...missing, ...queued] };
}
