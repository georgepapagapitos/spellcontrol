/**
 * Per-entity IndexedDB shape. One object store per kind (imports / cards /
 * binders / decks / games / lists), each keyed by the entity's id. Replaces
 * the legacy single-blob `spellcontrol` DB whose whole-snapshot reads/writes
 * forced the sync layer into all-or-nothing semantics.
 *
 * Every row also carries the canonical server `rev` and a `deletedAt`
 * tombstone marker so:
 *   - the sync driver can rehydrate the in-memory stores from local state
 *     after a cold start (live rows only),
 *   - the cursor it advances corresponds to "the rev I have locally," and
 *   - a tombstone pulled from the server can be applied as a no-content
 *     row that filters out of any "live rows" read.
 *
 * The `rev` index speeds up the (rare) "recompute the latest rev I have"
 * boot path; the primary key is `id` so per-row reads remain O(1).
 */

import { openDB, type IDBPDatabase } from 'idb';
import { openWithoutBfcache } from '@/lib/util/idb-open';
import { logger } from '@/lib/util/logger';
import {
  acceptStamps,
  hasAdoptedStamps,
  isForeignSession,
  noteStampStored,
  rotateDeviceSession,
  setDeviceSessionCheck,
} from './device-session';

const DB_NAME = 'spellcontrol-sync';
const DB_VERSION = 2;

export type EntityKind = 'import' | 'card' | 'binder' | 'deck' | 'game' | 'list' | 'cube';

const STORE_NAMES: Record<EntityKind, string> = {
  import: 'imports',
  card: 'cards',
  binder: 'binders',
  deck: 'decks',
  game: 'games',
  list: 'lists',
  cube: 'cubes',
};

export const ALL_KINDS: EntityKind[] = ['import', 'card', 'binder', 'deck', 'game', 'list', 'cube'];

/**
 * The kinds the driver hydrates and re-sends. 'game' is not one: its old rows
 * stay in the schema but are never read back or pushed again.
 */
export const SYNCED_KINDS = ['card', 'import', 'list', 'binder', 'deck', 'cube'] as const;
export type SyncedKind = (typeof SYNCED_KINDS)[number];

