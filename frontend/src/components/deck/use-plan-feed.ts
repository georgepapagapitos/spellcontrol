import { useMemo } from 'react';
import type { Change } from '@/lib/coach/deck-change';
import type { RankedMove } from '@/lib/coach/coach-rank';

/**
 * The feed's rows as the upgrade plan reads them, each the same object until the
 * feed changes: the sheet compares them by identity to decide whether to plan
 * again.
 */
export function usePlanFeed(ranked: readonly RankedMove[], allChanges: readonly Change[]) {
  const moves = useMemo(
    () => ranked.filter((r) => r.change.type !== 'cut').map((r) => r.change),
    [ranked]
  );
  const cuts = useMemo(() => allChanges.filter((c) => c.type === 'cut'), [allChanges]);
  const tierOf = useMemo(() => {
    const byId = new Map(ranked.map((r) => [r.change.id, r.tier]));
    return (c: Change) => byId.get(c.id) ?? 3;
  }, [ranked]);
  return { moves, cuts, tierOf };
}
