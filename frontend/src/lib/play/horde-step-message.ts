import type { HordeStep } from '@spellcontrol/game-core';

/**
 * A dropped `reveal`/`confirm`/`take` horde-step (or a dropped `horde-done`)
 * lost a 409 race to another seat's own move — this names what that seat
 * already did, read off the fresh log's own last step (not the dropped
 * action: `horde-done` never appends its own step, so the log's last entry
 * is the only source). `null` for a step kind that lost the race but has no
 * "already did X" phrasing (damage/move commute instead of landing here).
 */
export function hordeStepAlreadyMessage(kind: HordeStep['k'], name: string): string | null {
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
