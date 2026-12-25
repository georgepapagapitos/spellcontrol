/** What the conflict panel's "Restore" does with the version it offers. */
import { useDecksStore } from '@/store/decks';
import type { DeckConflict } from '@/store/conflicts';
import { asRestoredDeck } from '@/lib/social/restored-visibility';
import { isForeignSession } from './device-session';
import { forgetHeld, setHeld, setHeldRev } from './held-rows';
import { settledOwner } from './settled-owner';

/** False, and nothing written, for an offer raised for another account. */
export function restoreConflict(conflict: DeckConflict): boolean {
  const { id, localDeck, serverDeck, serverRev, owner } = conflict;
  if ((owner ?? null) !== settledOwner() || isForeignSession()) return false;
  // The store's sync subscriber then saves and re-sends it. It is an edit of
  // what the panel showed: if the deck has moved on since, the server says so
  // and the person is asked again.
  if (serverDeck) {
    setHeld('deck', id, serverDeck);
    setHeldRev('deck', id, serverRev);
    useDecksStore.getState().replaceDeck(id, localDeck);
    return true;
  }
  // Deleted elsewhere: the same deck under its own id, saved over the delete,
  // so every device gets this one back rather than a copy (E1251). Nothing of
  // it is held, or a save could read it as unchanged and write nothing.
  forgetHeld('deck', [id]);
  const deck = asRestoredDeck(localDeck);
  useDecksStore.setState((s) => ({ decks: [...s.decks.filter((d) => d.id !== id), deck] }));
  return true;
}
