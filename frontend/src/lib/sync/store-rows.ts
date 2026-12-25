/**
 * What the in-memory stores hold, row by row. The collection store is
 * late-imported: it leads back to the sync driver.
 */
import { SYNCED_KINDS, type EntityKind } from './entity-store';
import { savesSettled } from './held-rows';
import { useCubeStore } from '@/store/cube';
import { useDecksStore } from '@/store/decks';

/** The stores' row lists. A list is replaced, never edited, when a row changes. */
export async function storeLists(): Promise<Partial<Record<EntityKind, readonly object[]>>> {
  const { useCollectionStore } = await import('@/store/collection');
  const collection = useCollectionStore.getState();
  return {
    card: collection.cards,
    import: collection.importHistory,
    list: collection.lists,
    binder: collection.binders,
    deck: useDecksStore.getState().decks,
    cube: useCubeStore.getState().saved,
  };
}

/**
 * For a rebuild nothing is owed by. Waits for the saves under way, or the rows
 * read before they land would undo them, and says afterwards whether the stores
 * were left alone since.
 */
export async function watchForEdits(): Promise<() => Promise<boolean>> {
  await savesSettled();
  const before = await storeLists();
  return async () => {
    const now = await storeLists();
    return SYNCED_KINDS.every((kind) => now[kind] === before[kind]);
  };
}

/** `kind:id` → the object the in-memory stores hold, for the given kinds. */
export async function storeRows(kinds: readonly EntityKind[]): Promise<Map<string, unknown>> {
  const byKind = await storeLists();
  const out = new Map<string, unknown>();
  for (const kind of kinds) {
    for (const row of byKind[kind] ?? []) {
      const { id, copyId } = row as { id?: string; copyId?: string };
      out.set(`${kind}:${kind === 'card' ? copyId : id}`, row);
    }
  }
  return out;
}
