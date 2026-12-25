/**
 * What this tab's stores have held: each row as they last read it from
 * IndexedDB, or saved it. IndexedDB is shared between tabs, so a row in it may
 * be newer than anything this tab has seen, and a store snapshot says nothing
 * about such a row unless the tab changed it. A save therefore
 *
 * - deletes only a row the tab held and no longer does (E1185), and
 * - writes only a row that differs from what the tab held (E1186). A row with
 *   no baseline is written.
 *
 * A derived write (allocation re-matching, analysis, a backfill) is not the
 * person's edit: it is saved only while the shared row is still the one it was
 * derived from, and otherwise dropped, to be derived again from the newer row.
 *
 * A leaf module: the stores, the sync driver and the collection loader use it.
 */
import { freshenCollectionImages, freshenDeckImages } from '@/lib/cards/card-image-versions';
import { stripCardPrice } from './card-rows';
import type { EntityKind, StoredRow } from './entity-store';

type Row = object;

interface Held {
  /** undefined: held, but with nothing to compare against, so a save writes. */
  row: Row | undefined;
  /** Decks: the server rev `row` was read at, or our own push was acked at. */
  rev?: number;
  /** The row a derived write started from. */
  from?: Row;
}

const held = new Map<EntityKind, Map<string, Held>>();

function heldFor(kind: EntityKind): Map<string, Held> {
  let rows = held.get(kind);
  if (!rows) held.set(kind, (rows = new Map()));
  return rows;
}

/** The id a row is stored under. */
export function rowId(kind: EntityKind, row: Row): string {
  const r = row as { id?: string; copyId?: string };
  return (kind === 'card' ? r.copyId : r.id) as string;
}

/**
 * A row in the form two copies of it are compared in: what a save would sync,
 * with the image stamps this device knows (a fresher URL is not an edit).
 */
export function comparable(kind: EntityKind, row: Row): unknown {
  if (kind === 'card') {
    return freshenCollectionImages([stripCardPrice(row as { pricedAt?: number })])[0];
  }
  if (kind === 'deck') return freshenDeckImages([row as never])[0];
  return row;
}

export function sameRow(kind: EntityKind, a: Row, b: Row): boolean {
  return a === b || JSON.stringify(comparable(kind, a)) === JSON.stringify(comparable(kind, b));
}

const sorted = (_key: string, v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v;

/** Equal content, whatever the key order. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a, sorted) === JSON.stringify(b, sorted);

/** A row's content as `sameStoredRow` compares it. */
export const storedKey = (kind: EntityKind, row: Row): string =>
  JSON.stringify(comparable(kind, row), sorted);

/** `sameRow` for a copy that went through the server, which reorders keys. */
export function sameStoredRow(kind: EntityKind, a: Row, b: Row): boolean {
  return a === b || storedKey(kind, a) === storedKey(kind, b);
}

/**
 * Store rows are replaced, never edited: an in-place change would be invisible
 * to the comparison above and never saved. Outside production, make it throw.
 */
function freeze(value: unknown): void {
  if (!import.meta.env.DEV) return;
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const v of Object.values(value)) freeze(v);
}

/** The stores were just rebuilt from these rows: they are all the tab holds. */
export function replaceHeld(
  kind: EntityKind,
  rows: ReadonlyArray<readonly [id: string, row: Row]>,
  revs?: ReadonlyMap<string, number>
): void {
  const next = new Map<string, Held>();
  for (const [id, row] of rows) {
    freeze(row);
    next.set(id, { row, rev: revs?.get(id) });
  }
  held.set(kind, next);
}
/** A store took these stored rows on top of what it held. */
export function addHeld(kind: EntityKind, rows: ReadonlyArray<StoredRow>): void {
  const map = heldFor(kind);
  for (const { id, data } of rows) {
    freeze(data);
    map.set(id, { ...map.get(id), row: data as Row, from: undefined });
  }
}
export function heldRow(kind: EntityKind, id: string): Readonly<Held> | undefined {
  return held.get(kind)?.get(id);
}
/** Ids of the rows the tab holds that `match`. */
export function heldIds(kind: EntityKind, match: (row: Row) => boolean): string[] {
  const out: string[] = [];
  for (const [id, { row }] of held.get(kind) ?? []) if (row && match(row)) out.push(id);
  return out;
}
/** The tab is saving `row`: it is what it holds from now on. */
export function setHeld(kind: EntityKind, id: string, row: Row): void {
  freeze(row);
  const map = heldFor(kind);
  map.set(id, { row, rev: map.get(id)?.rev });
}
/** A row a save has to look at, with what the tab held for it. */
export interface Candidate<T> {
  id: string;
  row: T;
  /** The person's starting point: what the tab held before this change. */
  base: object | undefined;
  rev: number | undefined;
  /** Set when nothing but derived writes changed the row. */
  derivedFrom: object | undefined;
}

/**
 * The rows of a snapshot this tab changed (E1186). Synchronous, so that two
 * quick saves are compared in the order they were made.
 */
