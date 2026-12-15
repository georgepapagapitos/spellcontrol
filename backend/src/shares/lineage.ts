import { getPool } from '../db';
import type { PublicDeck } from './projections';

/**
 * Marks a copy's lineage `official` when the deck it was copied from is
 * published by the house account (a precon), so the public badge reads
 * "Copied from the {deck} precon" (style-guide/social.md § Official precons).
 *
 * Checked against the origin's publication, never taken from the copy: a
 * `forkedFrom` blob is the owner's own synced data, so a stored flag (or a
 * typed-in `spellcontrol` handle) would let anyone dress their deck up as a
 * copy of an official precon. A slug that is unknown, unpublished or someone
 * else's leaves the lineage as a plain fork.
 */
export async function verifyLineage(deck: PublicDeck): Promise<PublicDeck> {
  const slug = deck.forkedFrom?.slug;
  if (!slug) return deck;
  const { rows } = await getPool().query<{ is_official: boolean }>(
    `SELECT u.is_official FROM deck_publications dp JOIN users u ON u.id = dp.user_id
      WHERE dp.slug = $1 AND dp.unpublished_at IS NULL LIMIT 1`,
    [slug]
  );
  return rows[0]?.is_official
    ? { ...deck, forkedFrom: { ...deck.forkedFrom!, official: true } }
    : deck;
}
