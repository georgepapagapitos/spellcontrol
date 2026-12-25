/**
 * Which server copy a deck edit was made on. The device's row holds an unsent
 * edit, that rev (`syncedRev`) and the content it was made on (`madeOn`), and a
 * save is sent from the row, so they can't come apart. These are the only ways
 * a server row may land on it: the base moves up only onto content the edit was
 * made on (E1240), which is how this device's own writes are known when they
 * come back, across reloads and tabs.
 */
import { baseRevFor } from './card-rows';
import type { StoredRow } from './entity-store';
import { sameStoredRow, storedKey } from './held-rows';

/** FNV-1a over the content, key order aside. */
function print(data: unknown): string {
  const text = data && typeof data === 'object' ? storedKey('deck', data) : String(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}.${(h >>> 0).toString(36)}`;
}

/**
 * `madeOn` for a save about to replace `live`, oldest first. `apart` is the
 * copy the tab edited when the device held something else: that save was made
 * on it alone.
 */
export function madeOn(live: StoredRow | undefined, apart: unknown): string[] {
  if (!live) return [];
  if (apart !== undefined) return [print(apart)];
  // ponytail: the last eight; a lost answer older than that asks the person.
  return [...(unsent(live) ? (live.madeOn ?? []) : []), print(live.data)].slice(-8);
}

const same = (a: unknown, b: unknown): boolean =>
  !!a && !!b && sameStoredRow('deck', a as object, b as object);
/** A live row with an edit of the person's the server hasn't confirmed. */
const unsent = (row: StoredRow | undefined): row is StoredRow & { deletedAt: null } =>
  !!row && row.deletedAt == null && row.rev <= 0 && !row.derived;

/** The unsent `row`, moved onto `rev` if it was made on `data`. */
function rebased(row: StoredRow, data: unknown, rev: number): StoredRow | undefined {
  const at = data ? (row.madeOn?.lastIndexOf(print(data)) ?? -1) : -1;
  return at < 0 ? undefined : { ...row, syncedRev: rev, madeOn: row.madeOn!.slice(at) };
}

/** What a pulled deck leaves on the device, or undefined to leave it alone. */
export function pulledDeck(
  existing: StoredRow | undefined,
  incoming: StoredRow
): StoredRow | undefined {
  const base = baseRevFor(existing);
  if (!unsent(existing)) {
    if (incoming.deletedAt != null) return incoming;
    // A pull already in flight when our push committed brings the older rev.
    if (incoming.rev !== base) return incoming.rev > base ? incoming : undefined;
    if (!existing || existing.deletedAt != null) return incoming;
    // An automatic write still to be sent: the next pull or refusal settles it.
    if (existing.rev <= 0) return undefined;
    return JSON.stringify(existing.data) === JSON.stringify(incoming.data) ? undefined : incoming;
  }
  // The edit stays as it is: its send will be refused, and the person asked.
  if (incoming.rev <= base || incoming.deletedAt != null) return undefined;
  if (same(existing.data, incoming.data)) return incoming;
  const moved = rebased(existing, incoming.data, incoming.rev);
  if (moved) return moved;
  // A new deck, since changed elsewhere, has no base to be refused on: claim a
  // rev the server doesn't have.
  return base === 0 && existing.madeOn?.length
    ? { ...existing, syncedRev: Math.max(1, incoming.rev - 1) }
    : undefined;
}

/** The server took `sent` at `rev`. */
export function ackedDeck(
  existing: StoredRow | undefined,
  sent: { data: unknown } | undefined,
  rev: number
): StoredRow | undefined {
  if (!existing || existing.deletedAt != null || !sent) return undefined;
  if (same(existing.data, sent.data)) {
    const { madeOn: _, ...row } = existing;
    return { ...row, rev, syncedRev: rev };
  }
  // A newer edit, made on what was just accepted: still to be sent.
  return unsent(existing) ? rebased(existing, sent.data, rev) : undefined;
}

export interface Refusal {
  /** The row to store, if it changes. */
  write?: StoredRow;
  /** This device's edit, for the person to choose. Unset: nothing to ask. */
  mine?: unknown;
  /** The clash was with our own write: send the newer edit again. */
  resend?: boolean;
}

/** A deck without its edit time: two that differ in nothing else look the same. */
const undated = (deck: unknown): unknown =>
  deck && typeof deck === 'object' ? { ...deck, updatedAt: 0 } : deck;

/** The server refused `sent`; `theirs` is the row it holds instead. */
export function refusedDeck(
  existing: StoredRow | undefined,
  sent: { data: unknown } | undefined,
  theirs: StoredRow
): Refusal {
  const base = baseRevFor(existing);
  const pending = unsent(existing);
  if (pending && !same(existing.data, theirs.data)) {
    const moved = rebased(existing, theirs.data, theirs.rev);
    if (moved) return { write: moved, resend: true };
  }
  // Nothing newer to adopt: an edit made on the server's copy is kept.
  const write = base < theirs.rev || (!pending && base === theirs.rev) ? theirs : undefined;
  // Deleted here meanwhile (the delete goes next), or nothing the person did:
  // there is nothing to ask.
  if (!existing || existing.derived) return { write };
  // The row is the latest edit, unless it is no longer the one behind the clash.
  // A send the server already holds (its answer never came) equals theirs below.
  const mine = pending && base < theirs.rev ? existing.data : sent?.data;
  return same(undated(mine), undated(theirs.data)) ? { write } : { write, mine };
}
