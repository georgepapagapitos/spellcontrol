import { getPool } from '../db';
import { invalidateDeckPublicationCache } from './cache';

/**
 * Take every live deck publication an account owns down in one UPDATE, and
 * drop each one's cached page. Shared by the two moderation levers that must
 * leave no public deck behind: Hide profile (`POST /reports/:id/resolve`) and
 * Clear profile (publishing requires a display name, so an unnamed account
 * must not keep live publications under a bare handle, E348).
 *
 * Returns the slugs it unpublished. Callers still own the profile-page cache
 * (`invalidatePublicUserCache*`) and any wider purge.
 */
export async function unpublishAllUserDecks(userId: string, now: number): Promise<string[]> {
  const { rows } = await getPool().query<{ slug: string }>(
    `UPDATE deck_publications SET unpublished_at = $2
     WHERE user_id = $1 AND unpublished_at IS NULL
   RETURNING slug`,
    [userId, now]
  );
  for (const { slug } of rows) invalidateDeckPublicationCache(slug);
  return rows.map((r) => r.slug);
}

interface QueryClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[] }>;
}

/** What took a binder or list page down (`resource_publications.unpublished_reason`). */
export type UnpublishReason = 'delete' | 'owner' | 'share';

/**
 * Take live binder or list publications down by id, keeping the slug so a
 * later publish reuses the URL, and record why. The one statement behind every
 * way a /b or /l page goes private: the owner's Private choice
 * (`DELETE /api/publications`, 'owner'), minting a link or friends share in
 * its place ('share'), and deleting the resource (`unpublishDeleted`).
 *
 * Returns the slugs it took down. It clears no cache, because a caller inside
 * a transaction must wait for COMMIT; callers drop the page and profile caches.
 */
export async function unpublishResources(
  db: QueryClient,
  userId: string,
  kind: 'binder' | 'list',
  resourceIds: string[],
  now: number,
  reason: UnpublishReason
): Promise<string[]> {
  if (resourceIds.length === 0) return [];
  const { rows } = await db.query<{ slug: string }>(
    `UPDATE resource_publications SET unpublished_at = $4, unpublished_reason = $5
       WHERE user_id = $1 AND kind = $2 AND resource_id = ANY($3::text[])
         AND unpublished_at IS NULL
     RETURNING slug`,
    [userId, kind, resourceIds, now, reason]
  );
  return rows.map((r) => r.slug);
}

/**
 * An owner's own visibility action on a binder or list supersedes a leftover
 * 'delete' reason. The reason survives a restore push on purpose (Undo's
 * Make public reads it), but one the owner never acted on must not stay
 * redeemable for months: `POST /restorable/publish` would put the page up
 * long after the delete. Called by the Private choice and by minting a link
 * or friends share, whether or not a page was live. Never by a sync push.
 */
export async function supersedeDeleteReason(
  db: QueryClient,
  userId: string,
  kind: 'binder' | 'list',
  resourceId: string,
  reason: 'owner' | 'share'
): Promise<void> {
  await db.query(
    `UPDATE resource_publications SET unpublished_reason = $4
       WHERE user_id = $1 AND kind = $2 AND resource_id = $3
         AND unpublished_at IS NOT NULL AND unpublished_reason = 'delete'`,
    [userId, kind, resourceId, reason]
  );
}

/**
 * Unpublish binders or lists a delete is taking away (sync push and
 * clear-collection). They pass their transaction's client, after the
 * tombstone UPDATE, so the unpublish commits with the tombstone: a stale
 * device that later re-sends the same id brings the resource back private,
 * never public, and Undo offers Make public for exactly these ('delete').
 *
 * `liveBefore` is the subset of `resourceIds` that was live when this delete
 * ran (a re-sent delete of a tombstone is not in it). One of those whose page
 * was already down for an earlier delete (revived private by a stale device,
 * or an Undo the owner left private) was private at THIS delete, so it stops
 * counting as taken down by a delete and Undo leaves it alone.
 */
export async function unpublishDeleted(
  db: QueryClient,
  userId: string,
  kind: 'binder' | 'list',
  resourceIds: string[],
  liveBefore: string[],
  now: number
): Promise<string[]> {
  if (liveBefore.length > 0) {
    await db.query(
      `UPDATE resource_publications SET unpublished_reason = NULL
         WHERE user_id = $1 AND kind = $2 AND resource_id = ANY($3::text[])
           AND unpublished_at IS NOT NULL AND unpublished_reason = 'delete'`,
      [userId, kind, liveBefore]
    );
  }
  return unpublishResources(db, userId, kind, resourceIds, now, 'delete');
}
