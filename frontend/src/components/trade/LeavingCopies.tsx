import './LeavingCopies.css';
import { useDeferredValue, useMemo } from 'react';
import { RemovalLines } from '@/components/collection/RemovalLines';
import { useAllocations } from '@/lib/collection/allocations';
import { collectionIndex, copiesOfOracle, copiesOfPrinting } from '@/lib/collection/derived';
import { leavingLines, pinnedCopies } from '@/lib/collection/removal-order';
import { describeMismatch, planSettlement } from '@/lib/trade/trade-settlement';
import type { TradeCard } from '@/lib/trade/trades-client';
import { useCollectionStore } from '@/store/collection';

const NONE: string[] = [];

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
          ...copiesOfOracle(cards, g.oracleId),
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

  // The live region is in the page, empty, before anything is put in it, or a
  // screen reader may never announce it.
  const announced = useDeferredValue(differs, NONE);

  return (
    <div className="trade-leaving">
      {count > 0 && <RemovalLines count={count} lines={lines} title={title} />}
      <div role="status">
        {announced.map((line) => (
          <p key={line} className="trade-leaving-differs">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
