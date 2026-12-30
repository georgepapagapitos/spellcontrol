/**
 * From queued mutations to the `/api/sync` POST body. Split out of the driver
 * (`index.ts`) to keep it under its size ceiling.
 */
import type { SyncCardGroupCheck, SyncDeletion, SyncUpsert } from '@/lib/account/auth-api';
import { baseRevFor, cardGroupIdentity, cardGroupKeyStr } from './card-rows';
import * as estore from './entity-store';
import type { EntityKind } from './entity-store';
import type * as queue from './mutation-queue';

/**
 * The outbound upsert for one row. `groupCounts` is passed only for a card
 * that is NEW to this device: joining an already-owned printing+finish group
 * is a cardinality change, so it gets tagged for buildOutbound to verify the
 * group's live membership against the server before the add lands (E129).
 */
export function upsertMutation(
  kind: EntityKind,
  id: string,
  data: unknown,
  importId: string | undefined,
  groupCounts: Map<string, number> | undefined
): queue.Mutation {
  let cardGroup: queue.CardGroup | undefined;
  if (kind === 'card' && groupCounts) {
    const g = cardGroupIdentity(data);
    if (g && (groupCounts.get(cardGroupKeyStr(g)) ?? 0) > 0) cardGroup = g;
  }
  return {
    op: 'upsert',
    kind,
    id,
    data,
    ...(kind === 'card' && importId !== undefined ? { importId } : {}),
    ...(cardGroup ? { cardGroup } : {}),
  };
}

/**
 * The last mutation of each row. The body has two lists and no order between
 * them, so a queued delete and the Undo that followed it must not both be sent:
 * the server would delete (E1190). Across batches the queue's order holds by
 * itself. `pendingDeletes` still names a superseded delete, rightly: the server
 * holds that copy until something is sent.
 */
function lastPerRow(muts: queue.Mutation[]): queue.Mutation[] {
  return [...new Map(muts.map((m) => [`${m.kind}:${m.id}`, m])).values()];
}

/**
 * Cards this tab has sent and the server took. A change saved while that send
 * was on its way was saved before the row had a rev, so the row can't say.
 * Every removal the server reports or delivers takes its card out again.
 */
const acked = new Set<string>();

export function noteAcked(
  applied: ReadonlyArray<{ kind: string; id: string; deletedAt: number | null }>
): void {
  for (const a of applied) {
    if (a.kind !== 'card') continue;
    if (a.deletedAt == null) acked.add(a.id);
    else acked.delete(a.id);
  }
}
export function forgetAcked(): void {
  acked.clear();
}

/** Printing checks the server takes in one request (backend routes/sync.ts). */
const MAX_GROUP_CHECKS = 500;

/**
 * Where the request that begins at `start` ends: after `max` changes, or before
 * the card that would ask for one printing check too many (E1216).
 */
export function batchEnd(muts: readonly queue.Mutation[], start: number, max: number): number {
  const printings = new Set<string>();
  let end = start;
  for (; end < muts.length && end - start < max; end++) {
    const { kind, cardGroup } = muts[end];
    if (kind !== 'card' || !cardGroup) continue;
    const key = cardGroupKeyStr(cardGroup);
    if (printings.size === MAX_GROUP_CHECKS && !printings.has(key)) break;
    printings.add(key);
  }
  return end;
}

/**
 * Build the /api/sync POST body from a batch of mutations. A deck upsert is sent
 * from the device's row, not from the mutation: the row holds the latest edit
 * together with the rev of the server copy it was made on (`syncedRev`, moved
 * only as `deck-base.ts` allows). A row with a rev of its own has nothing left to
 * send: the server holds it already, or it replaced the edit after a refusal.
 *
 * `cardGroupChecks` (E129) gets the same send-time re-derivation treatment,
 * for the same reason: a mutation's `cardGroup` tag (baked at enqueue time)
 * only says WHICH printing it belongs to, never the group's baseline — that's
 * always read fresh from local IDB here, so a chained same-device edit to the
 * same printing asserts against this device's latest confirmed view instead
 * of a value that would already be stale by the time it's sent.
 *
 * A check says "the server holds exactly these copies", and a wrong one gets a
 * new card refused and removed. So none is sent when this device can't know:
 * `pendingDeletes` is null (it has not read the account, so also every drain of
 * the signed-out queue), or a card of the printing is written while a copy of it
 * is `unsure` (its send got no answer, a removal's included, and the server may
 * or may not have taken it).
 */
