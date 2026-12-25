/**
 * Undo of clear collection, delete import and Replace on import. Only what the
 * operation removed comes back and only what it added is taken out again. Never
 * the whole collection as it was: that deletes everything added or changed
 * since, here or on another device (the rule of `revertEdit`).
 */
import type { EnrichedCard } from '@/types/index';
import type { CollectionSnapshot } from './collection-snapshot';
import { copyChangedSince } from './edit-card';

/** The collection on each side of one operation. */
export interface Removal {
  before: CollectionSnapshot;
  after: CollectionSnapshot;
}

/** The import stats and file name: one upload's, so they go back together. */
const META = [
  'fileName',
  'scryfallHits',
  'scryfallMisses',
  'uploadedAt',
  'unresolvedNames',
  'detectedFormat',
  'fetchErrors',
] as const;
type Meta = Pick<CollectionSnapshot, (typeof META)[number]>;

const metaOf = (s: CollectionSnapshot) =>
  Object.fromEntries(META.map((k) => [k, s[k]])) as unknown as Meta;
const sameMeta = (a: CollectionSnapshot, b: CollectionSnapshot) =>
  JSON.stringify(metaOf(a)) === JSON.stringify(metaOf(b));

const copyId = (c: EnrichedCard) => c.copyId;
const rowId = (r: { id: string }) => r.id;

function addedRows<T>(before: T[], after: T[], id: (row: T) => string): Map<string, T> {
  const had = new Set(before.map(id));
  return new Map(after.filter((r) => !had.has(id(r))).map((r) => [id(r), r]));
}

/**
 * `current` with the removed rows back where they were and the added ones taken
 * out, unless `changed` says one has been written on since. A row that is here
 * is kept as it is, so nothing is doubled.
 */
function revertRows<T>(
  current: T[],
  before: T[],
  after: T[],
  id: (row: T) => string,
  changed: (now: T, added: T) => boolean
): T[] {
  const had = new Set(before.map(id));
  const left = new Set(after.map(id));
  const added = addedRows(before, after, id);
  const here = new Map(current.map((r) => [id(r), r]));
  const out: T[] = [];
  for (const was of before) {
    const now = here.get(id(was));
    if (now) out.push(now);
    else if (!left.has(id(was))) out.push(was);
  }
  for (const now of current) {
    if (had.has(id(now))) continue;
    const made = added.get(id(now));
    if (!made || changed(now, made)) out.push(now);
  }
  return out;
}

/**
 * The later operation saw what `undone` added. Forget it there, so undoing the
 * later one cannot bring back what this Undo took out. A copy written on in
 * between is a newer change and stays.
 */
function handDown(undone: Removal, later: Removal): void {
  const cards = addedRows(undone.before.cards, undone.after.cards, copyId);
  const imports = addedRows(undone.before.importHistory, undone.after.importHistory, rowId);
  const forget = (s: CollectionSnapshot): CollectionSnapshot => {
    const kept = s.cards.filter((c) => {
      const added = cards.get(c.copyId);
      return !added || copyChangedSince(c, added);
    });
    const used = new Set(kept.map((c) => c.importId));
    return {
      ...s,
      cards: kept,
      importHistory: s.importHistory.filter((h) => !imports.has(h.id) || used.has(h.id)),
    };
  };
  const startedThere = sameMeta(later.before, undone.after);
  later.before = { ...forget(later.before), ...(startedThere ? metaOf(undone.before) : {}) };
  later.after = forget(later.after);
}

// Operations not undone yet, oldest first. Weak: once an Undo is off screen its
// collection can be collected.
// ponytail: the last 10; an Undo further back misses the hand-down above.
const pending: WeakRef<Removal>[] = [];

export function holdRemoval(before: CollectionSnapshot, after: CollectionSnapshot): Removal {
  const removal = { before, after };
  pending.push(new WeakRef(removal));
  if (pending.length > 10) pending.shift();
  return removal;
}

/** The collection as it is now, with one operation taken back. */
export function revertRemoval(removal: Removal, current: CollectionSnapshot): CollectionSnapshot {
  const at = pending.findIndex((ref) => ref.deref() === removal);
  if (at >= 0) {
    for (const ref of pending.slice(at + 1)) {
      const later = ref.deref();
      if (later) handDown(removal, later);
    }
    pending.splice(at, 1);
  }
  const { before, after } = removal;
  const cards = revertRows(current.cards, before.cards, after.cards, copyId, copyChangedSince);
  // Deleting an import deletes its cards on the server, so one that still has
  // a copy stays.
  const used = new Set(cards.map((c) => c.importId));
  return {
    ...current,
    ...(sameMeta(current, after) ? metaOf(before) : {}),
    cards,
    importHistory: revertRows(
      current.importHistory,
      before.importHistory,
      after.importHistory,
      rowId,
      (entry) => used.has(entry.id)
    ),
    // None of these operations adds a list.
    lists: revertRows(current.lists, before.lists, after.lists, rowId, () => true),
  };
}
