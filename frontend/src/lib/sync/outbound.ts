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

// Which came first: a deck save, or the server's refusal of one. In memory
// only, as the saves waiting to be sent are.
let order = 0;
const savedAt = new WeakMap<queue.Mutation, number>();
const refused = new Map<string, { at: number; rev: number }>();
/** Per deck, the latest save made on each of its last two server copies. */
const latest = new Map<string, Map<number, { at: number; data: unknown }>>();

/** A save has just written this to the device. */
export function noteSaved(m: queue.Mutation): void {
  savedAt.set(m, ++order);
  if (m.kind !== 'deck' || m.op !== 'upsert' || m.clientRev === undefined) return;
  const saves = latest.get(m.id) ?? new Map<number, { at: number; data: unknown }>();
  latest.set(m.id, saves.set(m.clientRev, { at: order, data: m.data }));
  if (saves.size > 2) saves.delete(Math.min(...saves.keys()));
}
/**
 * The server has refused a deck. Returns the latest save this tab made on a
 * copy older than the server's, for the panel: a pull that landed meanwhile
 * may have written the other device's deck over it on the device.
 */
export function noteRefused(deckId: string, serverRev: number): unknown {
  refused.set(deckId, { at: ++order, rev: serverRev });
  const stale = [...(latest.get(deckId) ?? [])].filter(([rev]) => rev < serverRev);
  return stale.sort(([, a], [, b]) => b.at - a.at)[0]?.[1].data;
}

/**
 * A deck save that was waiting behind a refused one, made on a copy older than
 * the server's. Sent now it would claim the rev the refusal brought back, be
 * accepted, and take the other device's change with it (E1214). The conflict
 * panel holds what was on the device then, this save included. A save made on
 * the server's own copy still goes, and so does a delete: a delete always wins.
 */
export function isAnswered(m: queue.Mutation): boolean {
  if (m.kind !== 'deck' || m.op !== 'upsert' || m.clientRev === undefined) return false;
  const last = refused.get(m.id);
  const made = savedAt.get(m);
  return !!last && made !== undefined && made < last.at && m.clientRev < last.rev;
}

/**
 * Build the /api/sync POST body from a batch of mutations. For deck upserts the
 * optimistic-concurrency `clientRev` is re-derived from the LIVE IDB `syncedRev`
 * at send time — never the value baked when the edit was enqueued. A second
 * same-device edit to a deck, made before the first push's ack stamped the new
 * `syncedRev`, would otherwise carry a stale base rev: the server's strict
 * `rev = clientRev` check would reject it as a cross-device conflict, firing a
 * spurious "changed on another device" toast and silently dropping the edit —
 * all on one device. Reading the freshly-stamped `syncedRev` here keeps each
 * dependent push chained to the rev our own prior push produced. A genuine
 * cross-device conflict still trips: that base never got stamped forward locally.
 *
 * `cardGroupChecks` (E129) gets the same send-time re-derivation treatment,
 * for the same reason: a mutation's `cardGroup` tag (baked at enqueue time)
 * only says WHICH printing it belongs to, never the group's baseline — that's
 * always read fresh from local IDB here, so a chained same-device edit to the
 * same printing asserts against this device's latest confirmed view instead
 * of a value that would already be stale by the time it's sent.
 */
export async function buildOutbound(
  muts: queue.Mutation[],
  pendingDeletes: readonly queue.Mutation[] = muts
): Promise<{
  upserts: SyncUpsert[];
  deletions: SyncDeletion[];
  cardGroupChecks?: SyncCardGroupCheck[];
}> {
  const upserts: SyncUpsert[] = [];
  const deletions: SyncDeletion[] = [];
  const candidateGroups = new Map<string, queue.CardGroup>();
  // Confirmed copies still waiting to be deleted, per group. They are already
  // gone from live IDB (persistKind hard-deletes before enqueueing), but the
  // server still has them — so the baseline the server compares against must
  // include them, or removing ONE of two copies always reads as stale: the
  // client asserted [c-2], the server held [c-1, c-2], and the delete bounced
  // with "A card quantity changed on another device" while both copies came
  // back. That is how a settled trade silently un-settled itself on the
  // accepting device.
  //
  // `pendingDeletes` spans the WHOLE outstanding queue, not just this batch
  // (see queue.pendingCardDeletes). Scoping it to the batch is what made
  // "Delete entire collection" unable to finish: a 13k-card clear drains 500
  // ops at a time, almost every printing group has copies in more than one
  // batch, so every batch under-claimed its baseline, the server rejected the
  // deletes as stale and handed the rows straight back.
  const deletedConfirmedByGroup = new Map<string, string[]>();
  for (const m of pendingDeletes) {
    if (m.op !== 'delete' || m.kind !== 'card' || !m.cardGroup) continue;
    if ((m.syncedRev ?? 0) <= 0) continue;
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
        const rev = baseRevFor(await estore.getById('deck', m.id));
        if (rev > 0) upsert.clientRev = rev;
      }
      if (m.kind === 'card' && m.cardGroup) {
        candidateGroups.set(cardGroupKeyStr(m.cardGroup), m.cardGroup);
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
  if (candidateGroups.size > 0) {
    // Every confirmed copy of a printing, another tab's included: nothing
    // short of the whole store has them. One pass for all the groups.
    const confirmed = new Map<string, string[]>();
    for (const row of await estore.getAllLive('card')) {
      if (baseRevFor(row) <= 0) continue;
      const g = cardGroupIdentity(row.data);
      if (!g) continue;
      const key = cardGroupKeyStr(g);
      if (!candidateGroups.has(key)) continue;
      const ids = confirmed.get(key);
      if (ids) ids.push(row.id);
      else confirmed.set(key, [row.id]);
    }
    const checks: SyncCardGroupCheck[] = [];
    for (const g of candidateGroups.values()) {
      const key = cardGroupKeyStr(g);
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
