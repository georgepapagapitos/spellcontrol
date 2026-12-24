/**
 * The local half of the drift refetch (`pull` in the driver). Split out of
 * `index.ts` to keep it under its size ceiling.
 */
import * as estore from './entity-store';
import { unhydratedIds } from './partial-pull';
import { storeRows } from './store-rows';
import { isStale } from './wipe-epoch';

/**
 * After a drift refetch has delivered the whole account: drop the confirmed
 * rows it did not include. Nothing is wiped beforehand, so a refetch that
 * fails partway leaves the device with no less than it had. `before` is each
 * row's rev when the refetch started: a row written since is not stale.
 */
export async function sweepUnseen(
  before: Map<string, number>,
  seen: Set<string>,
  epoch: number
): Promise<void> {
  const held = await storeRows(estore.ALL_KINDS);
  for (const kind of estore.ALL_KINDS) {
    const gone = (await estore.getAllLive(kind))
      .filter((r) => !seen.has(`${kind}:${r.id}`) && before.get(`${kind}:${r.id}`) === r.rev)
      .map((r) => r.id);
    if (gone.length === 0) continue;
    if (isStale(epoch)) return;
    for (const id of gone) unhydratedIds.set(`${kind}:${id}`, held.get(`${kind}:${id}`));
    await estore.deleteMany(kind, gone);
  }
}

/** `kind:id` → rev of every row the server has confirmed. */
export async function confirmedRevs(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const kind of estore.ALL_KINDS) {
    for (const r of await estore.getAllLive(kind)) {
      if (r.rev > 0) out.set(`${kind}:${r.id}`, r.rev);
    }
  }
  return out;
}
