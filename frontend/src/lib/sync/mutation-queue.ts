/**
 * Durable FIFO queue of pending sync mutations. The store mutators enqueue
 * `{ op, kind, id, data?, importId? }` records right after they update
 * in-memory state; the sync driver drains the queue with `peekBatch` and
 * `ack` after a successful POST. Survives a reload so a mutation issued
 * offline is still pushed on the next online window.
 *
 * One IndexedDB object store, keyed by an auto-incrementing integer (`seq`)
 * so ordering is preserved. Operations sit in the queue regardless of which
 * user is authed — the driver guarantees it only fires push() while a
 * session is active.
 */

import { openDB, type IDBPDatabase } from 'idb';
import { openWithoutBfcache } from '@/lib/util/idb-open';
import type { EntityKind } from './entity-store';
import { isForeignSession } from './device-session';
import { writeFence } from './wipe-epoch';

export type { EntityKind };

const DB_NAME = 'spellcontrol-sync-queue';
const DB_VERSION = 1;
const STORE_NAME = 'pending';

/**
 * Card-only: the (scryfallId, finish) printing group a mutation belongs to,
 * set only when the mutation is a cardinality change (a brand-new copy
 * joining an already-owned group, or a copy being removed) — see the E129
 * reject-stale check in sync.ts's persistKind/buildOutbound. Baked in at
 * enqueue time because it's an immutable identity fact (a copyId's printing
 * never changes), unlike the mutable baseline buildOutbound re-derives at
 * send time.
 */
export interface CardGroup {
  scryfallId: string;
  finish: string;
}

export type Mutation =
  | {
      op: 'upsert';
      kind: EntityKind;
      id: string;
      data: unknown;
      importId?: string;
      clientRev?: number;
      cardGroup?: CardGroup;
    }
  | {
      op: 'delete';
      kind: EntityKind;
      id: string;
      cardGroup?: CardGroup;
      /**
       * The server rev the deleted row carried locally (E129). A card delete is
       * hard-removed from IDB before the batch is built, so this is the only
       * record that the copy WAS a confirmed member of its printing group —
       * buildOutbound folds it back into the group's baseline. 0/absent means
       * the row never reached the server and belongs in no baseline.
       */
      syncedRev?: number;
    };

