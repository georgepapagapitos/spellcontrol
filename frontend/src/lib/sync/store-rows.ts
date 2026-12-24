/**
 * What the in-memory stores hold, row by row. The collection store is
 * late-imported: it leads back to the sync driver.
 */
import type { EntityKind } from './entity-store';
import { useCubeStore } from '@/store/cube';
import { useDecksStore } from '@/store/decks';

/** `kind:id` → the object the in-memory stores hold, for the given kinds. */
export async function storeRows(kinds: readonly EntityKind[]): Promise<Map<string, unknown>> {
  const { useCollectionStore } = await import('@/store/collection');
  const collection = useCollectionStore.getState();
  const byKind: Partial<Record<EntityKind, readonly object[] | undefined>> = {
    card: collection.cards,
    import: collection.importHistory,
    list: collection.lists,
    binder: collection.binders,
    deck: useDecksStore.getState().decks,
    cube: useCubeStore.getState().saved,
  };
  const out = new Map<string, unknown>();
  for (const kind of kinds) {
    for (const row of byKind[kind] ?? []) {
      const { id, copyId } = row as { id?: string; copyId?: string };
      out.set(`${kind}:${kind === 'card' ? copyId : id}`, row);
    }
  }
  return out;
}
