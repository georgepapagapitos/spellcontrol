// Deleting a saved cube. The store can't read the collection or the decks (they
// would import it back), and Undo needs both to bind the cube's copies again.

import { useCubeStore, type SavedCube } from '@/store/cube';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';
import { countCards } from '@/lib/util/format-count';
import { reclaimSlots } from './bind-cube-copies';

/** `removed` as it may come back: no copy something else has claimed since. */
function reclaim(removed: SavedCube): SavedCube {
  if (!removed.isPhysical) return removed;
  const others = useCubeStore.getState().saved.filter((c) => c.isPhysical && c.id !== removed.id);
  const { picks, lost } = reclaimSlots(
    removed.picks,
    useCollectionStore.getState().cards,
    useDecksStore.getState().decks,
    others
  );
  if (lost > 0) {
    useToastsStore.getState().push({
      message: `Restored ${removed.name}, but ${countCards(lost)} ${lost === 1 ? 'has' : 'have'} no free copy and ${lost === 1 ? "isn't" : "aren't"} reserved.`,
      tone: 'info',
      durationMs: 8000,
    });
  }
  return { ...removed, picks };
}

/** Delete a cube, with an Undo toast. Every delete goes through here. */
export function deleteCube(id: string): void {
  useCubeStore.getState().removeSaved(id, reclaim);
}
