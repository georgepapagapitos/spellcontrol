/**
 * The in-memory half of a local wipe: the account stores emptied and marked
 * hydrated, plus the device keys that hold the last account's data. Split out
 * of the driver (`index.ts`) to keep it under its size ceiling; it imports the
 * stores lazily for the same reason the driver does (they import sync back).
 */
import { setApplyingServer } from './applying-server';

export async function resetInMemoryStores(): Promise<void> {
  await emptyAccountStores();
  // Wipe the cube store (persisted in localStorage). Not user-account data but
  // must be cleared on logout so one user's working + saved cubes don't leak to
  // the next — reset() drops the saved list too, which clear() intentionally keeps.
  const { useCubeStore } = await import('@/store/cube');
  useCubeStore.getState().reset();
  localStorage.removeItem('spellcontrol-cube');
  // The retired welcome-digest feature left account-agnostic localStorage keys
  // (value baseline + binder-move log) on existing devices — keep sweeping them
  // on cross-user sign-in so a shared device doesn't carry the previous user's
  // collection value and card names around forever.
  localStorage.removeItem('spellcontrol:value-digest-seen');
  localStorage.removeItem('spellcontrol:binder-move-log');
  // Per-deck "Since" baselines hold card lists and carry no user id.
  (await import('@/lib/deck/deck-since-store')).clearAllRecords();
}

/** The account-data stores, emptied and marked hydrated. */
export async function emptyAccountStores(): Promise<void> {
  const { useCollectionStore } = await import('@/store/collection');
  const { useDecksStore } = await import('@/store/decks');
  const { usePlayStore } = await import('@/store/play');
  const { deckHistory } = await import('@/store/deck-history');
  deckHistory.clear();
  setApplyingServer(true);
  try {
    useCollectionStore.setState({
      cards: [],
      importHistory: [],
      lists: [],
      binders: [],
      fileName: '',
      scryfallHits: 0,
      scryfallMisses: 0,
      uploadedAt: null,
      hydrating: false,
    } as unknown as Parameters<typeof useCollectionStore.setState>[0]);
    useDecksStore.setState({ decks: [], hydrated: true } as unknown as Parameters<
      typeof useDecksStore.setState
    >[0]);
    usePlayStore.setState({
      history: [],
      pendingResults: [],
      hydrated: true,
    } as unknown as Parameters<typeof usePlayStore.setState>[0]);
  } finally {
    setApplyingServer(false);
  }
}

/**
 * The account's rows out of sight while an expired session is locked (E1125),
 * writing nothing anywhere. Only stores that persist none of these fields are
 * touched: the collection and decks stores persist nothing, and the cube
 * store persists its working cube, never `saved`. The play store is left
 * alone because it persists its history and the games waiting to post, which
 * setting it would overwrite; the locked app renders no page to show them.
 * The same-account sign-in that follows rebuilds all of it from IndexedDB,
 * which also sets the loaded flags back.
 */
export async function hideAccountStores(current: () => boolean = () => true): Promise<void> {
  const { useCollectionStore } = await import('@/store/collection');
  const { useDecksStore } = await import('@/store/decks');
  const { useCubeStore } = await import('@/store/cube');
  // A sign-in started meanwhile and is rebuilding these: leave them (E1127).
  if (!current()) return;
  setApplyingServer(true);
  try {
    useCollectionStore.setState({
      cards: [],
      importHistory: [],
      lists: [],
      binders: [],
      // Not loaded, never "loaded and empty": every writer that waits for the
      // collection (saveCollection, trade settlement) keeps waiting, so none
      // diffs this empty view against the device and deletes it.
      hydrating: true,
    } as unknown as Parameters<typeof useCollectionStore.setState>[0]);
    useDecksStore.setState({ decks: [], hydrated: false } as unknown as Parameters<
      typeof useDecksStore.setState
    >[0]);
    useCubeStore.setState({ saved: [] } as unknown as Parameters<typeof useCubeStore.setState>[0]);
  } finally {
    setApplyingServer(false);
  }
}
