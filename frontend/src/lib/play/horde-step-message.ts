import {
  isHordePassTake,
  type GameAction,
  type GameState,
  type HordeStep,
} from '@spellcontrol/game-core';
import { commutes } from './flush-queue';

/**
 * A dropped `reveal`/`confirm`/`take` horde-step (or a dropped `horde-done`)
 * lost a 409 race to another seat's own move — this names what that seat
 * already did, read off the fresh log's own last step (not the dropped
 * action: `horde-done` never appends its own step, so the log's last entry
 * is the only source). `null` for a step kind that lost the race but has no
 * "already did X" phrasing (damage/move commute instead of landing here).
 */
function hordeStepAlreadyMessage(kind: HordeStep['k'], name: string): string | null {
  switch (kind) {
    case 'take':
      return `${name} already took the hit.`;
    case 'confirm':
      return `${name} already confirmed the reveal.`;
    case 'reveal':
      return `${name} already started the horde's turn.`;
    default:
      return null;
  }
}

/**
 * That message, when what a conflict `lost` was only the horde's turn moves:
 * the last turn move the refetched log gained since `before`. Null otherwise,
 * so a lost tap or lost damage is still the thing said, and so is a move
 * refused only because other seats' damage was waiting on the same reveal.
 */
export function hordeAlreadyMessage(
  before: GameState,
  fresh: GameState | null,
  lost: GameAction[]
): string | null {
  const turnMove = (a: GameAction) =>
    a.type === 'horde-done' || (a.type === 'horde-step' && !commutes(a));
  if (!lost.length || !lost.every(turnMove)) return null;
  const steps = fresh?.horde?.steps ?? [];
  let at = steps.length - 1;
  while (at >= 0 && (steps[at].k === 'damage' || steps[at].k === 'move')) at--;
  if (at < (before.horde?.steps.length ?? 0)) return null;
  const last = steps[at];
  const name = fresh?.players.find((p) => p.seat === last.seat)?.name;
  if (!name) return null;
  // A passing confirm lands as two steps (confirm, take 0): what that seat did
  // was confirm, nobody took a hit.
  const kind = isHordePassTake(steps, at) ? 'confirm' : last.k;
  return hordeStepAlreadyMessage(kind, name);
}
