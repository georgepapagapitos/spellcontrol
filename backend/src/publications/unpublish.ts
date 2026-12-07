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

/**
 * Take live binder or list publications down by id, keeping the slug so a
 * later publish reuses the URL. The one statement behind every way a /b or /l
 * page goes private: the owner's Private choice (`DELETE /api/publications`),
 * minting a link or friends share in its place, and deleting the resource
 * (sync push and clear-collection). The delete paths pass their transaction's
 * client, so the unpublish commits with the tombstone: a stale device that
 * later re-sends the same id brings the resource back private, never public.
 *
 * Returns the slugs it took down. It clears no cache, because a caller inside
 * a transaction must wait for COMMIT; callers drop the page and profile caches.
 */
export async function unpublishResources(
  db: QueryClient,
  userId: string,
  kind: 'binder' | 'list',
  resourceIds: string[],
  now: number
): Promise<string[]> {
  if (resourceIds.length === 0) return [];
  const { rows } = await db.query<{ slug: string }>(
    `UPDATE resource_publications SET unpublished_at = $4
       WHERE user_id = $1 AND kind = $2 AND resource_id = ANY($3::text[])
         AND unpublished_at IS NULL
     RETURNING slug`,
    [userId, kind, resourceIds, now]
  );
  return rows.map((r) => r.slug);
}
