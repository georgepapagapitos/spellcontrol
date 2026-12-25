/**
 * What a save writes for one row its tab changed, decided against the row
 * IndexedDB holds at that moment. Split out of the driver (`index.ts`) to keep
 * it under its size ceiling.
 */
import type { DeckConflict } from '@/store/conflicts';
import { baseRevFor } from './card-rows';
import { isDeckShaped } from './conflict-copy';
import { madeOn } from './deck-base';
import type { EntityKind, StoredRow } from './entity-store';
import { FIELD_GROUPS } from './field-groups';
import { comparable, sameStoredRow, sameValue, type Candidate } from './held-rows';
import type { Mutation } from './mutation-queue';
import { upsertMutation } from './outbound';
import { stillAsPulledOver, unhydratedIds } from './partial-pull';

type Fields = Record<string, unknown>;

/**
 * `mine` is the person's edit of `base`, and IndexedDB has since moved on to
 * `theirs` (a pull page the stores don't have yet, or another tab's save). Only
 * what the person changed goes on top, so the rest of `theirs` survives
 * (E1201): a field on its own, or its whole group (field-groups.ts).
 * ponytail: an array is one field, so two additions to a list's entries still
 * end as this save's array. Merge by entry id if that bites.
 */
function rebase(
  kind: EntityKind,
  groups: Record<string, string | null>,
  theirs: Fields,
  base: Fields,
  mine: Fields
): Fields {
  // Compared as `sameRow` compares: a refreshed image URL is not a change.
  const was = comparable(kind, base) as Fields;
  const now = comparable(kind, mine) as Fields;
  const keys = [...new Set([...Object.keys(theirs), ...Object.keys(base), ...Object.keys(mine)])];
  const changed = keys.filter((k) => !sameValue(was[k], now[k]));
  const whole = new Set(changed.map((k) => groups[k]).filter(Boolean));
  const out = { ...theirs };
  for (const key of keys) {
    const group = groups[key];
    if (!changed.includes(key) && !(group && whole.has(group))) continue;
    if (mine[key] === undefined) delete out[key];
    else out[key] = mine[key];
  }
  return out;
}

/**
 * A save about to replace another tab's unsent version of a deck: one this tab
 * never loaded, so nothing but this offer would keep it (E1251).
 */
function displacedBy(
  id: string,
  theirs: unknown,
  mine: unknown,
  serverRev: number
): DeckConflict | undefined {
  if (!isDeckShaped(theirs) || !isDeckShaped(mine)) return undefined;
  if (sameStoredRow('deck', theirs, mine)) return undefined;
  return { id, localDeck: theirs, serverDeck: mine, serverRev, tab: true, detectedAt: Date.now() };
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
): { row: StoredRow; mut: Mutation; displaced?: DeckConflict } | null {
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
  // The stored row is no longer the one the person edited. The plain string
  // test is what a bulk edit passes on, without the sorted comparison.
  const was = base === undefined ? undefined : opts.toRow(base as T);
  const moved =
    live !== undefined &&
    was !== undefined &&
    JSON.stringify(live.data) !== JSON.stringify(was) &&
    !sameStoredRow(kind, live.data as object, was as object);
  // A deck keeps the whole edit and lets the server report the clash.
  const groups = FIELD_GROUPS[kind];
  const r =
    moved && !derivedFrom && groups !== 'whole'
      ? (rebase(kind, groups, live.data as Fields, was as Fields, mine as Fields) as T)
      : mine;
  // Unpushed rows (rev 0) are never skipped, so a pending mutation that was
  // dropped pre-ack still gets retried.
  if (live && live.rev > 0 && JSON.stringify(live.data) === JSON.stringify(r)) return null;
  // A deck written since this tab read it, to a newer server copy or an older
  // one: claim the rev the edit was made on. Newer, and the server reports a
  // conflict instead of taking it.
  const elsewhere =
    kind === 'deck' && moved && candidate.rev !== undefined && candidate.rev !== baseRevFor(live);
  // A card's tombstone is not a confirmed copy: a copy brought back over one is
  // new to the server, and naming it in a printing check gets it refused.
  const syncedRev = elsewhere ? candidate.rev! : baseRevFor(kind === 'card' ? live : existing);
  const descent = kind === 'deck' ? madeOn(live, moved ? was : undefined) : [];
  const derived =
    kind === 'deck' && !!derivedFrom && !!live && (live.rev > 0 || live.derived === true);
  const importId = kind === 'card' && opts.getImportId ? opts.getImportId(r) : undefined;
  const mut = upsertMutation(
    kind,
    id,
    r,
    importId,
    existing == null ? opts.groupCounts : undefined
  );
  if (mut.op === 'upsert' && kind === 'deck' && syncedRev > 0) mut.clientRev = syncedRev;
  const overUnsent =
    kind === 'deck' && moved && !derivedFrom && !!live && live.rev <= 0 && !live.derived;
  return {
    ...(overUnsent ? { displaced: displacedBy(id, live.data, r, syncedRev) } : {}),
    row: {
      id,
      data: r,
      rev: 0,
      ...(syncedRev > 0 ? { syncedRev } : {}),
      ...(descent.length > 0 ? { madeOn: descent } : {}),
      ...(derived ? { derived } : {}),
      deletedAt: null,
      ...(importId !== undefined ? { importId } : {}),
    },
    mut,
  };
}