export async function buildOutbound(
  muts: queue.Mutation[],
  pendingDeletes: readonly queue.Mutation[] | null = muts,
  /** `kind:id` of rows whose send got no answer. */
  unsure: ReadonlySet<string> = new Set()
): Promise<{
  upserts: SyncUpsert[];
  deletions: SyncDeletion[];
  cardGroupChecks?: SyncCardGroupCheck[];
}> {
  const upserts: SyncUpsert[] = [];
  const deletions: SyncDeletion[] = [];
  const candidateGroups = new Map<string, queue.CardGroup>();
  /** Printings this request writes a card of: the server judges those strictly. */
  const written = new Set<string>();
  /** Printings with a copy unaccounted for. */
  const unknown = new Set<string>();
  // Confirmed copies still waiting to be deleted, per group. They are already
  // gone from live IDB (persistKind hard-deletes before enqueueing), but the
  // server still has them — so the baseline the server compares against must
  // include them, or removing ONE of two copies always reads as stale: the
  // client asserted [c-2], the server held [c-1, c-2], and the delete bounced
  // with "A card quantity changed on another device" while both copies came
  // back. That is how a settled trade silently un-settled itself on the
  // accepting device.
  //
  // `pendingDeletes` spans everything still to be sent, not just this request:
  // copies of one printing land in several requests of a big change, and a
  // baseline scoped to one of them under-claims.
  const deletedConfirmedByGroup = new Map<string, string[]>();
  for (const m of pendingDeletes ?? []) {
    if (m.op !== 'delete' || m.kind !== 'card' || !m.cardGroup) continue;
    if (unsure.has(`card:${m.id}`)) unknown.add(cardGroupKeyStr(m.cardGroup));
    if ((m.syncedRev ?? 0) <= 0 && !acked.has(m.id)) continue;
    const key = cardGroupKeyStr(m.cardGroup);
    const arr = deletedConfirmedByGroup.get(key) ?? [];
    arr.push(m.id);
    deletedConfirmedByGroup.set(key, arr);
  }
  for (const m of lastPerRow(muts)) {
    if (m.op === 'upsert') {
      const upsert: SyncUpsert = {
        kind: m.kind,
        id: m.id,
        data: m.data,
        ...(m.kind === 'card' && m.importId !== undefined ? { importId: m.importId } : {}),
      };
      if (m.kind === 'deck') {
        const row = await estore.getById('deck', m.id);
        if (row) {
          if (row.deletedAt != null || row.rev > 0) continue;
          upsert.data = row.data;
          const rev = baseRevFor(row);
          if (rev > 0) upsert.clientRev = rev;
        }
      }
      if (m.kind === 'card' && m.cardGroup) {
        candidateGroups.set(cardGroupKeyStr(m.cardGroup), m.cardGroup);
      }
      if (m.kind === 'card') {
        const g = cardGroupIdentity(m.data);
        if (g) written.add(cardGroupKeyStr(g));
      }
      upserts.push(upsert);
    } else {
      if (m.kind === 'card' && m.cardGroup) {
        candidateGroups.set(cardGroupKeyStr(m.cardGroup), m.cardGroup);
      }
      deletions.push({ kind: m.kind, id: m.id });
    }
  }

  let cardGroupChecks: SyncCardGroupCheck[] | undefined;
  if (pendingDeletes && candidateGroups.size > 0) {
    // Every confirmed copy of a printing, another tab's included: nothing
    // short of the whole store has them. One pass for all the groups.
    const confirmed = new Map<string, string[]>();
    for (const row of await estore.getAllLive('card')) {
      const g = cardGroupIdentity(row.data);
      if (!g) continue;
      const key = cardGroupKeyStr(g);
      if (!candidateGroups.has(key)) continue;
      if (unsure.has(`card:${row.id}`)) unknown.add(key);
      if (baseRevFor(row) <= 0 && !acked.has(row.id)) continue;
      const ids = confirmed.get(key);
      if (ids) ids.push(row.id);
      else confirmed.set(key, [row.id]);
    }
    const checks: SyncCardGroupCheck[] = [];
    for (const g of candidateGroups.values()) {
      const key = cardGroupKeyStr(g);
      // With a copy unaccounted for, only a removal can still be judged: the
      // server asks no more of one than that the copies named are still there.
      if (unknown.has(key) && written.has(key)) continue;
      // Set, not concat: a row restored by an earlier conflict can be live in
      // IDB while its delete is still queued, and a duplicated id would fail
      // the server's exact set comparison for no reason.
      const baseline = [
        ...new Set([...(confirmed.get(key) ?? []), ...(deletedConfirmedByGroup.get(key) ?? [])]),
      ].sort();
      // An empty baseline means the group has no confirmed members yet (a
      // first-time add) — nothing for the server to compare against, so skip
      // sending a check for it at all (it can only ever match trivially).
      if (baseline.length > 0)
        checks.push({ scryfallId: g.scryfallId, finish: g.finish, baseline });
    }
    if (checks.length > 0) cardGroupChecks = checks;
  }

  return { upserts, deletions, cardGroupChecks };
}
