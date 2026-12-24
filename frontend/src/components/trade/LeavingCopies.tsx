import './LeavingCopies.css';
import { useMemo } from 'react';
import { RemovalLines } from '@/components/collection/RemovalLines';
import { useAllocations } from '@/lib/collection/allocations';
import { collectionIndex, copiesNamed, copiesOfPrinting } from '@/lib/collection/derived';
import { leavingLines, pinnedCopies } from '@/lib/collection/removal-order';
import { describeMismatch, planSettlement } from '@/lib/trade/trade-settlement';
import type { TradeCard } from '@/lib/trade/trades-client';
import { useCollectionStore } from '@/store/collection';

/**
 * The exact copies a trade takes, named before the person commits to it: the
 * same plan settlement will run (E1238). A copy that is not the kind agreed is
 * called out, never swapped in quietly.
 */
export function LeavingCopies({ give, title }: { give: TradeCard[]; title: string }) {
  const cards = useCollectionStore((s) => s.cards);
  const binders = useCollectionStore((s) => s.binders);
  const allocated = useAllocations();
  const { lines, count, differs } = useMemo(() => {
    const pinned = pinnedCopies(binders);
    // Only the traded cards' own copies: the plan reads them once per copy given.
    const pool = [
      ...new Set(
        give.flatMap((g) => [
          ...copiesNamed(cards, g.name),
          ...g.copies.flatMap((c) => copiesOfPrinting(cards, c.scryfallId)),
        ])
      ),
    ];
    const plan = planSettlement(give, [], pool, allocated, pinned);
    const byId = collectionIndex(cards).byCopyId;
    const leaving = plan.remove.flatMap((r) => byId.get(r.copyId) ?? []);
    return {
      lines: leavingLines(leaving, { allocated, pinned }),
      count: leaving.length,
      differs: [...new Set(plan.differs.map(describeMismatch))],
    };
  }, [give, cards, binders, allocated]);

  if (count === 0) return null;
  return (
    <div className="trade-leaving">
      <RemovalLines count={count} lines={lines} title={title} />
      <div role="status">
        {differs.map((line) => (
          <p key={line} className="trade-leaving-differs">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
