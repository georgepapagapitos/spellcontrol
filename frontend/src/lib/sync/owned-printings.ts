/**
 * Which of the printings new copies would join the device already holds a
 * confirmed copy of: what `confirmedGroupCounts` answered from a read of the
 * whole card store on every save (E1209). Only "at least one" is asked of it
 * (`upsertMutation`), so a copy the tab knows of settles it from that one row.
 */
import { cardGroupIdentity, cardGroupKeyStr, confirmedGroupCounts } from './card-rows';
import * as estore from './entity-store';
import { heldIds } from './held-rows';

/** Past this many rows to look up, read the store once instead. */
const LOOKUP_MAX = 200;

const printingOf = (card: unknown): string | undefined => {
  const g = cardGroupIdentity(card);
  return g ? cardGroupKeyStr(g) : undefined;
};

export async function ownedPrintings(
  added: readonly unknown[],
  /** Stored rows already read: they count like any other. */
  read: estore.StoredRow[],
  /** `read` is the whole store, so there is nothing left to look up. */
  whole = false
): Promise<Map<string, number>> {
  const counts = confirmedGroupCounts(read);
  if (whole) return counts;
  const wanted = () =>
    new Set(added.map(printingOf).filter((k): k is string => k !== undefined && !counts.has(k)));
  let missing = wanted();
  if (missing.size === 0) return counts;
  if (added.length <= LOOKUP_MAX) {
    const ids = heldIds('card', (row) => missing.has(printingOf(row) ?? ''));
    if (ids.length <= LOOKUP_MAX) {
      for (const [k, n] of confirmedGroupCounts(await estore.getLive('card', ids)))
        counts.set(k, n);
      missing = wanted();
      if (missing.size === 0) return counts;
    }
  }
  // Not found among the rows the tab knows: another tab may have written one,
  // and only the whole store can say none did.
  return confirmedGroupCounts(await estore.getAllLive('card'));
}
