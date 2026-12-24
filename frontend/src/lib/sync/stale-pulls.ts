/**
 * Which pulled rows are older than what this tab has written (E1205).
 *
 * A pull can leave before an edit or delete is made here, or before the server
 * takes it, and arrive after it. Writing that row would put the older one back.
 * Only a row this tab's own writes prove older is left out:
 *
 * - `old`, for good: its rev is no newer than the one a write here was made on,
 *   it is under the rev the server last answered a write of the row with, or
 *   its kind has been cleared from the collection since.
 * - `echo`, for now: it is an earlier write of this tab's coming back while a
 *   later one is unanswered. The sync cursor stays before it, so it is asked
 *   for again, and it is applied if the later write fails.
 *
 * Every other row is applied: another device's newer row is never refused, and
 * nothing is kept on a row or sent again for it. All of this lives in memory, so
 * a tab that did not make the write, or a later session, applies every row. A
 * conflict answer is applied without asking.
 */
import type { SyncUpsert } from '@/lib/account/auth-api';
import type { EntityKind } from './entity-store';
import { sameValue } from './held-rows';

interface Written {
  /** A pulled row under this rev is old. */
  min: number;
  /** What this tab last wrote: the row's data, or null for a delete. */
  latest: unknown;
  /** The write of this row on the wire. */
  sent?: { data: unknown };
  /** The last write of it the server answered. */
  acked?: { rev: number; data: unknown };
}

const written = new Map<string, Written>();
const cleared = new Map<EntityKind, number>();

/** A write or delete (`data: null`) made here on the server's rev `base`. */
export function noteWrite(kind: EntityKind, id: string, data: unknown, base: number): void {
  const key = `${kind}:${id}`;
  const was = written.get(key);
  // A delete's tombstone is gone from this device, so the answered rev is
  // remembered here: what is made after it is newer too.
  const seen = Math.max(base, was?.acked?.rev ?? 0);
  const min = Math.max(was?.min ?? 0, seen > 0 ? seen + 1 : 0);
  written.set(key, { ...was, min, latest: data });
}

/** These are going out. */
export function noteSent(
  upserts: readonly SyncUpsert[],
  deletions: ReadonlyArray<{ kind: EntityKind; id: string }>
): void {
  for (const op of [...upserts, ...deletions]) {
    const entry = written.get(`${op.kind}:${op.id}`);
    if (entry) entry.sent = { data: 'data' in op ? op.data : null };
  }
}

/** The server took the write on the wire at `rev`. */
export function noteAck(kind: EntityKind, id: string, rev: number): void {
  const entry = written.get(`${kind}:${id}`);
  if (!entry?.sent) return;
  entry.min = Math.max(entry.min, rev);
  entry.acked = { rev, data: entry.sent.data };
  delete entry.sent;
}

/**
 * A write did not get through. A delete is put back, so nothing about its row
 * is old any more. An edit stays here, unsent: only what it was made on is.
 */
export function noteFailed(kind: EntityKind, id: string, op: 'upsert' | 'delete'): void {
  const key = `${kind}:${id}`;
  if (op === 'delete') return void written.delete(key);
  const entry = written.get(key);
  if (!entry) return;
  delete entry.sent;
  delete entry.acked;
}

/** The server cleared these kinds; `rev` is the last one it wrote doing so. */
export function noteCleared(kinds: readonly EntityKind[], rev: number): void {
  for (const kind of kinds) cleared.set(kind, rev);
}

/** Judges a pulled row (`data: null` for a tombstone). Null: write it. */
export function stalePull(
  kind: EntityKind,
  id: string,
  rev: number,
  data: unknown
): 'old' | 'echo' | null {
  // Its tombstones are still written: another tab may have put a row back.
  if (data !== null && rev <= (cleared.get(kind) ?? 0)) return 'old';
  const entry = written.get(`${kind}:${id}`);
  if (!entry) return null;
  if (rev < entry.min) return 'old';
  const { sent, acked, latest } = entry;
  if (sent && !sameValue(latest, sent.data) && sameValue(data, sent.data)) return 'echo';
  if (acked && rev === acked.rev && !sameValue(latest, acked.data)) return 'echo';
  return null;
}

/** Signed out, or the device wiped. */
export function forgetWrites(): void {
  written.clear();
  cleared.clear();
}
