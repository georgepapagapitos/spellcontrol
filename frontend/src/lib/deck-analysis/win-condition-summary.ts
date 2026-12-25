import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';

/** Whether the win condition section has anything to show: a path, or the
 *  owner's own tags. */
export function hasWinContent(wc: WinConditionAnalysis, tags?: readonly string[]): boolean {
  return !!wc.primary || wc.secondary.length > 0 || !!tags?.length;
}