export interface QueuedMutation {
  /** Auto-assigned by IDB. Strictly increasing. */
  seq: number;
  m: Mutation;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openWithoutBfcache(() =>
      openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'seq', autoIncrement: true });
          }
        },
      })
    ).catch((err: unknown) => {
      // Same as entity-store: never cache a failed open (E1124).
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

/** Test-only — drop the cached promise so the next call reopens. */
export function _resetDbPromiseForTests(): void {
  dbPromise = null;
}

/**
 * A readwrite transaction on the queue, or null when a wipe began after the
 * write was asked for, or is running: what it holds is the last account's, and
 * would be sent as the next one's. `fence` is taken before any await.
 */
async function writeTx(fence: () => boolean) {
  const db = await getDB();
  return fence() ? db.transaction(STORE_NAME, 'readwrite') : null;
}

/**
 * Coalesce: if the latest queued entry targets the same (kind, id) as `m`,
 * replace it instead of appending. Cheap to do, dramatically shrinks the
 * queue when a user is rapidly editing the same row (e.g. adjusting a
 * deck slot's quantity). The semantics still hold — a later op replaces an
 * earlier one at the same target — and we'd send only the latest anyway.
 *
 * NOT applied across a delete: an `upsert → delete` pair on the same target
 * stays as two entries because the server-side cascade behavior for `delete`
 * (cards under an import etc.) shouldn't be smuggled into an "upsert".
 */
export async function enqueue(m: Mutation): Promise<void> {
  // A tab another tab has taken the device from queues nothing (E1127): its
  // queued work would drain into whoever holds the device now.
  if (isForeignSession()) return;
  const tx = await writeTx(writeFence());
  if (!tx) return;
  // Peek the last entry by walking the cursor in reverse.
  const cursor = await tx.store.openCursor(null, 'prev');
  if (cursor && cursor.value) {
    const last = cursor.value as QueuedMutation;
    if (
      last.m.op === 'upsert' &&
      m.op === 'upsert' &&
      last.m.kind === m.kind &&
      last.m.id === m.id
    ) {
      const next =
        last.m.kind === 'deck' && last.m.clientRev !== undefined
          ? { ...m, clientRev: last.m.clientRev }
          : m;
      await cursor.update({ seq: last.seq, m: next });
      await tx.done;
      return;
    }
  }
  await tx.store.add({ m });
  await tx.done;
}

/** Enqueue many ops atomically. Used for bulk mutations (clear / import). */
export async function enqueueBatch(ms: Mutation[]): Promise<void> {
  if (ms.length === 0 || isForeignSession()) return;
  const tx = await writeTx(writeFence());
  if (!tx) return;
  for (const m of ms) await tx.store.add({ m });
  await tx.done;
}

/**
 * Read up to `limit` queued mutations in FIFO order without removing them: one
 * request's worth. It stops before a card change queued after an import's
 * deletion (a later save, such as its Undo): in one request the server deletes
 * every card under the import last, the ones just restored included.
 */
export async function peekBatch(limit: number): Promise<QueuedMutation[]> {
  if (limit <= 0) return [];
  const db = await getDB();
  const out: QueuedMutation[] = [];
  let cursor = await db.transaction(STORE_NAME, 'readonly').store.openCursor();
  let importDeleted = false;
  while (cursor && out.length < limit) {
    const { m } = cursor.value as QueuedMutation;
    if (importDeleted && m.kind === 'card') break;
    importDeleted ||= m.kind === 'import' && m.op === 'delete';
    out.push(cursor.value as QueuedMutation);
    cursor = await cursor.continue();
  }
  return out;
}

/** `kind:id` of every row with a change still queued: the queue sends those. */
export async function queuedRows(): Promise<Set<string>> {
  const db = await getDB();
  return new Set((await db.getAll(STORE_NAME)).map(({ m }) => `${m.kind}:${m.id}`));
}

/** The removals still queued. The server may or may not have taken them. */
export async function queuedDeletes(): Promise<Mutation[]> {
  const db = await getDB();
  return (await db.getAll(STORE_NAME)).map(({ m }) => m).filter((m) => m.op === 'delete');
}

/**
 * Drop what is queued for these `kind:id` rows: something newer has taken over.
 * Of the rows in `removals`, only a queued removal.
 */
export async function dropRows(
  keys: ReadonlySet<string>,
  removals: ReadonlySet<string> = new Set()
): Promise<void> {
  if (keys.size === 0 && removals.size === 0) return;
  const tx = await writeTx(writeFence());
  if (!tx) return;
  let cursor = await tx.store.openCursor();
  while (cursor) {
    const { m } = cursor.value as QueuedMutation;
    const key = `${m.kind}:${m.id}`;
    if (keys.has(key) || (m.op === 'delete' && removals.has(key))) await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.done;
}

/** Remove the named seq entries (drained on a successful push). */
export async function ack(seqs: number[]): Promise<void> {
  if (seqs.length === 0) return;
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  await Promise.all(seqs.map((s) => tx.store.delete(s)));
  await tx.done;
}

/** Number of queued ops. Cheap, used as an "anything to push?" signal. */
export async function size(): Promise<number> {
  const db = await getDB();
  return db.count(STORE_NAME);
}

/**
 * Drop every queued mutation targeting the named kinds. After a server-side
 * clear, a queued upsert for a card that no longer exists would resurrect it on
 * the next drain — the clear is authoritative, so those ops are obsolete.
 */
export async function dropKinds(kinds: EntityKind[]): Promise<void> {
  if (kinds.length === 0) return;
  const set = new Set<EntityKind>(kinds);
  const tx = await writeTx(writeFence());
  if (!tx) return;
  let cursor = await tx.store.openCursor();
  while (cursor) {
    if (set.has((cursor.value as QueuedMutation).m.kind)) await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.done;
}

/** Drop the entire queue. Logout, account switch, boot wipe. */
export async function clear(): Promise<void> {
  const db = await getDB();
  await db.clear(STORE_NAME);
}
