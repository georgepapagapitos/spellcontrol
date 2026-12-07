import type { PoolClient } from 'pg';
import { getPool } from '../db';
import { invalidateShareContext } from '../shares/context';
import { invalidatePublicUserCacheById } from './purge';
import {
  FALLBACK_NAME,
  invalidateResourcePageCache,
  newResourceSlug,
  type ResourceKind,
} from './resource-pages';

/**
 * Publishing a binder or list (E401), one page or a batch. Each runs in one
 * transaction that first takes FOR SHARE on the live binder or list row, so a
 * delete and a publish serialize:
 *
 * - a delete that got there first holds the row (its tombstone UPDATE); the
 *   lock waits for its COMMIT, re-reads the row as deleted, and the publish
 *   answers not found;
 * - a publish that got there first makes the delete's tombstone UPDATE wait,
 *   so the delete's own unpublish (later in its transaction) sees the new
 *   publication and takes it down.
 *
 * FOR SHARE, not FOR KEY SHARE: the tombstone UPDATE changes no key column, so
 * it takes FOR NO KEY UPDATE, which FOR KEY SHARE does not block. Lock order
 * matches the sync transaction (resource row, then `resource_publications`),
 * so the two cannot deadlock on a single resource.
 */

const TABLE: Record<ResourceKind, string> = { binder: 'user_binders', list: 'user_lists' };

export interface ResourcePublicationRow {
  slug: string;
  published_at: string;
  updated_at: string;
  unpublished_at: string | null;
}

/** Lock the live rows among `ids` (FOR SHARE, in id order) and read each name. */
async function lockLiveNames(
  client: PoolClient,
  userId: string,
  kind: ResourceKind,
  ids: string[]
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; name: string }>(
    `SELECT id, COALESCE(NULLIF(btrim(data->>'name'), ''), $3) AS name
       FROM ${TABLE[kind]}
      WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL
      ORDER BY id
      FOR SHARE`,
    [userId, ids, FALLBACK_NAME[kind]]
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** A publication replaces a link or friends share of the same resource. */
async function retireLesserShares(
  client: PoolClient,
  userId: string,
  kind: ResourceKind,
  ids: string[],
  now: number
): Promise<string[]> {
  const { rows } = await client.query<{ token: string }>(
    `UPDATE shares SET revoked_at = $4
       WHERE user_id = $1 AND kind = $2 AND resource_id = ANY($3::text[])
         AND audience IN ('link', 'friends') AND revoked_at IS NULL
     RETURNING token`,
    [userId, kind, ids, now]
  );
  return rows.map((r) => r.token);
}

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  // A failed ROLLBACK leaves the connection in an unknown state: hand the error
  // to release() so pg destroys it instead of recycling it (as routes/sync.ts does).
  let rollbackFailed: Error | undefined;
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      rollbackFailed = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
    }
    throw err;
  } finally {
    client.release(rollbackFailed);
  }
}

export type PublishOutcome =
  | { status: 'missing' }
  | { status: 'no-slug' }
  | { status: 'ok'; row: ResourcePublicationRow; created: boolean };

/** Publish one binder or list, reusing its slug when it was published before. */
export async function publishOne(
  userId: string,
  kind: ResourceKind,
  resourceId: string
): Promise<PublishOutcome> {
  const now = Date.now();
  const outcome = await inTransaction<PublishOutcome & { tokens?: string[] }>(async (client) => {
    const name = (await lockLiveNames(client, userId, kind, [resourceId])).get(resourceId);
    if (name === undefined) return { status: 'missing' };
    const updated = await client.query<ResourcePublicationRow>(
      `UPDATE resource_publications
          SET name = $4, updated_at = $5, unpublished_at = NULL, unpublished_reason = NULL
        WHERE user_id = $1 AND kind = $2 AND resource_id = $3
        RETURNING slug, published_at, updated_at, unpublished_at`,
      [userId, kind, resourceId, name, now]
    );
    let row = updated.rows[0];
    const created = !row;
    // ON CONFLICT DO NOTHING with no target also absorbs a slug collision, so a
    // retry gets a fresh slug without aborting the transaction.
    for (let attempt = 0; attempt < 3 && !row; attempt++) {
      const inserted = await client.query<ResourcePublicationRow>(
        `INSERT INTO resource_publications
           (user_id, kind, resource_id, slug, name, published_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT DO NOTHING
         RETURNING slug, published_at, updated_at, unpublished_at`,
        [userId, kind, resourceId, newResourceSlug(kind, name), name, now]
      );
      row = inserted.rows[0];
    }
    if (!row) return { status: 'no-slug' };
    const tokens = await retireLesserShares(client, userId, kind, [resourceId], now);
    return { status: 'ok', row, created, tokens };
  });
  if (outcome.status !== 'ok') return outcome;
  for (const t of outcome.tokens ?? []) invalidateShareContext(t);
  invalidateResourcePageCache(outcome.row.slug);
  await invalidatePublicUserCacheById(userId);
  return { status: 'ok', row: outcome.row, created: outcome.created };
}

/**
 * Of `ids`, the ones whose page a delete took down and nothing has put back
 * up: what an Undo of that delete may offer to make public again. It does not
 * require the resource to be live yet: the client asks right after its Undo,
 * when the restore's own write may still be on its way, and only names ids
 * that Undo restored. `republishRestorable` is what checks it is live.
 */
export async function findRestorable(
  userId: string,
  kind: ResourceKind,
  ids: string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await getPool().query<{ resource_id: string }>(
    `SELECT resource_id FROM resource_publications
      WHERE user_id = $1 AND kind = $2 AND resource_id = ANY($3::text[])
        AND unpublished_at IS NOT NULL AND unpublished_reason = 'delete'`,
    [userId, kind, ids]
  );
  return rows.map((r) => r.resource_id);
}

/**
 * Put back up, at the same slug, the pages among `ids` that a delete took
 * down, for resources that are live again and the caller's own. Nothing else
 * is published: a page the owner made private, one a share replaced, one
 * never published, or another account's id is skipped. Returns the ids it
 * published.
 */
export async function republishRestorable(
  userId: string,
  kind: ResourceKind,
  ids: string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const now = Date.now();
  const done = await inTransaction(async (client) => {
    const names = await lockLiveNames(client, userId, kind, ids);
    if (names.size === 0)
      return { rows: [] as { resource_id: string; slug: string }[], tokens: [] };
    const live = [...names.keys()];
    const { rows } = await client.query<{ resource_id: string; slug: string }>(
      `UPDATE resource_publications rp
          SET name = v.name, updated_at = $5, unpublished_at = NULL, unpublished_reason = NULL
         FROM unnest($3::text[], $4::text[]) AS v(id, name)
        WHERE rp.user_id = $1 AND rp.kind = $2 AND rp.resource_id = v.id
          AND rp.unpublished_at IS NOT NULL AND rp.unpublished_reason = 'delete'
        RETURNING rp.resource_id, rp.slug`,
      [userId, kind, live, live.map((id) => names.get(id)!), now]
    );
    const published = rows.map((r) => r.resource_id);
    const tokens = await retireLesserShares(client, userId, kind, published, now);
    return { rows, tokens };
  });
  for (const t of done.tokens) invalidateShareContext(t);
  for (const r of done.rows) invalidateResourcePageCache(r.slug);
  if (done.rows.length > 0) await invalidatePublicUserCacheById(userId);
  return done.rows.map((r) => r.resource_id);
}
