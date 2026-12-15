import { getPool } from '../db';
import { logger } from '../logger';
import { extractListingFields, type ListingFields } from './listing-fields';
import { invalidateDeckPublicationCache, invalidatePublicUserCache } from './cache';
import { insertPublication } from './insert';
import { invalidatePublicUserCacheById } from './purge';
import { forkedFromSlug, recountDeckCopies } from './copies';
import { invalidateResourcePageCache } from './resource-pages';
import type { AppliedRow } from '../routes/sync';

/** Row kinds a binder page is projected from: its cards, the copies a deck or
 *  cube holds (those leave the binder), and every binder (routing sends each
 *  card to one binder, so editing one can move cards in or out of another). */
const BINDER_PAGE_SOURCES = new Set<AppliedRow['kind']>(['card', 'deck', 'cube', 'binder']);

/**
 * Fire-and-forget companion to `refreshDeckPublications` for binders and lists,
 * run after a sync push or clear-collection commits. Their pages and the
 * owner's profile shelf read live rows, so there is nothing to copy; this
 * drops the 60 s cache entries that would keep serving old data:
 *
 * - every live binder page the owner has, when the batch touched a card, deck,
 *   cube or binder row (any of them can change what a binder holds);
 * - the page of each binder or list the batch upserted or deleted;
 * - the owner's profile, when one of those has a publication row at all, live
 *   or unpublished (the shelf shows names, and a delete in this same batch has
 *   just unpublished the row, so "live" would miss exactly that case).
 *
 * A list page is projected from the list row alone, so only a list's own row
 * clears it. The unpublish on delete happens earlier, inside the transaction.
 */
export async function invalidateResourcePublications(
  userId: string,
  applied: AppliedRow[]
): Promise<void> {
  const binders = applied.filter((r) => r.kind === 'binder').map((r) => r.id);
  const lists = applied.filter((r) => r.kind === 'list').map((r) => r.id);
  const binderContents = applied.some((r) => BINDER_PAGE_SOURCES.has(r.kind));
  if (!binderContents && lists.length === 0) return;
  const { rows } = await getPool().query<{ slug: string; resource_id: string }>(
    `SELECT slug, resource_id FROM resource_publications
      WHERE user_id = $1
        AND ((kind = 'binder' AND (resource_id = ANY($2::text[])
                                   OR ($4 AND unpublished_at IS NULL)))
          OR (kind = 'list' AND resource_id = ANY($3::text[])))`,
    [userId, binders, lists, binderContents]
  );
  for (const { slug } of rows) invalidateResourcePageCache(slug);
  const named = new Set([...binders, ...lists]);
  if (rows.some((r) => named.has(r.resource_id))) await invalidatePublicUserCacheById(userId);
}

/**
 * Fire-and-forget consistency hook called after a `/api/sync` push commits
 * (see routes/sync.ts, which never awaits this). Keeps the denormalized
 * `deck_publications` listing columns fresh for an already-published deck
 * that was upserted, and fully removes (+ cache-invalidates) the publication
 * for one that was tombstoned.
 *
 * It is also where a NEW deck becomes public by default. A deck created by a
 * current signed-in client carries `initialVisibility` ('public' or
 * 'private'), and the first time the server sees that deck with no
 * publication row, this records the choice: a live row, or an already
 * unpublished one. After that a row always exists, so the field is never
 * read again. That's what keeps it safe on a last-write-wins row: a stale
 * device re-sending the deck can't re-publish something its owner has since
 * made private. Decks from before this shipped carry no intent and stay
 * exactly as they were.
 *
 * Uses a fresh `getPool().query()`, never the sync route's transaction
 * `client` — by the point this runs, that transaction has already committed
 * and its connection been released back to the pool, so reusing it would
 * race the next request that checks it out.
 *
 * Every row is independently try/caught: one bad row is logged and skipped,
 * never taking down the rest of the batch's refresh.
 *
 * Last, it recounts `copy_count` for any public deck this push copied from.
 * A deleted deck recounts everything: its tombstone no longer says what it
 * was a copy of (see copies.ts).
 */