export function changedSinceHeld<T>(
  kind: EntityKind,
  rows: T[],
  getId: (row: T) => string
): Candidate<T>[] {
  const out: Candidate<T>[] = [];
  for (const row of rows) {
    const id = getId(row);
    const entry = heldRow(kind, id);
    const same = entry?.row !== undefined && sameRow(kind, entry.row, row as object);
    if (same && !entry.from) {
      // Equal content in a new object (a price refresh replaces every card):
      // hold this one, so the next save stops at `===` instead of comparing
      // the pair again.
      if (entry.row !== row) setHeld(kind, id, row as object);
      continue;
    }
    out.push({
      id,
      row,
      base: entry?.from ?? entry?.row,
      rev: entry?.rev,
      derivedFrom: same ? entry.from : undefined,
    });
    setHeld(kind, id, row as object);
  }
  return out;
}

/**
 * What a read of this one row into the stores would leave behind: held as the
 * store's own object, or not at all when neither has it.
 */
export function holdAsRead(kind: EntityKind, id: string, row: Row | undefined, rev?: number): void {
  if (row === undefined) return void heldFor(kind).delete(id);
  freeze(row);
  heldFor(kind).set(id, { row, rev });
}

/** Whether a save is in flight or failed: the tab's rows may not be the device's. */
export function anyForgotten(): boolean {
  for (const rows of held.values()) {
    for (const entry of rows.values()) if (!entry.row) return true;
  }
  return false;
}

/** A save that did not land: compare against nothing, so the next one writes. */
export function forgetHeld(kind: EntityKind, ids: Iterable<string>): void {
  const map = heldFor(kind);
  for (const id of ids) {
    const entry = map.get(id);
    if (entry) map.set(id, { row: undefined, rev: entry.rev });
  }
}
/** `forgetHeld` for a save that threw: a derived write is retried as one. */
export function saveFailed(kind: EntityKind, candidates: ReadonlyArray<Candidate<unknown>>): void {
  const map = heldFor(kind);
  for (const { id, derivedFrom } of candidates) {
    const entry = map.get(id);
    if (!entry) continue;
    map.set(id, derivedFrom ? { ...entry, from: derivedFrom } : { row: undefined, rev: entry.rev });
  }
}
/** The server took this tab's write of a row at `rev`. */
export function setHeldRev(kind: EntityKind, id: string, rev: number): void {
  const entry = held.get(kind)?.get(id);
  if (entry) entry.rev = rev;
}
/**
 * A write nobody made by hand changed store rows from `before` to `after`. Call
 * it before the save that write triggers. A row with an edit of the person's
 * still to be saved is left as that edit.
 */
export function carryDerived<A extends ReadonlyArray<Row>>(
  kind: EntityKind,
  before: ReadonlyArray<Row>,
  after: A
): A {
  if (before === after) return after;
  const prior = new Map(before.map((r) => [rowId(kind, r), r]));
  const map = heldFor(kind);
  for (const row of after) {
    const id = rowId(kind, row);
    const was = prior.get(id);
    if (was === row) continue;
    const entry = map.get(id);
    if (!was || !entry?.row || !sameRow(kind, entry.row, was)) continue;
    freeze(row);
    map.set(id, { row, rev: entry.rev, from: entry.from ?? entry.row });
  }
  return after;
}
/**
 * Take a snapshot a save was handed: returns the ids held before it that it no
 * longer has. They stay held until `dropHeld`, so a delete that loses a race
 * with the row's own write is made by the next save. Their baselines go now:
 * an Undo arriving before then must write the row back.
 */
export function removedFromSnapshot(kind: EntityKind, ids: ReadonlySet<string>): Set<string> {
  const map = heldFor(kind);
  const removed = new Set([...map.keys()].filter((id) => !ids.has(id)));
  forgetHeld(kind, removed);
  return removed;
}
/** The deletes landed. A row saved again meanwhile (an Undo) stays held. */
export function dropHeld(kind: EntityKind, ids: Iterable<string>): void {
  const map = heldFor(kind);
  for (const id of ids) if (!map.get(id)?.row) map.delete(id);
}
export function clearHeld(): void {
  held.clear();
  queues.clear();
}

const queues = new Map<EntityKind, Promise<void>>();
let turns = 0;

/** Settles once no save, started before or during the wait, is still writing. */
export async function savesSettled(): Promise<void> {
  for (let seen = -1; seen !== turns;) {
    seen = turns;
    await Promise.all(queues.values());
  }
}

/**
 * One save of a kind reads and writes IndexedDB at a time, in the order made:
 * a second save compares against what the first wrote, so a quick Undo is not
 * read as "unchanged" while the edit it undoes is still landing. Call the
 * result once the rows are written; the push does not hold the queue.
 */
export async function takeSaveTurn(kind: EntityKind): Promise<() => void> {
  const before = queues.get(kind);
  let done = () => {};
  turns++;
  queues.set(kind, new Promise<void>((resolve) => (done = resolve)));
  await before;
  return done;
}
