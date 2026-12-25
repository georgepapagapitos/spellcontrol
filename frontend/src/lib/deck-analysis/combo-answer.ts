import type {
  WinConditionAnalysis,
  WinCondition,
} from '@/deck-builder/services/winConditions/types';
import type { ComboMatchResponse } from '@/types/combos';
import type { PodCombo } from './bracket-pod-line';

/** Whether an answer covers every combo, so "none" may be said from it: a local
 *  match, or a server one its candidate cap did not cut short. */
export function isWholeAnswer(data: ComboMatchResponse): boolean {
  return !(data.source === 'server' && data.truncated !== false);
}

/**
 * A stored analysis outlives the combo data it was read from (the dataset
 * refreshes nightly). This drops its combo path unless the combos the deck has
 * now hold every card of it, so the page never says two things about combos.
 * `combos` omitted means they are unknown: the path is not repeated.
 */
export function winFromCombos(
  win: WinConditionAnalysis | undefined,
  combos: readonly PodCombo[] | undefined
): WinConditionAnalysis | undefined {
  if (!win) return win;
  const holds = (p: WinCondition) =>
    p.category !== 'infinite-combo' ||
    (!!combos && p.evidence.every((name) => combos.some((c) => c.cards.includes(name))));
  const primary = win.primary && holds(win.primary) ? win.primary : null;
  const secondary = win.secondary.filter(holds);
  if (primary === win.primary && secondary.length === win.secondary.length) return win;
  return { ...win, primary, secondary };
}