export async function refreshDeckPublications(
  userId: string,
  applied: AppliedRow[]
): Promise<void> {
  const pool = getPool();
  const copiedFrom = new Set<string>();
  let sawDelete = false;

  for (const row of applied) {
    if (row.kind !== 'deck') continue;
    try {
      if (row.deletedAt !== null) {
        sawDelete = true;
        // The owner's bracket feedback is about this deck; it goes with it.
        await pool.query(`DELETE FROM bracket_votes WHERE user_id = $1 AND deck_id = $2`, [
          userId,
          row.id,
        ]);
        // A deleted deck can never come back published under the same rev —
        // full deletion (not soft-unpublish) is correct.
        const deleted = await pool.query<{ slug: string }>(
          `DELETE FROM deck_publications WHERE user_id = $1 AND deck_id = $2 RETURNING slug`,
          [userId, row.id]
        );
        const slug = deleted.rows[0]?.slug;
        if (slug) {
          const user = await pool.query<{ username: string }>(
            `SELECT username FROM users WHERE id = $1`,
            [userId]
          );
          const username = user.rows[0]?.username;
          invalidateDeckPublicationCache(slug);
          if (username) invalidatePublicUserCache(username);
        }
        continue;
      }

      const deck = await pool.query<{ data: unknown }>(
        `SELECT data FROM user_decks WHERE user_id = $1 AND id = $2`,
        [userId, row.id]
      );
      const forkSlug = forkedFromSlug(deck.rows[0]?.data);
      if (forkSlug) copiedFrom.add(forkSlug);
      const fields = extractListingFields(deck.rows[0]?.data);
      if (!fields) continue; // malformed, or nothing found — no-op

      // `deck_rev < $11` makes a redelivered/retried push with the same or
      // older rev a correct no-op, and this naturally no-ops (0 rows) for any
      // deck with no publication row.
      const refreshed = await pool.query(
        `UPDATE deck_publications
            SET deck_name = $3, format = $4, commander_name = $5,
                commander_image_normal = $6, og_art_crop = $7, color_identity = $8::jsonb,
                bracket = $9, estimated_bracket = $10, card_count = $11, deck_rev = $12,
                updated_at = $13, estimated_bracket_floor = $14, bracket_scheme = $15
          WHERE user_id = $1 AND deck_id = $2 AND deck_rev < $12`,
        [
          userId,
          row.id,
          fields.name,
          fields.format,
          fields.commanderName,
          fields.commanderImageNormal,
          fields.ogArtCrop,
          JSON.stringify(fields.colorIdentity),
          fields.bracket,
          fields.estimatedBracket,
          fields.cardCount,
          row.rev,
          Date.now(),
          fields.estimatedBracketFloor,
          fields.bracketScheme,
        ]
      );
      if (refreshed.rowCount === 0)
        await publishByDefault(userId, row.id, row.rev, deck.rows[0]?.data, fields);
    } catch (err) {
      logger.warn(`[publications] sync-hook refresh failed user=${userId} deck=${row.id}`, err);
    }
  }

  if (!sawDelete && copiedFrom.size === 0) return;
  try {
    await recountDeckCopies(sawDelete ? undefined : [...copiedFrom]);
  } catch (err) {
    logger.warn(`[publications] sync-hook copy recount failed user=${userId}`, err);
  }
}

/**
 * First sight of a deck with a creation intent: record it. A no-op when the
 * deck carries no intent (created before public-by-default, or by a guest),
 * when a row already exists (the ON CONFLICT in insertPublication), and for a
 * public deck on an account a moderator hid.
 *
 * 'friends' is booked exactly like 'private' here (unpublished: not listed,
 * not on the profile). The friends share itself is minted by the client
 * through `POST /api/shares`, the same call ShareDialog's Friends choice
 * makes, which dedupes and retires the other rung. Minting it here as well
 * raced that call and could leave two friends shares, so switching the deck
 * to Private revoked one and left it visible to friends through the other.
 */
async function publishByDefault(
  userId: string,
  deckId: string,
  rev: number,
  data: unknown,
  fields: ListingFields
): Promise<void> {
  const intent = (data as { initialVisibility?: unknown } | null)?.initialVisibility;
  if (intent !== 'public' && intent !== 'private' && intent !== 'friends') return;

  const pool = getPool();
  const exists = await pool.query(
    `SELECT 1 FROM deck_publications WHERE user_id = $1 AND deck_id = $2`,
    [userId, deckId]
  );
  if (exists.rows.length > 0) return;
  if (intent === 'public') {
    const user = await pool.query<{ profile_hidden_at: string | null }>(
      `SELECT profile_hidden_at FROM users WHERE id = $1`,
      [userId]
    );
    if (user.rows[0]?.profile_hidden_at != null) return;
  }

  const inserted = await insertPublication(userId, deckId, fields, rev, Date.now(), {
    unpublished: intent !== 'public',
  });
  if (inserted && intent === 'public') await invalidatePublicUserCacheById(userId);
}
