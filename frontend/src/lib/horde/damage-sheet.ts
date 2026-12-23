/**
 * What an online table's damage sheet shows for the damage this device sent.
 * The log is the only word on whether it happened: a reply can be lost, a
 * refused damage sent again, and another seat's Undo can take it back.
 */
import type { HordeLogEntry } from '@spellcontrol/game-core';
import type { HordeDamageResult } from './turn';

export interface SentDamage {
  amount: number;
  /** Names the log entry. Its `ts` can't: the server stamps its own, so an
   *  earlier damage of the same amount would read as this one. */
  id: string;
  /** The reply is in, whichever way it went. */
  answered: boolean;
  /** Its sheet was put away for not finding it. */
  closed: boolean;
}

export interface DamageSheetState {
  /** What it did, once it has landed. */
  result: HordeDamageResult | null;
  /** The amount still on its way. */
  sending: number | null;
  /** It waits on a reveal. */
  waiting: boolean;
  /** Answered and in neither list: close the sheet, never back to its form. */
  gone: boolean;
}

export function damageSheetState(
  sent: SentDamage | null,
  steps: readonly HordeLogEntry[],
  held: readonly HordeLogEntry[],
  damages: readonly { stepIndex: number; result: HordeDamageResult }[]
): DamageSheetState {
  const isMine = (e: HordeLogEntry | undefined) =>
    !!sent?.answered && e?.k === 'damage' && e.id === sent.id;
  const waiting = held.some(isMine);
  const landed = waiting
    ? undefined
    : [...damages].reverse().find((d) => isMine(steps[d.stepIndex]));
  const result = landed?.result ?? null;
  const gone = !!sent?.answered && !sent.closed && !steps.some(isMine) && !waiting;
  const sending = sent && !sent.closed && !gone && !waiting && !result ? sent.amount : null;
  return { result, sending, waiting, gone };
}

/**
 * Whether the sheet is up. A result shows even if a lost reply had closed it;
 * the form never sits over a reveal, where its Confirm is the reveal's.
 */
export function damageSheetOpen(
  asked: boolean,
  revealOpen: boolean,
  { result, sending, waiting, gone }: DamageSheetState
): boolean {
  return !!result || (asked && !waiting && !gone && !(revealOpen && sending == null));
}
