/**
 * The row ids this tab's stores have held: read from IndexedDB into a store, or
 * saved from one. IndexedDB is shared between tabs, so a row can be in it that
 * this tab never had, and its absence from this tab's snapshot says nothing. A
 * save deletes only a row the tab held and no longer does (E1185).
 *
 * A leaf module: the sync driver and the collection loader both write it.
 */
import type { EntityKind } from './entity-store';

const held = new Map<EntityKind, Set<string>>();

function heldFor(kind: EntityKind): Set<string> {
  let ids = held.get(kind);
  if (!ids) held.set(kind, (ids = new Set()));
  return ids;
}

/** The stores were just rebuilt from these rows: they are all the tab holds. */
export function replaceHeld(kind: EntityKind, ids: Iterable<string>): void {
  held.set(kind, new Set(ids));
}
export function addHeld(kind: EntityKind, ids: Iterable<string>): void {
  const set = heldFor(kind);
  for (const id of ids) set.add(id);
}
/**
 * Take a snapshot a save was handed: returns the ids held before it that it no
 * longer has. They stay held until `dropHeld`, so a delete that loses a race
 * with the row's own write is made by the next save.
 */
export function removedFromSnapshot(kind: EntityKind, ids: ReadonlySet<string>): Set<string> {
  const removed = new Set([...heldFor(kind)].filter((id) => !ids.has(id)));
  addHeld(kind, ids);
  return removed;
}
export function dropHeld(kind: EntityKind, ids: Iterable<string>): void {
  const set = heldFor(kind);
  for (const id of ids) set.delete(id);
}
export function clearHeld(): void {
  held.clear();
}
