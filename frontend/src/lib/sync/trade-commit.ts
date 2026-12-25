/**
 * The one write that settles a trade: the card changes, the binders they
 * re-file and the server's "settled" mark commit together, or none does
 * (backend trades/settle-claim.ts). Nothing on this device changes until the
 * server has taken it, and then it arrives through a pull like any other change.
 */
import { pushSync } from '@/lib/account/auth-api';
import type { BinderDef, EnrichedCard } from '@/types/index';
import { stripCardPrice } from './card-rows';
import { dropRows } from './mutation-queue';
import { confirmDeviceSession } from './entity-store';
import { takeSaveTurn } from './held-rows';
import { inWriteChain, pullToEnd } from './index';
import { isStale } from './wipe-epoch';

export type TradeCommit =
  | 'done'
  /** Settled before, by another tab or device. Nothing was written. */
  | 'already'
  /** A row the plan changes was already gone. Nothing was written: plan again. */
  | 'stale'
  /** This device's collection or binders moved since the plan. Nothing sent. */
  | 'changed'
  /** The session the plan was made in is over. Nothing sent. */
  | 'abandoned'
  /** The server predates the claim: it took the rows but recorded no mark. */
  | 'unclaimed';

/**
 * Bring this device level with the server: its own saves out, news in. False
 * when the server's end wasn't reached: what the stores hold is then not
 * something to plan from.
 */
export async function catchUp(): Promise<boolean> {
  // A save already begun (a Replace) may still be on its way to the chain.
  for (const kind of ['card', 'binder'] as const) (await takeSaveTurn(kind))();
  await inWriteChain(async () => {});
  return pullToEnd();
}

export interface TradeWrite {
  offerId: string;
  counterpartyId: string;
  added: readonly EnrichedCard[];
  removedIds: readonly string[];
  /** Binders whose pins the change re-points. */
  binders: readonly BinderDef[];
}

/**
 * Goes in line with every other write-through, so a clear or a Replace can't
 * land in the middle of it. `session` is the wipe epoch the plan was made in,
 * and `unchanged` says the stores still hold what it was made from. Throws when
 * the server could not be reached or refused it.
 */
export function commitTradeRows(
  write: TradeWrite,
  session: number,
  unchanged: () => boolean
): Promise<TradeCommit> {
  return inWriteChain(async () => {
    // The checks every write-through makes: never write for an ended session.
    if (isStale(session) || !(await confirmDeviceSession()) || isStale(session)) {
      return 'abandoned';
    }
    if (!unchanged()) return 'changed';
    const body = {
      upserts: [
        ...write.added.map((c) => ({
          kind: 'card' as const,
          id: c.copyId,
          data: stripCardPrice(c),
          importId: '',
        })),
        ...write.binders.map((b) => ({ kind: 'binder' as const, id: b.id, data: b })),
      ],
      deletions: write.removedIds.map((id) => ({ kind: 'card' as const, id })),
      settleTrade: { offerId: write.offerId, counterpartyId: write.counterpartyId },
    };
    const result = await pushSync(body);
    // Anything still queued for these rows is older: sent later, it would hand
    // back a traded card.
    if (result.settle === 'done' || result.settle === undefined) {
      await dropRows(new Set([...body.upserts, ...body.deletions].map((m) => `${m.kind}:${m.id}`)));
    }
    return result.settle ?? 'unclaimed';
  });
}
