/**
 * The one write that settles a trade: the card changes and the server's
 * "settled" mark commit together, or neither does (backend
 * trades/settle-claim.ts). Nothing on this device changes until the server has
 * taken it, and then it arrives through a pull like any other change.
 */
import { pushSync } from '@/lib/account/auth-api';
import type { EnrichedCard } from '@/types/index';
import { stripCardPrice } from './card-rows';
import { refreshNow, waitForPullQuiescent, writeThroughSettled } from './index';

export type TradeCommit =
  | 'done'
  /** Settled before, by another tab or device. Nothing was written. */
  | 'already'
  /** A copy to hand over was already gone. Nothing was written: plan again. */
  | 'stale'
  /** The server predates the claim: it took the rows but recorded no mark. */
  | 'unclaimed';

/** Bring this device level with the server: unsent writes out, news in. */
export async function catchUp(): Promise<void> {
  await refreshNow();
  await waitForPullQuiescent();
}

/** Throws when the server could not be reached; nothing has changed then. */
export async function commitTradeRows(
  offerId: string,
  added: readonly EnrichedCard[],
  removedIds: readonly string[]
): Promise<TradeCommit> {
  await writeThroughSettled();
  const result = await pushSync({
    upserts: added.map((c) => ({
      kind: 'card',
      id: c.copyId,
      data: stripCardPrice(c),
      importId: '',
    })),
    deletions: removedIds.map((id) => ({ kind: 'card', id })),
    settleTrade: { offerId },
  });
  await catchUp();
  return result.settle ?? 'unclaimed';
}
