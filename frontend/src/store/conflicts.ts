import { create } from 'zustand';
import { onSettledOwner, settledOwner } from '@/lib/sync/settled-owner';
import type { Deck } from './decks';

/**
 * One deck whose push was rejected as stale (E170). `applyPushResult`
 * (lib/sync/index.ts) captures the local edit's Deck snapshot BEFORE it overwrites
 * the IDB row with the server's version — that's the only chance to grab the
 * data the user is about to lose — and pushes it here so a real diff panel
 * can offer a recovery choice instead of a bare "kept the server version"
 * toast. Mirrors `store/toasts.ts`'s shape/imperative-helper convention.
 */
export interface DeckConflict {
  id: string;
  /** The version that did not stand, offered back. */
  localDeck: Deck;
  /** The version that stands. Null: the deck was deleted on another device. */
  serverDeck: Deck | null;
  /** The server rev `serverDeck` is. */
  serverRev: number;
  detectedAt: number;
  /** The account it was raised for, stamped by `push`. */
  owner?: string | null;
}

interface ConflictsState {
  queue: DeckConflict[];
  push(conflicts: DeckConflict[]): void;
  dismiss(id: string): void;
  clear(): void;
}

export const useConflictsStore = create<ConflictsState>((set) => ({
  queue: [],
  push: (conflicts) =>
    set((s) => {
      const owner = settledOwner();
      // A retried push for the same deck can re-detect the same conflict —
      // replace it, where it stands, rather than stack a duplicate: the panel
      // stays on the deck it opened on.
      const queue = [...s.queue];
      for (const c of conflicts) {
        const at = queue.findIndex((q) => q.id === c.id);
        queue.splice(at < 0 ? queue.length : at, at < 0 ? 0 : 1, { ...c, owner });
      }
      return { queue };
    }),
  dismiss: (id) => set((s) => ({ queue: s.queue.filter((c) => c.id !== id) })),
  clear: () => set({ queue: [] }),
}));

// An offer holds an account's deck: it goes the moment this tab stops showing
// that account (sign-out, wipe, session lock, account switch or deletion).
onSettledOwner(() =>
  useConflictsStore.setState((s) => ({
    queue: s.queue.filter((c) => c.owner === settledOwner()),
  }))
);

/** Imperative helper for non-component callers (mirrors `store/toasts.ts`'s `toast`). */
export const conflictQueue = {
  push: (conflicts: DeckConflict[]) => useConflictsStore.getState().push(conflicts),
  /**
   * The deck moved on (or was deleted) while its panel was open: note the newer
   * copy, so that "Restore" is never a choice about one the panel didn't show.
   */
  follow: (id: string, serverDeck: Deck | null, serverRev: number) =>
    useConflictsStore.setState((s) => ({
      queue: s.queue.map((c) =>
        c.id === id && serverRev > c.serverRev ? { ...c, serverDeck, serverRev } : c
      ),
    })),
};
