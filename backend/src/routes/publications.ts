import { Router, type Request, type Response } from 'express';
import { testAwareLimiter } from '../route-utils';
import { requireAuth } from '../auth';
import { requireOwner } from '../owner-guard';
import { getPool } from '../db';
import { extractListingFields } from '../publications/listing-fields';
import { insertPublication, type PublicationRow } from '../publications/insert';
import { invalidateDeckPublicationCache } from '../publications/cache';
import { invalidatePublicUserCacheById } from '../publications/purge';
import { unpublishResources } from '../publications/unpublish';
import { invalidateShareContext } from '../shares/context';
import {
  invalidateResourcePageCache,
  newResourceSlug,
  readResourceName,
  RESOURCE_PATH,
  RP_HAS_LIVE_RESOURCE,
  type ResourceKind,
} from '../publications/resource-pages';

/**
 * Owner-facing publish/unpublish/status endpoints for `deck_publications` —
 * the dedicated publish-model table (not a 4th `shares.audience` value; see
 * PLAN.md §A1). Anonymous public reads live in the sibling `routes/public.ts`
 * (`/api/public/decks/:slug`, `/api/public/users/:username`); nothing here is
 * reachable by an anonymous viewer, and nothing links to any of it from the
 * app yet (W1).
 */
export const publicationsRouter: Router = Router();

// An occasional authed action, not a hot read path — mirrors usersRouter's
// searchLimiter. Shared across all three routes below.
const publishLimiter = testAwareLimiter({ windowMs: 60_000, max: 30 });

const PUBLIC_ORIGIN = 'https://spellcontrol.com';

interface PublicationResponse {
  slug: string;
  url: string;
  publishedAt: number;
  updatedAt: number;
  unpublishedAt: number | null;
  viewCount: number;
  copyCount: number;
}

function toPublication(row: PublicationRow): PublicationResponse {
  return {
    slug: row.slug,
    url: `${PUBLIC_ORIGIN}/d/${row.slug}`,
    publishedAt: Number(row.published_at),
    updatedAt: Number(row.updated_at),
    unpublishedAt: row.unpublished_at === null ? null : Number(row.unpublished_at),
    viewCount: row.view_count,
    copyCount: row.copy_count,
  };
}

/**
 * Retire the lesser visibility rungs once a deck goes public. The client
 * ladder (private → link → friends → public) reads as mutually exclusive, so
 * it has to *be* exclusive: a 'link' or 'friends' share minted earlier would
 * otherwise stay live underneath the publication — an unlisted /s/:token the
 * owner believes they've replaced, still granting access and still listed in
 * Settings → Share links.
 *
 * Lives here, in the publish endpoint, rather than in the client that happened
 * to surface the bug. There are three publish call sites (the ShareDialog
 * ladder, the decks-index visibility action, the creation-time fieldset), and
 * enforcing this in only one of them is exactly how the invariant broke in the
 * first place — so it's enforced where they all converge. Anything that
 * publishes gets it, including whatever publishes next year.
 *
 * 'direct' (send-to-a-friend) shares are deliberately spared: they're
 * recipient-targeted, not a visibility level — the same carve-out
 * resolveDeckVisibility makes on the client.
 */
async function retireLesserRungs(
  userId: string,
  // Same `req.params.deckId` type every other query in this file binds — the
  // deck lookup above has already 404'd anything that isn't a plain id, so no
  // coercion is needed here to be correct.
  deckId: string | string[]
): Promise<void> {
  const result = await getPool().query<{ token: string }>(
    `UPDATE shares SET revoked_at = $3
       WHERE user_id = $1 AND kind = 'deck' AND resource_id = $2
         AND audience IN ('link', 'friends') AND revoked_at IS NULL
     RETURNING token`,
    [userId, deckId, Date.now()]
  );
  // Drop each cached context so the next public read sees the revocation
  // immediately rather than waiting out the TTL — mirrors sharesRouter's own
  // DELETE /:token handling.
  for (const row of result.rows) invalidateShareContext(row.token);
}

