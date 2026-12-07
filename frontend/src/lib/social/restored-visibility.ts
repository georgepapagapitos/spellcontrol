import { logger } from '@/lib/util/logger';
import { userMessage } from '@/lib/util/user-error';
import { settledOwner } from '@/lib/sync/settled-owner';
import { toast } from '@/store/toasts';
import {
  getResourcePublication,
  publishResource,
  type ResourcePublicationKind,
} from './publications-client';

export interface RestoredResource {
  kind: ResourcePublicationKind;
  id: string;
}

/**
 * How far the server's clock may trail this device's. `unpublishedAt` is
 * server time and the delete time is ours, with no shared clock between them.
 * ponytail: fixed allowance, so a resource made private less than this long
 * before its delete is offered "Make public" too; derive a measured server
 * offset if that offer ever lands on the wrong one.
 */
const CLOCK_SKEW_MS = 2 * 60_000;

/**
 * Undo after deleting a public binder or list brings it back private: the
 * server unpublishes on delete and never republishes on a re-upsert (E401). So
 * when Undo restores any that were public until the delete, say so once and
 * offer to make them public again, at the same address (the slug is kept).
 *
 * One toast for the whole Undo, however many came back. A resource the owner
 * had already made private before deleting gets nothing: its `unpublishedAt`
 * is older than the delete. A guest has no publications, so nothing is asked.
 * A failed lookup leaves Undo as it was and says nothing.
 */
export async function noticeRestoredPrivate(
  restored: RestoredResource[],
  deletedAt: number
): Promise<void> {
  if (restored.length === 0 || !settledOwner()) return;
  let wasPublic: RestoredResource[];
  try {
    // The delete's push is what unpublishes; let it land before asking.
    const sync = await import('@/lib/sync');
    await sync.flushSync();
    const pubs = await Promise.all(restored.map((r) => getResourcePublication(r.kind, r.id)));
    wasPublic = restored.filter((_, i) => {
      const at = pubs[i]?.unpublishedAt;
      return at != null && at >= deletedAt - CLOCK_SKEW_MS;
    });
  } catch (err) {
    logger.warn('[visibility] restored-resource lookup failed:', err);
    return;
  }
  if (wasPublic.length === 0) return;
  const one = wasPublic.length === 1;
  toast.show({
    message: one ? 'Restored as private.' : `Restored ${wasPublic.length} as private.`,
    tone: 'info',
    actionLabel: 'Make public',
    onAction: () => void makePublic(wasPublic),
  });
}

async function makePublic(items: RestoredResource[]): Promise<void> {
  const results = await Promise.allSettled(items.map((r) => publishResource(r.kind, r.id)));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (!failed) return;
  const fallback =
    items.length === 1
      ? "Couldn't make it public. Try again."
      : "Couldn't make them public. Try again.";
  toast.show({ message: userMessage(failed.reason, fallback), tone: 'error' });
}
