import type { PoolClient } from 'pg';

/**
 * Settling a trade exactly once (E1238 follow-up).
 *
 * A settlement is the caller's own card changes plus the mark that they were
 * made. `POST /api/sync` commits both in ONE transaction: it claims the side
 * here first, under a row lock, and writes nothing unless the claim holds.
 * So a second tab, a second device or a retry after a lost response finds the
 * side already settled and changes nothing, and a request that dies before
 * COMMIT leaves the side unsettled for the next attempt. There is no separate
 * "claimed" state that an interrupted client could leave behind.
 *
 * - `done`: the side is now marked, in the caller's transaction.
 * - `already`: it was marked before. Apply nothing.
 * - `stale`: a copy the plan takes away is no longer there (another device
 *   removed it). Apply nothing; the client pulls and plans again.
 */
export type SettleVerdict = 'done' | 'already' | 'stale';

/** The offer id a sync body asks to settle, or null when it asks for none. */
export function parseSettle(raw: unknown): string | null {
  const offerId = (raw as { offerId?: unknown } | null | undefined)?.offerId;
  return typeof offerId === 'string' && offerId ? offerId : null;
}

/**
 * Returns null when the caller has no accepted offer of that id. Call inside
 * the sync transaction, after the user's rev lock and before any write.
 */
export async function claimSettlement(
  client: PoolClient,
  userId: string,
  offerId: string,
  deletedCardIds: string[]
): Promise<SettleVerdict | null> {
  const { rows } = await client.query<{
    proposer_id: string;
    proposer_settled_at: string | null;
    recipient_settled_at: string | null;
  }>(
    `SELECT proposer_id, proposer_settled_at, recipient_settled_at FROM trade_offers
      WHERE id = $1 AND (proposer_id = $2 OR recipient_id = $2) AND status = 'accepted'
      FOR UPDATE`,
    [offerId, userId]
  );
  if (rows.length === 0) return null;
  const side = rows[0].proposer_id === userId ? 'proposer' : 'recipient';
  if (rows[0][`${side}_settled_at`] !== null) return 'already';

  // Two offers can be settled by two devices at once, each planning to hand
  // over the same copy. Only the first may: the second plans again.
  const ids = [...new Set(deletedCardIds)];
  if (ids.length > 0) {
    const live = await client.query(
      `SELECT 1 FROM user_cards WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
      [userId, ids]
    );
    if (live.rowCount !== ids.length) return 'stale';
  }

  await client.query(
    `UPDATE trade_offers SET ${side}_settled_at = $2, updated_at = $2 WHERE id = $1`,
    [offerId, Date.now()]
  );
  return 'done';
}