export interface StoredRow {
  id: string;
  /** Entity payload — null when the row is a tombstone. */
  data: unknown;
  rev: number;
  /**
   * Last server rev this row was based on before a local edit dirtied it.
   * `rev` is reset to 0 for pending writes, so reject-stale deck pushes need a
   * separate base rev that survives the local edit.
   */
  syncedRev?: number;
  /**
   * With rev 0: the app's own rewrite (allocation re-matching, say), not the
   * person's edit, so a newer server row still replaces it (E1205).
   */
  derived?: boolean;
  /**
   * With rev 0: the newest row the pull delivered while this write was
   * unacknowledged. Applied or dropped once the server answers (E1205).
   */
  held?: StoredRow;
  /** ms epoch; null on live rows. */
  deletedAt: number | null;
  /** Only set on card rows. */
  importId?: string;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openWithoutBfcache(() =>
      openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
          for (const name of Object.values(STORE_NAMES)) {
            if (!db.objectStoreNames.contains(name)) {
              const store = db.createObjectStore(name, { keyPath: 'id' });
              store.createIndex('rev', 'rev');
              store.createIndex('deletedAt', 'deletedAt');
              if (name === STORE_NAMES.card) {
                store.createIndex('importId', 'importId');
              }
            }
          }
        },
      })
    ).catch((err: unknown) => {
      // A failed open must not be cached: every later call would fail with
      // it, and a blocked moment would last the whole session (E1124).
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

function storeName(kind: EntityKind): string {
  return STORE_NAMES[kind];
}

/**
 * The device-session stamp (E1125, see `device-session.ts`). Every object
 * store carries its own copy as a tombstone-shaped row, so a row write checks
 * the stamp inside its own single-store transaction (no extra store in its
 * scope, so a big card import never queues a deck save behind it), and every
 * live-row read, count and unsynced scan already skips it. This build writes
 * every copy in one transaction, but copies can still go missing: a tab on a
 * build from before stamps clears a store (Clear collection clears three,
 * sign-out clears all) without writing one back. A partial loss is healed and
 * a full one is a hand-over (`gatedTx`, `acceptStamps`); boot puts the newest
 * copy back into every store, or writes one where there is none
 * (`adoptAtBoot`).
 *
 * A separate object store would need a database version bump, and a tab still
 * running the previous build never closes its connection, so the new build's
 * open would hang until that tab closed (the E588 failure mode).
 */
const STAMP_ID = '\u0000device-session';
const ALL_STORES = Object.values(STORE_NAMES);

interface StampRow {
  id: string;
  data: null;
  rev: 0;
  deletedAt: 1;
  stamp: string;
  /** When the hand-over wrote it: boot keeps the newest when copies differ. */
  at: number;
}

function stampRow(stamp: string, at = Date.now()): StampRow {
  return { id: STAMP_ID, data: null, rev: 0, deletedAt: 1, stamp, at };
}

interface StoreSource {
  objectStore(name: string): { get(key: string): Promise<unknown> };
}

/** The stamp copies present in `names`, newest first. */
async function readCopies(tx: StoreSource, names: string[]): Promise<StampRow[]> {
  const rows = await Promise.all(names.map((n) => tx.objectStore(n).get(STAMP_ID)));
  return (rows.filter(Boolean) as StampRow[]).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/**
 * A readwrite transaction over `names` that has already checked the stamp
 * copies inside itself. Null, with the transaction aborted and this tab marked
 * foreign, when another tab has handed the device over: nothing this tab
 * writes from then on can land, even if its message hasn't arrived.
 *
 * The usual write reads only its own store's copy. A copy missing there is
 * judged across every store, in a transaction over all of them that then
 * takes the write (`acceptStamps` has the rules): a full wipe is foreign, a
 * partial one is healed by putting the held copy back where it is missing.
 */
async function gatedTx(names: string[]) {
  // A write before this tab's boot check (rare outside tests) adopts as boot
  // does, so it isn't judged against a device it never looked at.
  if (!hasAdoptedStamps()) await adoptAtBoot().catch(() => false);
  const db = await getDB();
  let scope = names;
  let tx = db.transaction(scope, 'readwrite');
  let copies = await readCopies(tx, scope);
  if (copies.length < scope.length && scope.length < ALL_STORES.length) {
    tx.abort();
    await tx.done.catch(() => {});
    scope = ALL_STORES;
    tx = db.transaction(scope, 'readwrite');
    copies = await readCopies(tx, scope);
  }
  const everyCopyMissing = scope.length === ALL_STORES.length && copies.length === 0;
  if (
    !acceptStamps(
      copies.map((c) => c.stamp),
      everyCopyMissing
    )
  ) {
    tx.abort();
    await tx.done.catch(() => {});
    logger.warn('[entity-store] another tab signed this device in or out; write skipped');
    return null;
  }
  const newest = copies[0];
  if (newest && copies.length < scope.length) {
    await Promise.all(scope.map((n) => tx.objectStore(n).put(newest)));
  }
  return { tx, newest };
}

/**
 * Store a sign-in's new stamp in every store, only if no copy is another
 * tab's (compare and set). False when another tab handed the device over
 * first: this tab is foreign then, and its own hand-over never happened.
 */
export async function stampDeviceSession(stamp: string): Promise<boolean> {
  const gated = await gatedTx(ALL_STORES);
  if (!gated) return false;
  const row = stampRow(stamp);
  await Promise.all(ALL_STORES.map((n) => gated.tx.objectStore(n).put(row)));
  await gated.tx.done;
  noteStampStored();
  return true;
}

/** The newest stored stamp, read only: nothing is adopted or compared. */
export async function readDeviceStamp(): Promise<string> {
  const db = await getDB();
  const copies = await readCopies(db.transaction(ALL_STORES, 'readonly'), ALL_STORES);
  return copies[0]?.stamp ?? '';
}

/**
 * Boot: adopt the newest copy, and put it back into every store that lacks
 * it or holds an older one, in one transaction, so every later write of this
 * tab and of the others finds the same stamp. A device with no copy at all
 * gets a fresh one, so from then on every copy missing can only mean a wipe.
 * The transaction spans every store, so two tabs booting together can't both
 * write one: the second reads the first's.
 */
async function adoptAtBoot(): Promise<boolean> {
  const db = await getDB();
  const tx = db.transaction(ALL_STORES, 'readwrite');
  const copies = await readCopies(tx, ALL_STORES);
  const newest = copies[0] ?? stampRow(rotateDeviceSession());
  if (copies.length < ALL_STORES.length || copies.some((c) => c.stamp !== newest.stamp)) {
    await Promise.all(ALL_STORES.map((n) => tx.objectStore(n).put(newest)));
  }
  await tx.done;
  return acceptStamps([newest.stamp]);
}

/**
 * Check the stored stamps against this tab (see `acceptStamps`); the first
 * call adopts them. False means another tab handed the device over and this
 * one is reloading. Stamps that can't be read prove nothing either way, so
 * they count as unchanged.
 */
export async function confirmDeviceSession(): Promise<boolean> {
  try {
    if (!hasAdoptedStamps()) return await adoptAtBoot();
    const db = await getDB();
    const copies = await readCopies(db.transaction(ALL_STORES, 'readonly'), ALL_STORES);
    return acceptStamps(
      copies.map((c) => c.stamp),
      copies.length === 0
    );
  } catch {
    return !isForeignSession();
  }
}

setDeviceSessionCheck(() => void confirmDeviceSession());

/** Read every live (non-tombstoned) row for a kind. */
export async function getAllLive(kind: EntityKind): Promise<StoredRow[]> {
  const db = await getDB();
  const rows = (await db.getAll(storeName(kind))) as StoredRow[];
  return rows.filter((r) => r.deletedAt == null);
}

/**
 * Number of live rows for a kind, without materializing any of them.
 *
 * IndexedDB does not index a record whose key-path value is null, so the
 * `deletedAt` index contains exactly the tombstones — total minus that is the
 * live count. Two counts instead of deserializing a 13k-row store, which
 * matters because this runs on every completed pull.
 */
export async function countLive(kind: EntityKind): Promise<number> {
  const db = await getDB();
  const tx = db.transaction(storeName(kind), 'readonly');
  const [total, tombstones] = await Promise.all([
    tx.store.count(),
    tx.store.index('deletedAt').count(),
  ]);
  await tx.done;
  return total - tombstones;
}

/**
 * A live row that never reached the server: what a retry would send. Shared
 * with the driver's own scan (`hydratedUnsyncedIds`) so the two can't
 * disagree. A rev-0 tombstone (a rejected brand-new row) is not one.
 */
export function isLocalOnly(row: StoredRow): boolean {
  return row.deletedAt == null && row.rev <= 0;
}

/** Writes and tombstones of the person's own the server has not acknowledged. */
export async function unackedRows(kind: EntityKind): Promise<StoredRow[]> {
  const db = await getDB();
  const rows = (await db.getAllFromIndex(
    storeName(kind),
    'rev',
    IDBKeyRange.upperBound(0)
  )) as StoredRow[];
  // The device-session stamp kept in every store is a rev 0 row too.
  return rows.filter((r) => r.id !== STAMP_ID);
}

/**
 * `rewriteMany` for a pulled page whose revs run from `lowest` to `highest`.
 * `build` is given the stored row only where the answer can depend on it: one
 * unacknowledged, or at a rev inside that span. A row newer than the whole page
 * is left alone and only its key is read, so a page costs about a page of rows
 * however many newer ones the device holds (its own pushed rows, in a catch-up).
 */
export async function rewritePulled(
  kind: EntityKind,
  ids: string[],
  lowest: number,
  highest: number,
  build: (id: string, stored: StoredRow | undefined) => StoredRow | undefined
): Promise<void> {
  if (ids.length === 0) return;
  const gated = await gatedTx([storeName(kind)]);
  if (!gated) return;
  const { tx } = gated;
  const store = tx.objectStore(storeName(kind));
  const byRev = store.index('rev');
  const [unacked, within, newer] = await Promise.all([
    byRev.getAll(IDBKeyRange.upperBound(0)) as Promise<StoredRow[]>,
    byRev.getAll(IDBKeyRange.bound(lowest, highest)) as Promise<StoredRow[]>,
    byRev.getAllKeys(IDBKeyRange.lowerBound(highest, true)),
  ]);
  const known = new Map([...unacked, ...within].map((r) => [r.id, r]));
  const past = new Set(newer);
  await Promise.all(
    ids.map(async (id) => {
      if (past.has(id)) return;
      const row = build(id, known.get(id));
      if (row) await store.put(row);
    })
  );
  await tx.done;
}

/**
 * Local-only rows (`isLocalOnly`) in every synced kind, read through the
 * existing `rev` index so only rev-0 rows are touched, never the whole store.
 * Unlike the driver's in-memory sets it also sees rows another tab left.
 */
export async function countLocalOnly(): Promise<number> {
  const db = await getDB();
  let n = 0;
  for (const kind of SYNCED_KINDS) {
    const rows = (await db.getAllFromIndex(
      storeName(kind),
      'rev',
      IDBKeyRange.upperBound(0)
    )) as StoredRow[];
    n += rows.filter(isLocalOnly).length;
  }
  return n;
}

/** Read a single row by id, including tombstones (rare; mostly for tests). */
export async function getById(kind: EntityKind, id: string): Promise<StoredRow | undefined> {
  const db = await getDB();
  return (await db.get(storeName(kind), id)) as StoredRow | undefined;
}

/** Bulk upsert. Each row replaces any prior row with the same id. */
export async function putMany(kind: EntityKind, rows: StoredRow[]): Promise<void> {
  if (rows.length === 0) return;
  const gated = await gatedTx([storeName(kind)]);
  if (!gated) return;
  const { tx } = gated;
  const store = tx.objectStore(storeName(kind));
  await Promise.all(rows.map((r) => store.put(r)));
  await tx.done;
}

/**
 * Apply many tombstones in ONE transaction per kind. Applying server deletions
 * one-at-a-time opened a fresh IDB transaction per row, which crawled when a
 * delta carried thousands of tombstones (large/heavily-edited accounts catching up).
 */
export async function putTombstones(
  kind: EntityKind,
  rows: Array<{ id: string; rev: number; deletedAt: number }>
): Promise<void> {
  if (rows.length === 0) return;
  const gated = await gatedTx([storeName(kind)]);
  if (!gated) return;
  const { tx } = gated;
  const store = tx.objectStore(storeName(kind));
  await Promise.all(
    rows.map((r) => store.put({ id: r.id, data: null, rev: r.rev, deletedAt: r.deletedAt }))
  );
  await tx.done;
}

/** Hard-delete a row by id. Used on logout / boot wipe, not on tombstone apply. */
/**
 * `putMany` where each row is built from what is stored now, in the same
 * transaction: no other write lands between. `build` must not await.
 */
export async function rewriteMany(
  kind: EntityKind,
  ids: string[],
  build: (id: string, stored: StoredRow | undefined) => StoredRow | undefined
): Promise<void> {
  if (ids.length === 0) return;
  const gated = await gatedTx([storeName(kind)]);
  if (!gated) return;
  const { tx } = gated;
  const store = tx.objectStore(storeName(kind));
  // A bulk write asks once which rows exist, so a page of new ones costs no
  // reads, and reads the store in one go when it is rewriting much of it: a get
  // per row is what a 10,000 card edit paid for.
  const there = ids.length > 200 ? new Set(await store.getAllKeys()) : undefined;
  const all =
    there && ids.filter((id) => there.has(id)).length * 4 > there.size
      ? new Map(((await store.getAll()) as StoredRow[]).map((r) => [r.id, r]))
      : undefined;
  const read = async (id: string): Promise<StoredRow | undefined> => {
    if (all) return all.get(id);
    if (there && !there.has(id)) return undefined;
    return (await store.get(id)) as StoredRow | undefined;
  };
  await Promise.all(
    ids.map(async (id) => {
      const row = build(id, await read(id));
      if (row) await store.put(row);
    })
  );
  await tx.done;
}

/**
 * The person's delete: a tombstone the server has not acknowledged (rev 0), so
 * a row already on its way here can't bring it back (E1205).
 */
export async function markDeleted(kind: EntityKind, ids: string[]): Promise<void> {
  const deletedAt = Date.now();
  await rewriteMany(kind, ids, (id, row) =>
    row
      ? {
          id,
          data: null,
          rev: 0,
          syncedRev: row.syncedRev ?? Math.max(row.rev, 0),
          deletedAt,
          held: row.held,
        }
      : undefined
  );
}

export async function deleteMany(kind: EntityKind, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const gated = await gatedTx([storeName(kind)]);
  if (!gated) return;
  const { tx } = gated;
  const store = tx.objectStore(storeName(kind));
  await Promise.all(ids.map((id) => store.delete(id)));
  await tx.done;
}

/** Drop every row of the named kinds. Used by the server-side collection clear. */
export async function wipeKinds(kinds: EntityKind[]): Promise<void> {
  if (kinds.length === 0) return;
  const names = kinds.map(storeName);
  const gated = await gatedTx(names);
  if (!gated) return;
  const { tx, newest } = gated;
  await Promise.all(names.map((n) => tx.objectStore(n).clear()));
  // The clear took each store's copy of the stamp with it: put back the one
  // that was there (none stays none).
  if (newest) await Promise.all(names.map((n) => tx.objectStore(n).put(newest)));
  await tx.done;
}

/**
 * Drop every row in every store. Used by logout / boot wipe. The stamp
 * survives it, or is replaced by `stamp` in the same transaction (a sign-out's
 * hand-over), so no other tab's write can land between the two. Throws when
 * another tab already handed the device over: this tab's wipe could destroy
 * what the next account wrote, and the reload it starts retries the marker.
 */
export async function wipeAll(stamp?: string): Promise<void> {
  const gated = await gatedTx(ALL_STORES);
  if (!gated) throw new Error('[entity-store] wipe skipped: another tab owns this device now');
  const { tx } = gated;
  await Promise.all(ALL_STORES.map((n) => tx.objectStore(n).clear()));
  const next = stamp !== undefined ? stampRow(stamp) : gated.newest;
  if (next) await Promise.all(ALL_STORES.map((n) => tx.objectStore(n).put(next)));
  await tx.done;
  if (next) noteStampStored();
}

/**
 * One-time legacy IDB cleanup. Pre-rewrite, synced data lived in two places:
 *   - `spellcontrol` DB / `collection` store: the cards blob (one record at
 *     key `current`, written by the old `local-cards.ts`).
 *   - `spellcontrol-decks` DB: zustand-persist's IDB storage for the decks
 *     store (`createIndexedDbStorage('spellcontrol-decks')`).
 *
 * After the per-row sync rewrite, both are dead weight — entity-store
 * (`spellcontrol-sync`) is the canonical local cache. Leaving them around
 * means zustand-persist would still hydrate stale decks on every boot,
 * racing sync.ts's rehydrate. Delete both on first boot of the new client.
 * No-op if they're already gone. Safe to remove in a follow-up PR once we
 * can confirm everyone has upgraded.
 */
export async function deleteLegacyDatabasesOnce(): Promise<void> {
  if (typeof indexedDB === 'undefined' || !('deleteDatabase' in indexedDB)) return;
  for (const name of ['spellcontrol', 'spellcontrol-decks']) {
    try {
      indexedDB.deleteDatabase(name);
    } catch (err) {
      logger.warn(`[entity-store] legacy IDB cleanup (${name}) failed (non-fatal):`, err);
    }
  }
}
