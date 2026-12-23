/**
 * What the server says, written into IndexedDB: the rows a pull delivers and
 * the revs a push is answered with. A pull can have left before an edit was
 * made here and arrive after it, so neither may overwrite what the person has
 * done since (E1205). Split out of the driver (`index.ts`).
 */
import type { SyncPushResult, SyncRow, SyncUpsert } from '@/lib/account/auth-api';
import { baseRevFor } from './card-rows';
import * as estore from './entity-store';
import type { EntityKind, StoredRow } from './entity-store';
import { setHeldRev } from './held-rows';

/**
 * - `apply`: the server's row is the newer one.
 * - `skip`: it is older than, or the start of, what this device holds.
 * - `hold`: another write is on the server, but an edit made here has not been
 *   acknowledged. Keep the edit, and keep this row on it (`held`): if our push
 *   succeeds there is nothing newer to take, and if it is undone or refused the
 *   row is not lost. The cursor moves on.
 *
 * There is no merge here: the push already on its way carries the whole row, so
 * a mix made on this device would not be what the server ends up with.
 */
export function incomingVerdict(
  incoming: { rev: number; deletedAt: number | null },
  local: StoredRow | undefined
): 'apply' | 'skip' | 'hold' {
  if (!local) return 'apply';
  // Unacknowledged (rev 0): the person's edit or delete, or a rewrite of the
  // app's own, which gives way to a newer row.
  if (local.rev === 0) {
    if (incoming.deletedAt != null && local.deletedAt != null) return 'apply';
    if (incoming.rev <= (local.syncedRev ?? 0)) return 'skip';
    return local.derived ? 'apply' : 'hold';
  }
  return incoming.rev < local.rev ? 'skip' : 'apply';
}

const stored = (r: SyncRow): StoredRow =>
  r.deletedAt != null
    ? { id: r.id, data: null, rev: r.rev, deletedAt: r.deletedAt }
    : {
        id: r.id,
        data: r.data,
        rev: r.rev,
        syncedRev: r.rev,
        deletedAt: null,
        ...(r.kind === 'card' ? { importId: r.importId ?? '' } : {}),
      };

export async function applyIncoming(
  rows: SyncRow[],
  opts: {
    /** The server refused this device's write: its row wins over the local edit. */
    force: boolean;
    stale: () => boolean;
  }
): Promise<{
  /** Decks another device changed or deleted. */
  changedDecks: Set<string>;
}> {
  const changedDecks = new Set<string>();
  const byKind = new Map<EntityKind, Map<string, SyncRow>>();
  for (const r of rows) {
    const of = byKind.get(r.kind) ?? new Map<string, SyncRow>();
    byKind.set(r.kind, of.set(r.id, r));
  }
  for (const [kind, incoming] of byKind) {
    if (opts.stale()) break;
    const build = (id: string, local: StoredRow | undefined) => {
      // A wipe or clear since the page was asked for: write nothing.
      if (opts.stale()) return undefined;
      const row = incoming.get(id)!;
      const deletedAt = row.deletedAt ?? null;
      // A refusal carries the server's row as it was then. One written since,
      // already pulled, is what our write gives way to; an edit built on a later
      // one is not this refusal's.
      if (opts.force && baseRevFor(local) > row.rev) return undefined;
      if (opts.force && local?.held && local.held.rev > row.rev) {
        if (kind === 'deck') changedDecks.add(id);
        return local.held;
      }
      const verdict = opts.force ? 'apply' : incomingVerdict({ rev: row.rev, deletedAt }, local);
      if (verdict === 'hold' && !(local!.held && local!.held.rev >= row.rev))
        return { ...local!, held: stored(row) };
      if (verdict !== 'apply') return undefined;
      // A deck's own write coming back at the same rev is not another device's.
      if (kind === 'deck' && (deletedAt != null || row.rev > baseRevFor(local)))
        changedDecks.add(id);
      return stored(row);
    };
    const ids = [...incoming.keys()];
    // A deck's verdict needs the rev held, to tell an echo from a change.
    if (kind === 'deck' || opts.force) await estore.rewriteMany(kind, ids, build);
    else {
      const revs = [...incoming.values()].map((r) => r.rev);
      await estore.rewritePulled(kind, ids, Math.min(...revs), Math.max(...revs), build);
    }
  }
  return { changedDecks };
}

/** A row another device wrote that has just taken this device's row's place. */
export interface Swapped {
  kind: EntityKind;
  id: string;
}

/**
 * Put the server's revs on the rows this device pushed. A row edited or deleted
 * again since the request was built is still unacknowledged: it keeps rev 0,
 * and takes the answered rev only as the one its next push builds on. A held
 * row the server wrote after ours replaces it; an older one is dropped.
 * Returns the rows that were replaced: they have arrived.
 */
export async function stampAcks(
  applied: SyncPushResult['applied'],
  sent: readonly SyncUpsert[],
  stale: () => boolean
): Promise<Swapped[]> {
  const swapped: Swapped[] = [];
  const data = new Map(sent.map((u) => [`${u.kind}:${u.id}`, u.data]));
  const byKind = new Map<EntityKind, Map<string, SyncPushResult['applied'][number]>>();
  for (const a of applied) {
    const of = byKind.get(a.kind) ?? new Map();
    byKind.set(a.kind, of.set(a.id, a));
  }
  for (const [kind, acks] of byKind) {
    if (stale()) return swapped;
    await estore.rewriteMany(kind, [...acks.keys()], (id, local) => {
      const ack = acks.get(id)!;
      // This tab's own write, at this rev, whatever the row holds by now.
      if (ack.deletedAt == null) setHeldRev(kind, id, ack.rev);
      // A row already holding a later write keeps it, and its base.
      if (!local || local.rev > ack.rev) return undefined;
      const newer = local.held && local.held.rev > ack.rev ? local.held : undefined;
      const acked = {
        ...local,
        rev: ack.rev,
        syncedRev: ack.rev,
        derived: undefined,
        held: undefined,
      };
      // A delete: stamp our own tombstone, never a row put back since.
      if (ack.deletedAt != null) {
        if (local.deletedAt == null || local.rev !== 0) return undefined;
        if (newer) swapped.push({ kind, id });
        return newer ?? acked;
      }
      const unchanged =
        local.deletedAt == null &&
        JSON.stringify(local.data) === JSON.stringify(data.get(`${kind}:${id}`));
      // Answers can arrive out of order: the base only moves forward.
      const base = Math.max(local.syncedRev ?? 0, ack.rev);
      if (!unchanged) return { ...local, syncedRev: base, held: newer };
      if (newer) swapped.push({ kind, id });
      return newer ?? acked;
    });
  }
  return swapped;
}
