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
 * - `stale`: a row the plan takes away or re-files is no longer there
 *   (another device removed it). Apply nothing; the client pulls and plans
 *   again.
 */
export type SettleVerdict = 'done' | 'already' | 'stale';

export interface SettleClaim {
  offerId: string;
  /**
   * The other party, as the caller's plan has it. It ties the plan to a side:
   * on a shared device, A's plan sent with B's session names B's own id and
   * claims nothing.
   */
  counterpartyId: string;
}

// Postgres text holds no NUL; letting one through would be a 500.
const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && !v.includes('\0');

/**
 * The claim a sync body carries: null when it carries none. A malformed one is
 * an error, never ignored: the changes beside it must not apply as an ordinary
 * write.
 */
export function parseSettle(raw: unknown): { value: SettleClaim | null } | { error: string } {
  if (raw === undefined) return { value: null };
  const claim = raw as Partial<SettleClaim> | null;
  if (!claim || !isId(claim.offerId) || !isId(claim.counterpartyId))
    return { error: 'settleTrade needs an offerId and a counterpartyId.' };
  return { value: { offerId: claim.offerId, counterpartyId: claim.counterpartyId } };
}

type Row = { kind: string; id: string };

/**
 * Returns null when the caller has no accepted offer of that id with that
 * other party. Call inside
 * the sync transaction, after the user's rev lock and before any write.
 */
export async function claimSettlement(
  client: PoolClient,
  userId: string,
  { offerId, counterpartyId }: SettleClaim,
  writes: Row[],
  deletions: Row[]
): Promise<SettleVerdict | null> {
  const { rows } = await client.query<{
    proposer_id: string;
    proposer_settled_at: string | null;
    recipient_settled_at: string | null;
  }>(
    `SELECT proposer_id, proposer_settled_at, recipient_settled_at FROM trade_offers
      WHERE id = $1 AND status = 'accepted'
        AND ((proposer_id = $2 AND recipient_id = $3) OR (recipient_id = $2 AND proposer_id = $3))
      FOR UPDATE`,
    [offerId, userId, counterpartyId]
  );
  if (rows.length === 0) return null;
  const side = rows[0].proposer_id === userId ? 'proposer' : 'recipient';
  if (rows[0][`${side}_settled_at`] !== null) return 'already';

  // Two offers can be settled by two devices at once, each planning to hand
  // over the same copy. Only the first may: the second plans again. A binder
  // deleted elsewhere likewise must not come back through its re-filed pins.
  for (const [table, kind, changed] of [
    ['user_cards', 'card', deletions],
    ['user_binders', 'binder', writes],
  ] as const) {
    const ids = [...new Set(changed.filter((r) => r.kind === kind).map((r) => r.id))];
    if (ids.length === 0) continue;
    const live = await client.query(
      `SELECT 1 FROM ${table} WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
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
