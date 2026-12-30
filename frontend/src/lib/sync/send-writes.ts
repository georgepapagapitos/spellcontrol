/**
 * The send half of a save: what each kind wrote to the device goes out as one
 * ordered list. Split out of the driver (`index.ts`) to keep it under its size
 * ceiling.
 */
import * as estore from './entity-store';
import type { EntityKind, StoredRow } from './entity-store';
import type { Mutation } from './mutation-queue';
import { isStale } from './wipe-epoch';

/** What one kind of a save wrote to the device and still has to send. */
export interface Written {
  muts: Mutation[];
  /** The rows as they were, the revert snapshot for a delete that fails. */
  priors: Map<string, StoredRow | undefined>;
}

/** One kind of a save, under way (`startWrite` in the driver). */
export interface KindWrite {
  kind: EntityKind;
  written: Promise<Written>;
  /** Lets the next save of this kind read IndexedDB. */
  release: () => Promise<void>;
  /** Nothing is known to have been saved: the next save must write these. */
  failed: () => void;
}

/** Hands a list to the server, or to the queue. `pushed` settles with the push. */
type Send = (muts: Mutation[], priors: Written['priors']) => Promise<{ pushed?: Promise<void> }>;

/**
 * Send what one save wrote, the kinds in the order given.
 *
 * THE ORDER IS THE CONTRACT: a save's card changes go before its import
 * changes. Deleting an import deletes every card under it on the server, so a
 * Replace (or its Undo) that sent the import first had its printing checks
 * name copies the cascade had just removed: the new copies were refused and
 * the collection was lost. One list keeps the order however long each kind's
 * IndexedDB work takes and however many requests it is cut into, and it stops
 * at the first request that fails.
 */
export async function sendWrites(
  writes: KindWrite[],
  epoch: number,
  detachPush: boolean | undefined,
  send: Send
): Promise<PromiseSettledResult<Written>[]> {
  const results = await Promise.allSettled(writes.map((w) => w.written));
  const muts: Mutation[] = [];
  const priors: Written['priors'] = new Map();
  const cardsFailed = results.some((r, i) => r.status === 'rejected' && writes[i].kind === 'card');
  const release = () => Promise.all(writes.map((w) => w.release()));
  try {
    for (const r of results) {
      if (r.status === 'rejected') continue;
      for (const [key, row] of r.value.priors) priors.set(key, row);
      for (const m of r.value.muts) {
        // The cards that were to replace an import's never got written, so
        // deleting it would take the only copies there are. Put it back.
        if (cardsFailed && m.kind === 'import' && m.op === 'delete') {
          const prior = priors.get(`import:${m.id}`);
          if (prior && !isStale(epoch)) await estore.putMany('import', [prior]);
          continue;
        }
        muts.push(m);
      }
    }
    if (muts.length > 0 && !isStale(epoch)) {
      const { pushed } = await send(muts, priors);
      await release();
      if (!detachPush) await pushed;
    }
  } catch (err) {
    for (const w of writes) w.failed();
    throw err;
  } finally {
    await release();
  }
  return results;
}
