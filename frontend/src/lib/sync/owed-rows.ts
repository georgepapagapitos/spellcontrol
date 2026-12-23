/**
 * Changes this device still owes the server that nothing else is sending: a tab
 * closed or reloaded with a request on the wire, or before making it. A live
 * unsent row is found by the hydrate at start; a delete is not, and another
 * tab never looks. Without this the server keeps the row, this device hides it
 * for good, and the change another device made to it stays held (E1205).
 *
 * The person did delete it, so it is sent again, but only after a pull: a row
 * another device has written since comes back instead.
 */
import { baseRevFor } from './card-rows';
import * as estore from './entity-store';
import type { EntityKind, StoredRow } from './entity-store';
import type { Swapped } from './incoming-rows';
import type { Mutation } from './mutation-queue';
import { upsertMutation } from './outbound';

/** `kind:id` of the deletes found at start, sent once a pull has succeeded. */
const orphaned = new Set<string>();

export const clearOrphanedDeletes = (): void => orphaned.clear();

/** At start, before anything here can be in flight. Returns their keys. */
export async function findOrphanedDeletes(): Promise<string[]> {
  for (const kind of estore.SYNCED_KINDS) {
    const rows = await estore.unackedRows(kind);
    const ids = rows.filter((r) => r.deletedAt != null).map((r) => r.id);
    // Marked so a newer row from the pull replaces it (incoming-rows.ts).
    await estore.rewriteMany(kind, ids, (_id, row) =>
      row && row.deletedAt != null && row.rev === 0 ? { ...row, derived: true } : undefined
    );
    for (const id of ids) orphaned.add(`${kind}:${id}`);
  }
  return [...orphaned];
}

/** The server's row a tombstone is holding, if written since the delete's base. */
const overtaken = (row: StoredRow | undefined): StoredRow | undefined =>
  row?.deletedAt != null && row.held && row.held.rev > baseRevFor(row) ? row.held : undefined;

/** Key order aside: the server stores JSON and hands it back reordered. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );

/**
 * A live row's own write coming back: it reached the server from a tab that
 * closed before hearing so. Sending it again would be refused for a deck.
 */
const echoed = (row: StoredRow): StoredRow | undefined =>
  row.held?.deletedAt === null && canonical(row.held.data) === canonical(row.data)
    ? row.held
    : undefined;

/** The held row an unacknowledged one gives way to, if any. */
const answered = (row: StoredRow | undefined): StoredRow | undefined =>
  row && (row.deletedAt != null ? overtaken(row) : echoed(row));

/**
 * What to send and what to put back, once the pull has had its say. A tombstone
 * with a newer server row held on it gives way to that row, and so does an edit
 * the server turns out to have already. Otherwise a delete
 * found at start is sent, and so is an edit another row is waiting behind.
 */
export async function owedRows(
  /** Keys something else already retries. */
  retried: (key: string) => boolean
): Promise<{ muts: Mutation[]; restored: boolean; settled: string[]; swapped: Swapped[] }> {
  const muts: Mutation[] = [];
  const swapped: Swapped[] = [];
  const pending = new Set<string>();
  let restored = false;
  for (const kind of estore.SYNCED_KINDS) {
    const back = new Set<string>();
    for (const row of await estore.unackedRows(kind)) {
      const key = `${kind}:${row.id}`;
      if (answered(row)) {
        back.add(row.id);
        // An echo is this device's own write: nothing has arrived.
        if (row.deletedAt != null) swapped.push({ kind, id: row.id });
      } else if (row.deletedAt != null) {
        if (orphaned.has(key)) {
          pending.add(key);
          muts.push({ op: 'delete', kind, id: row.id });
        }
      } else if (row.held && !retried(key)) {
        muts.push(upsertMutation(kind, row.id, row.data, row.importId, undefined));
      }
    }
    if (back.size === 0) continue;
    await estore.rewriteMany(kind, [...back], (_id, row) => answered(row));
    restored = true;
  }
  const settled = [...orphaned].filter((key) => !pending.has(key));
  for (const key of settled) orphaned.delete(key);
  return { muts, restored, settled, swapped };
}

/**
 * Put back the rows of deletes that could not be sent: what was there, or the
 * server's row where it has changed since. Returns the latter.
 */
export async function revertDeletes(kind: EntityKind, priors: StoredRow[]): Promise<Swapped[]> {
  const byId = new Map(priors.map((r) => [r.id, r]));
  const swapped: Swapped[] = [];
  await estore.rewriteMany(kind, [...byId.keys()], (id, row) => {
    const prior = byId.get(id)!;
    if (!row?.held || row.held.rev <= baseRevFor(prior)) return prior;
    swapped.push({ kind, id });
    return row.held;
  });
  return swapped;
}
