/**
 * What the driver tells the person about another device's edits: the toast
 * for a push the server rejected as stale, and the one for a pull that reset
 * a deck's undo history. Split out of the driver (`index.ts`) to keep it
 * under its size ceiling.
 */
import { toast } from '@/store/toasts';
import type { SyncPushResult } from '@/lib/account/auth-api';
import type { Deck } from '@/store/decks';

/**
 * Word the reject-stale toast for whatever mix of kinds got bounced: decks
 * (per-deck optimistic concurrency) and/or cards (E129's printing-group
 * check). Kept generic so a future reject-stale kind doesn't need a new
 * branch here.
 */
export function describeConflicts(conflicts: NonNullable<SyncPushResult['conflicts']>): string {
  const deckCount = conflicts.filter((c) => c.kind === 'deck').length;
  const cardCount = conflicts.filter((c) => c.kind === 'card').length;
  if (cardCount > 0 && deckCount === 0) {
    return cardCount === 1
      ? 'A card quantity changed on another device. Kept the server version.'
      : 'Card quantities changed on another device. Kept the server versions.';
  }
  if (deckCount > 0 && cardCount === 0) {
    return deckCount === 1
      ? 'Deck changed on another device. Kept the server version.'
      : `${deckCount} decks changed on another device. Kept the server versions.`;
  }
  return 'Some changes were overwritten by another device. Kept the server version.';
}

/** A conflict's serverData/local IDB row is Deck-shaped enough to diff (E170) —
 *  has a `cards` array, the one field diffDeckCards actually reads through. */
export function isDeckShaped(data: unknown): data is Deck {
  return !!data && typeof data === 'object' && Array.isArray((data as { cards?: unknown }).cards);
}

/**
 * Pull-side conflict signal (E174): a genuinely foreign deck revision (or
 * deletion) just reset that deck's undo/redo stack. This is DELIBERATELY a
 * toast, not the `ConflictPanel` modal `applyPushResult` uses for a rejected
 * push — the two are different severities, not the same event from two call
 * sites. A push rejection just discarded the user's unsaved edit, so the
 * panel exists to let them review a diff and recover it. A pull-side foreign
 * edit discards nothing: the user's current deck state is untouched, only the
 * EPHEMERAL undo history was dropped (those snapshots would replay stale and
 * clobber the remote edit under LWW — see deck-history.ts). That's
 * informational, not a lost-work emergency, so it gets the passive-notice
 * treatment STYLE_GUIDE.md's "Toast vs. panel" ruling already reserves for
 * "saved"/"price refreshed". Batched per applyServerRows call rather than
 * per-deck, so N foreign revisions delivered in one pull produce one toast.
 */
export function notifyForeignDeckEdit(count: number): void {
  toast.show({
    message:
      count === 1
        ? "A deck you're editing changed on another device. Undo history reset."
        : `${count} decks you're editing changed on another device. Undo history reset.`,
    tone: 'info',
  });
}
