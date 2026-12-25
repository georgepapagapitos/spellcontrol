import { create } from 'zustand';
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
  /** The two versions are two tabs' of this device, not another device's. */
  tab?: boolean;
  detectedAt: number;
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
    set((s) => ({
      // A retried push for the same deck can re-detect the same conflict —
      // replace rather than stack a duplicate entry for it. A two-tab offer may
      // hold the only copy of a version, so a device conflict leaves it queued.
      queue: [
        ...s.queue.filter((q) => !conflicts.some((c) => c.id === q.id && !!c.tab === !!q.tab)),
        ...conflicts,
      ],
    })),
  // The first for that deck: the one on screen.
  dismiss: (id) =>
    set((s) => {
      const at = s.queue.findIndex((c) => c.id === id);
      return { queue: s.queue.filter((_, i) => i !== at) };
    }),
  clear: () => set({ queue: [] }),
}));

/** Imperative helper for non-component callers (mirrors `store/toasts.ts`'s `toast`). */
export const conflictQueue = {
  push: (conflicts: DeckConflict[]) => useConflictsStore.getState().push(conflicts),
  /**
   * The deck moved on while its panel was open: compare against the newer
   * copy, so that "Restore" is never a choice about one the panel didn't show.
   */
  follow: (id: string, serverDeck: Deck | null, serverRev: number) =>
    useConflictsStore.setState((s) => ({
      queue: s.queue.map((c) =>
        c.id === id && serverRev > c.serverRev ? { ...c, serverDeck, serverRev } : c
      ),
    })),
};
