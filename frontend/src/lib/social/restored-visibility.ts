import { logger } from '@/lib/util/logger';
import { userMessage } from '@/lib/util/user-error';
import { settledOwner } from '@/lib/sync/settled-owner';
import { toast } from '@/store/toasts';
import {
  findRestorable,
  republishRestorable,
  type ResourcePublicationKind,
} from './publications-client';

/**
 * Deleting a public binder or list takes its page down on the server, and the
 * server never puts it back up by itself (a stale device re-sending the row
 * must not re-publish it). So Undo brings it back private. This says so after
 * the Undo, and offers to make the ones that were public until the delete
 * public again at the same address. One request to ask and one to publish,
 * however many came back; the server decides which ones qualify.
 */

export interface RestoredResource {
  id: string;
  name: string;
}

const NOUN: Record<ResourcePublicationKind, [string, string]> = {
  binder: ['binder', 'binders'],
  list: ['list', 'lists'],
};
const counted = (kind: ResourcePublicationKind, n: number) => `${n} ${NOUN[kind][n === 1 ? 0 : 1]}`;

/**
 * A deck comes back from a delete with no publication row, so a creation intent
 * of 'public' would publish it all over again, even one made private since.
 * Every restore of a deleted deck goes through this.
 */
export function asRestoredDeck<T extends { initialVisibility?: string }>(deck: T): T {
  return deck.initialVisibility === 'public'
    ? { ...deck, initialVisibility: 'private' as const }
    : deck;
}

/** The decks an Undo put back, saying so when any was created public. */
export function restoreDecksPrivately<T extends { initialVisibility?: string }>(removed: T[]): T[] {
  const count = removed.filter((d) => d.initialVisibility === 'public').length;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (count > 0 && settledOwner() && !offline) {
    toast.show({
      message: count === 1 ? 'Restored as private.' : `Restored ${count} decks as private.`,
      tone: 'info',
    });
  }
  return removed.map(asRestoredDeck);
}

/** Fire-and-forget after an Undo that restored binders or lists of one kind. */
export async function noticeRestoredPrivate(
  kind: ResourcePublicationKind,
  restored: RestoredResource[]
): Promise<void> {
  // Signed out there are no pages; offline the question can't be asked.
  if (restored.length === 0 || !settledOwner()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  let ids: string[];
  try {
    // The delete's own write-through is what took the pages down; let it land.
    const sync = await import('@/lib/sync');
    await sync.writeThroughSettled();
    ids = await findRestorable(
      kind,
      restored.map((r) => r.id)
    );
  } catch (err) {
    // Undo itself worked; only the notice is lost.
    logger.warn('[visibility] restored-resource lookup failed:', err);
    return;
  }
  const back = restored.filter((r) => ids.includes(r.id));
  if (back.length === 0) return;
  toast.show({
    message:
      back.length === 1
        ? 'Restored as private.'
        : `Restored ${counted(kind, back.length)} as private.`,
    tone: 'info',
    actionLabel: 'Make public',
    onAction: () => void makePublic(kind, back),
  });
}

async function makePublic(kind: ResourcePublicationKind, items: RestoredResource[]) {
  let published: string[];
  try {
    // A quick tap can beat the Undo's own restore push: until it lands the rows
    // are still tombstones server-side and nothing would publish.
    const sync = await import('@/lib/sync');
    await sync.writeThroughSettled();
    published = await republishRestorable(
      kind,
      items.map((i) => i.id)
    );
  } catch (err) {
    logger.warn('[visibility] make public after Undo failed:', err);
    showFailure(kind, items, err);
    return;
  }
  const done = items.filter((i) => published.includes(i.id));
  const failed = items.filter((i) => !published.includes(i.id));
  if (done.length > 0) {
    toast.show({
      message:
        done.length === 1
          ? `Made ${done[0].name} public`
          : `Made ${counted(kind, done.length)} public`,
      tone: 'success',
    });
  }
  if (failed.length > 0) showFailure(kind, failed);
}

function showFailure(kind: ResourcePublicationKind, failed: RestoredResource[], err?: unknown) {
  const fallback =
    failed.length === 1
      ? "Couldn't make it public."
      : `Couldn't make ${counted(kind, failed.length)} public.`;
  toast.show({
    message: err === undefined ? fallback : userMessage(err, fallback),
    tone: 'error',
    actionLabel: 'Retry',
    onAction: () => void makePublic(kind, failed),
  });
}
