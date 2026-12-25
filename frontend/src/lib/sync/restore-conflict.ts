/** What the conflict panel's "Restore" does with the version it offers. */
import { useDecksStore } from '@/store/decks';
import type { DeckConflict } from '@/store/conflicts';
import { forgetHeld, setHeld, setHeldRev } from './held-rows';

export function restoreConflict({ id, localDeck, serverDeck, serverRev }: DeckConflict): void {
  // The store's sync subscriber then saves and re-sends it. It is an edit of
  // what the panel showed: if the deck has moved on since, the server or the
  // device says so and the person is asked again. Naming that copy also makes
  // it a write where the stores haven't been re-read yet (a pull in flight).
  if (serverDeck) {
    setHeld('deck', id, serverDeck);
    setHeldRev('deck', id, serverRev);
    return useDecksStore.getState().replaceDeck(id, localDeck);
  }
  forgetHeld('deck', [id]);
  // Deleted elsewhere: the same deck under its own id, saved over the delete,
  // so every device gets this one back rather than a copy (E1251).
  const deck = { ...localDeck, updatedAt: Date.now() };
  useDecksStore.setState((s) => ({ decks: [...s.decks.filter((d) => d.id !== id), deck] }));
}
