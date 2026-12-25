import type { ComboMatchResponse } from '@/types/combos';

/** Whether an answer covers every combo, so "none" may be said from it: a local
 *  match, or a server one its candidate cap did not cut short. */
export function isWholeAnswer(data: ComboMatchResponse): boolean {
  return !(data.source === 'server' && data.truncated !== false);
}
