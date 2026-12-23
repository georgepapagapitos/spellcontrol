/**
 * Has this device drifted out of agreement with the account? (E291)
 *
 * A delta pull only ever returns rows newer than the cursor, so a row that
 * stayed at its old rev while the cursor moved past it — an earlier push the
 * server rejected, for instance — is never re-delivered and vanishes from this
 * device with no way back. One account held 36,883 live cards while its app
 * showed 500 and could not act on the rest. Nothing detected it, because
 * nothing ever compared the two. This does.
 *
 * A count is only as fresh as the page that carried it. A save made since (on a
 * slow pull, or by another tab) reads as drift and cost a refetch of the whole
 * account (E1200), so a mismatch is believed only when a second count agrees
 * and nothing here changed while it was fetched. A stranded device does not
 * change by itself, so it still fails both.
 *
 * Split out of the driver (`index.ts`) to keep it under its size ceiling.
 */
import { logger } from '@/lib/util/logger';
import * as estore from './entity-store';
import type { EntityKind } from './entity-store';

export type KindCounts = Partial<Record<EntityKind, number>>;

/** The first kind whose live rows here differ in number from `server`. */
async function mismatch(server: KindCounts): Promise<string | null> {
  for (const kind of estore.ALL_KINDS) {
    const count = server[kind];
    if (count === undefined) continue; // older server build — nothing to check
    const local = await estore.countLive(kind);
    if (local !== count)
      return `local ${kind} count disagrees with the server (local ${local}, server ${count})`;
  }
  return null;
}

const localCounts = async (): Promise<string> =>
  (await Promise.all(estore.ALL_KINDS.map((k) => estore.countLive(k)))).join();

export async function hasDriftedFromServer(
  counts: KindCounts,
  /** Unsent or in-flight writes: the counts SHOULD differ. */
  unsent: () => Promise<boolean>,
  /** A second look at the server: another pull, which also applies its rows. */
  recount: () => Promise<KindCounts | undefined>
): Promise<boolean> {
  if ((await unsent()) || !(await mismatch(counts))) return false;
  const before = await localCounts();
  const again = await recount();
  if (!again) return false;
  const found = await mismatch(again);
  if (!found || (await unsent()) || (await localCounts()) !== before) return false;
  logger.warn(`[sync] ${found}`);
  return true;
}