publicationsRouter.post(
  '/decks/:deckId',
  publishLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const deckId = req.params.deckId;
    const pool = getPool();

    const deckResult = await pool.query<{ data: unknown; rev: string }>(
      `SELECT data, rev FROM user_decks WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [userId, deckId]
    );
    if (deckResult.rows.length === 0) {
      return res.status(404).json({ error: 'Deck not found.' });
    }
    const { data, rev } = deckResult.rows[0];

    const fields = extractListingFields(data);
    if (!fields || !fields.name.trim()) {
      return res.status(400).json({ error: 'This deck needs a name before it can be published.' });
    }

    // Moderation, fresh from the DB. A publish can't undo a takedown: not a
    // hidden account's, and not a deck a moderator took down. That matters
    // more now that decks publish by default and going public is one tap.
    const userResult = await pool.query<{ profile_hidden_at: string | null }>(
      `SELECT profile_hidden_at FROM users WHERE id = $1`,
      [userId]
    );
    if (userResult.rows[0]?.profile_hidden_at != null) {
      return res.status(403).json({
        error: "A moderator hid this account, so its decks can't be made public.",
      });
    }
    const existing = await pool.query<{ moderated_at: string | null }>(
      `SELECT moderated_at FROM deck_publications WHERE user_id = $1 AND deck_id = $2`,
      [userId, deckId]
    );
    if (existing.rows[0]?.moderated_at != null) {
      return res.status(403).json({
        error: "A moderator took this deck down, so it can't be made public again.",
      });
    }

    const now = Date.now();
    if (existing.rows.length === 0) {
      // Brand-new publication. `null` means the sync hook's default publish
      // won the race to create the row; fall through and update it instead.
      let inserted;
      try {
        inserted = await insertPublication(userId, String(deckId), fields, Number(rev), now);
      } catch {
        return res.status(500).json({ error: 'Could not allocate a unique deck slug.' });
      }
      if (inserted) {
        await retireLesserRungs(userId, deckId);
        await invalidatePublicUserCacheById(userId);
        return res.status(201).json({ publication: toPublication(inserted) });
      }
    }

    // Refresh listing fields + deck_rev/updated_at, and un-hide if the
    // publication was previously unpublished. Deliberately does NOT touch
    // slug/published_at/view_count/copy_count — this is where the
    // frozen-forever slug and preserved counters pay off, for both "refresh
    // a still-live publish" and "republish after unpublish".
    const updated = await pool.query<PublicationRow>(
      `UPDATE deck_publications
          SET deck_name = $3, format = $4, commander_name = $5,
              commander_image_normal = $6, og_art_crop = $7, color_identity = $8::jsonb,
              bracket = $9, estimated_bracket = $10, card_count = $11, deck_rev = $12,
              updated_at = $13, unpublished_at = NULL, estimated_bracket_floor = $14
        WHERE user_id = $1 AND deck_id = $2
        RETURNING slug, published_at, updated_at, unpublished_at, view_count, copy_count`,
      [
        userId,
        deckId,
        fields.name,
        fields.format,
        fields.commanderName,
        fields.commanderImageNormal,
        fields.ogArtCrop,
        JSON.stringify(fields.colorIdentity),
        fields.bracket,
        fields.estimatedBracket,
        fields.cardCount,
        Number(rev),
        now,
        fields.estimatedBracketFloor,
      ]
    );
    await retireLesserRungs(userId, deckId);
    invalidateDeckPublicationCache(updated.rows[0].slug);
    await invalidatePublicUserCacheById(userId);
    return res.status(200).json({ publication: toPublication(updated.rows[0]) });
  }
);

/**
 * Unpublish. 0 rows (never published, or already unpublished) -> 404, safe to
 * retry — mirrors sharesRouter.delete('/:token')'s exact pattern. On success,
 * purges both public-read caches (publications/cache.ts) — mirrors
 * invalidateShareContext's exact treatment of revoke — so the just-
 * unpublished deck disappears from its own page and the owner's profile grid
 * immediately rather than after up to 60s.
 */
publicationsRouter.delete(
  '/decks/:deckId',
  publishLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const deckId = req.params.deckId;
    const result = await getPool().query<{ slug: string }>(
      `UPDATE deck_publications SET unpublished_at = $3
         WHERE user_id = $1 AND deck_id = $2 AND unpublished_at IS NULL
       RETURNING slug`,
      [userId, deckId, Date.now()]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'This deck is not published.' });
    }
    invalidateDeckPublicationCache(result.rows[0].slug);
    await invalidatePublicUserCacheById(req.user!.id);
    res.status(204).end();
  }
);

/**
 * Publish status for the caller's own deck. Always 200 — `publication: null`
 * is a normal "not published yet" state. Already scoped to the caller's own
 * userId, so a foreign deckId just yields the same null response.
 */
publicationsRouter.get(
  '/decks/:deckId',
  requireAuth,
  publishLimiter,
  async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const deckId = req.params.deckId;
    const result = await getPool().query<PublicationRow>(
      `SELECT slug, published_at, updated_at, unpublished_at, view_count, copy_count
         FROM deck_publications WHERE user_id = $1 AND deck_id = $2`,
      [userId, deckId]
    );
    if (result.rows.length === 0) {
      return res.json({ publication: null });
    }
    res.json({ publication: toPublication(result.rows[0]) });
  }
);

/**
 * All of the caller's own publications — live AND unpublished — so a caller
 * (the deck-editor visibility chip, the decks-index "Public" badge) can tell
 * "was public, now isn't" apart from "never published" without a per-deck
 * round-trip. Scoped to the caller's own userId only; another user's rows
 * never appear here (mirrors the single-deck GET above).
 */
publicationsRouter.get(
  '/decks',
  requireAuth,
  publishLimiter,
  async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const result = await getPool().query<{
      deck_id: string;
      slug: string;
      unpublished_at: string | null;
      view_count: number;
      copy_count: number;
    }>(
      `SELECT deck_id, slug, unpublished_at, view_count, copy_count
         FROM deck_publications WHERE user_id = $1`,
      [userId]
    );
    res.json({
      publications: result.rows.map((row) => ({
        deckId: row.deck_id,
        slug: row.slug,
        unpublishedAt: row.unpublished_at === null ? null : Number(row.unpublished_at),
        viewCount: row.view_count,
        copyCount: row.copy_count,
      })),
    });
  }
);

/**
 * Public binder and list pages (E401). Same ladder as decks: publishing retires
 * the resource's link/friends shares, minting one retires the publication
 * (routes/shares.ts). A binder or list has no moderation state of its own, but
 * an account a moderator hid can't put new pages up.
 */
interface ResourcePublicationRow {
  slug: string;
  published_at: string;
  updated_at: string;
  unpublished_at: string | null;
}

function toResourcePublication(kind: ResourceKind, row: ResourcePublicationRow) {
  return {
    slug: row.slug,
    url: `${PUBLIC_ORIGIN}${RESOURCE_PATH[kind]}${row.slug}`,
    publishedAt: Number(row.published_at),
    updatedAt: Number(row.updated_at),
    unpublishedAt: row.unpublished_at === null ? null : Number(row.unpublished_at),
    // Binder and list pages carry no counters; the dialog reads the same shape as a deck's.
    viewCount: 0,
    copyCount: 0,
  };
}

function registerResourceRoutes(kind: ResourceKind, segment: string): void {
  const base = `/${segment}/:resourceId`;
  const noun = kind === 'binder' ? 'binder' : 'list';

  publicationsRouter.post(base, publishLimiter, requireOwner, async (req, res) => {
    const userId = req.user!.id;
    const resourceId = String(req.params.resourceId);
    const pool = getPool();
    const name = await readResourceName(userId, kind, resourceId);
    if (name === null) return res.status(404).json({ error: `${noun} not found.` });

    const hidden = await pool.query<{ profile_hidden_at: string | null }>(
      `SELECT profile_hidden_at FROM users WHERE id = $1`,
      [userId]
    );
    if (hidden.rows[0]?.profile_hidden_at != null) {
      return res.status(403).json({
        error: `A moderator hid this account, so its ${noun}s can't be made public.`,
      });
    }

    const now = Date.now();
    // Both statements re-check that the resource is live, in the same statement:
    // the name read above can race a delete on another device, and a publish
    // landing after that delete commits must not bring the tombstone back public.
    const existing = await pool.query<ResourcePublicationRow>(
      `UPDATE resource_publications rp
          SET name = $4, updated_at = $5, unpublished_at = NULL
        WHERE rp.user_id = $1 AND rp.kind = $2 AND rp.resource_id = $3
          AND ${RP_HAS_LIVE_RESOURCE}
        RETURNING slug, published_at, updated_at, unpublished_at`,
      [userId, kind, resourceId, name, now]
    );
    let row = existing.rows[0];
    let created = false;
    if (!row) {
      for (let attempt = 0; attempt < 3 && !row; attempt++) {
        const inserted = await pool
          .query<ResourcePublicationRow>(
            `INSERT INTO resource_publications
               (user_id, kind, resource_id, slug, name, published_at, updated_at)
             SELECT rp.* FROM (VALUES ($1::text, $2::text, $3::text, $4::text, $5::text,
                                       $6::bigint, $6::bigint))
                    AS rp(user_id, kind, resource_id, slug, name, published_at, updated_at)
              WHERE ${RP_HAS_LIVE_RESOURCE}
             ON CONFLICT DO NOTHING
             RETURNING slug, published_at, updated_at, unpublished_at`,
            [userId, kind, resourceId, newResourceSlug(kind, name), name, now]
          )
          .catch(() => null);
        row = inserted?.rows[0] as ResourcePublicationRow;
        created = !!row;
      }
      if (!row) {
        // Deleted since the read above: the same answer as a missing one.
        if ((await readResourceName(userId, kind, resourceId)) === null) {
          return res.status(404).json({ error: `${noun} not found.` });
        }
        return res.status(500).json({ error: 'Could not allocate a unique page address.' });
      }
    }

    // Retire the lesser rungs: a publication replaces a link or friends share.
    const retired = await pool.query<{ token: string }>(
      `UPDATE shares SET revoked_at = $4
         WHERE user_id = $1 AND kind = $2 AND resource_id = $3
           AND audience IN ('link', 'friends') AND revoked_at IS NULL
       RETURNING token`,
      [userId, kind, resourceId, now]
    );
    for (const r of retired.rows) invalidateShareContext(r.token);
    invalidateResourcePageCache(row.slug);
    await invalidatePublicUserCacheById(userId);
    return res.status(created ? 201 : 200).json({ publication: toResourcePublication(kind, row) });
  });

  publicationsRouter.delete(base, publishLimiter, requireOwner, async (req, res) => {
    const slugs = await unpublishResources(
      getPool(),
      req.user!.id,
      kind,
      [String(req.params.resourceId)],
      Date.now()
    );
    if (slugs.length === 0) {
      return res.status(404).json({ error: `This ${noun} is not published.` });
    }
    invalidateResourcePageCache(slugs[0]);
    await invalidatePublicUserCacheById(req.user!.id);
    res.status(204).end();
  });

  publicationsRouter.get(base, requireAuth, publishLimiter, async (req, res) => {
    const result = await getPool().query<ResourcePublicationRow>(
      `SELECT slug, published_at, updated_at, unpublished_at
         FROM resource_publications WHERE user_id = $1 AND kind = $2 AND resource_id = $3`,
      [req.user!.id, kind, String(req.params.resourceId)]
    );
    res.json({
      publication: result.rows[0] ? toResourcePublication(kind, result.rows[0]) : null,
    });
  });
}

registerResourceRoutes('binder', 'binders');
registerResourceRoutes('list', 'lists');
