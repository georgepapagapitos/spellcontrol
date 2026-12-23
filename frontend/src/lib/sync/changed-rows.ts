/**
 * What a save writes for one row its tab changed, decided against the row
 * IndexedDB holds at that moment. Split out of the driver (`index.ts`) to keep
 * it under its size ceiling.
 */
import { baseRevFor } from './card-rows';
import type { EntityKind, StoredRow } from './entity-store';
import { sameStoredRow, sameValue, type Candidate } from './held-rows';
import type { Mutation } from './mutation-queue';
import { upsertMutation } from './outbound';
import { stillAsPulledOver, unhydratedIds } from './partial-pull';

type Fields = Record<string, unknown>;

/**
 * `mine` is the person's edit of `base`, and IndexedDB has since moved on to
 * `theirs` (a pull page the stores don't have yet, or another tab's save). Only
 * the fields the person changed go on top, so the rest of `theirs` survives
 * (E1201).
 * ponytail: top-level fields only, so two additions to one array (a list's
 * entries, a cube's picks) still end as this save's array. Merge by entry id
 * if that bites.
 */
function rebase(theirs: Fields, base: Fields, mine: Fields): Fields {
  const out = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (sameValue(base[key], mine[key])) continue;
    if (mine[key] === undefined) delete out[key];
    else out[key] = mine[key];
  }
  return out;
}

/** The row to store and the op to send, or null when there is nothing to save. */
export function changedRow<T>(
  kind: EntityKind,
  candidate: Candidate<T>,
  existing: StoredRow | undefined,
  opts: {
    /** The synced form of a row, where the store's carries more. */
    toRow: (row: T) => T;
    getImportId: ((row: T) => string) | undefined;
    /** Set for cards: the confirmed size of each printing group (E129). */
    groupCounts: Map<string, number> | undefined;
  }
): { row: StoredRow; mut: Mutation } | null {
  const { id, base, derivedFrom } = candidate;
  const mine = opts.toRow(candidate.row);
  const key = `${kind}:${id}`;
  // A rewrite of a row a pull has since written: derived from old data.
  // A person's edit is never skipped.
  if (derivedFrom && stillAsPulledOver(key, mine)) return null;
  // The person's own write from here on: an Undo must be able to put it back.
  unhydratedIds.delete(key);
  const live = existing != null && existing.deletedAt == null ? existing : undefined;
  // A derived change to a row written or deleted since is derived from old
  // data: drop it.
  if (derivedFrom && !(live && sameStoredRow(kind, live.data as object, derivedFrom))) return null;
  // The stored row is no longer the one the person edited. A deck keeps the
  // whole edit and lets the server report the clash; every other kind has no
  // such guard.
  const moved =
    live !== undefined && base !== undefined && !sameStoredRow(kind, live.data as object, base);
  const r =
    moved && kind !== 'deck' && !derivedFrom
      ? (rebase(live.data as Fields, opts.toRow(base as T) as Fields, mine as Fields) as T)
      : mine;
  // Unpushed rows (rev 0) are never skipped, so a pending mutation that was
  // dropped pre-ack still gets retried.
  if (live && live.rev > 0 && JSON.stringify(live.data) === JSON.stringify(r)) return null;
  // A deck someone else wrote since this tab read it: claim the rev the edit
  // was made on, so the server reports a conflict instead of taking it.
  const clash =
    kind === 'deck' && candidate.rev !== undefined && moved && baseRevFor(live) > candidate.rev;
  const syncedRev = clash ? candidate.rev! : baseRevFor(existing);
  const importId = kind === 'card' && opts.getImportId ? opts.getImportId(r) : undefined;
  const mut = upsertMutation(
    kind,
    id,
    r,
    importId,
    existing == null ? opts.groupCounts : undefined
  );
  if (mut.op === 'upsert' && kind === 'deck' && syncedRev > 0) mut.clientRev = syncedRev;
  return {
    row: {
      id,
      data: r,
      rev: 0,
      ...(syncedRev > 0 ? { syncedRev } : {}),
      deletedAt: null,
      ...(importId !== undefined ? { importId } : {}),
    },
    mut,
  };
}
