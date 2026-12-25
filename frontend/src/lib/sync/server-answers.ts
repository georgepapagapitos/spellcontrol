/**
 * What a server answer leaves on the device: a pulled page's rows, and a push's
 * result (refusals and accepted revs). Split out of the driver (`index.ts`) to
 * keep it under its size ceiling.
 */
import type { SyncPushResult, SyncRow, SyncUpsert } from '@/lib/account/auth-api';
import { conflictQueue, type DeckConflict } from '@/store/conflicts';
import type { Deck } from '@/store/decks';
import { toast } from '@/store/toasts';
import { baseRevFor } from './card-rows';
import { describeConflicts, isDeckShaped, notifyForeignDeckEdit } from './conflict-copy';
import { recordDeckConflict } from './conflict-metrics';
import { ackedDeck, pulledDeck, refusedDeck } from './deck-base';
import * as estore from './entity-store';
import type { EntityKind } from './entity-store';
import { sameStoredRow, setHeldRev } from './held-rows';
import type * as queue from './mutation-queue';
import { noteAcked, upsertMutation } from './outbound';
import { unhydratedIds } from './partial-pull';
import type { storeRows } from './store-rows';
import { isStale } from './wipe-epoch';

/** Whether the device still holds what was sent. The first test is the cheap one. */
const unchanged = (kind: EntityKind, now: unknown, sent: unknown): boolean =>
  JSON.stringify(now) === JSON.stringify(sent) ||
  (!!now && sameStoredRow(kind, now as object, sent as object));

/** What applying an answer asks of the driver that received it. */
export interface Driver {
  /** What the stores hold, by `kind:id`. */
  storeRows: typeof storeRows;
  /** Rebuilds the stores now, unless the driver is holding that back. */
  hydrate: (epoch: number) => Promise<void>;
  tellRowsSaved: () => void;
  /** Queue these behind whatever is being sent. Not awaited. */
  resend: (muts: queue.Mutation[], epoch: number) => void;
}

export async function applyServerRows(
  rows: SyncRow[],
  notifyForeignDeckEdits: boolean,
  epoch: number,
  driver: Driver,
  deckRule: typeof pulledDeck = pulledDeck
): Promise<void> {
  if (isStale(epoch)) return;
  noteAcked(rows.filter((r) => r.deletedAt != null));
  // What the stores hold for these rows, before any of them is overwritten.
  const heldNow = await driver.storeRows([...new Set(rows.map((r) => r.kind))]);
  if (isStale(epoch)) return;
  const hold = (key: string) => {
    if (!unhydratedIds.has(key)) unhydratedIds.set(key, heldNow.get(key));
  };
  // Batch by kind so each is decided and written in one IDB tx. A deletion is
  // written as a tombstone row (data: null) rather than removed, so one
  // re-delivered on a lagging cursor stays deleted.
  const byKind = new Map<EntityKind, estore.StoredRow[]>();
  for (const r of rows) {
    const arr = byKind.get(r.kind) ?? [];
    arr.push(
      r.deletedAt != null
        ? { id: r.id, data: null, rev: r.rev, deletedAt: r.deletedAt }
        : {
            id: r.id,
            data: r.data,
            rev: r.rev,
            syncedRev: r.rev,
            deletedAt: null,
            ...(r.kind === 'card' ? { importId: r.importId ?? '' } : {}),
          }
    );
    byKind.set(r.kind, arr);
  }
  // Decks have their own rules: an edit still to be sent is not the server's to
  // overwrite (E1240).
  const decks = new Map((byKind.get('deck') ?? []).map((r) => [r.id, r]));
  byKind.delete('deck');
  /** Decks the server's copy has replaced. */
  const changedDeckIds = new Set<string>();
  // A pull can bring back the copy an unsent edit was made on (this device's own
  // earlier send), and must not write over it. A refusal is the server's answer
  // to that edit, so it does.
  const pulled = deckRule === pulledDeck;

  for (const [kind, list] of byKind) {
    if (isStale(epoch)) return;
    for (const r of list) hold(`${kind}:${r.id}`);
    await estore.putMany(
      kind,
      list,
      pulled ? (unsent, next) => next.rev <= baseRevFor(unsent) : undefined
    );
  }
  if (isStale(epoch)) return;

  for (const [id, r] of decks) {
    conflictQueue.follow(id, isDeckShaped(r.data) ? r.data : null, r.rev);
  }
  if (decks.size > 0) {
    await estore.rewriteMany('deck', [...decks.keys()], (id, existing) => {
      const next = deckRule(existing, decks.get(id)!);
      if (!next) return next;
      hold(`deck:${id}`);
      if (next.deletedAt != null || next.rev > baseRevFor(existing)) changedDeckIds.add(id);
      return next;
    });
  }
  if (isStale(epoch)) return;

  // A deck row genuinely changed on the server (another device edited it —
  // incoming rev strictly higher than what we already had) → this device's
  // undo/redo snapshots for that deck are now stale; replaying them would
  // clobber the remote edit (LWW). Drop those stacks. Deletions always
  // invalidate. A same-rev upsert (our own just-pushed row re-delivered) must
  // NOT invalidate — that was dropping a mid-edit undo stack on every idle
  // focus/online pull. Dynamic import avoids a load-order cycle (deck-history
  // → decks store → sync). Only runs when a delta actually delivered deck
  // rows, so idle focus-pulls with nothing new don't touch history at all.
  if (changedDeckIds.size > 0) {
    try {
      const { deckHistory } = await import('@/store/deck-history');
      // Read BEFORE invalidate() clears the stacks: only decks that actually
      // had an undo/redo entry lost something the user could feel (E174) —
      // notifyForeignDeckEdits is false for applyPushResult's own re-apply of
      // OUR rejected push's conflicts, since that path already surfaces its
      // own panel/toast and would otherwise double-notify for the same deck.
      const lostHistoryIds = notifyForeignDeckEdits
        ? [...changedDeckIds].filter((id) => deckHistory.hasHistory(id))
        : [];
      deckHistory.invalidate(changedDeckIds);
      if (lostHistoryIds.length > 0) notifyForeignDeckEdit(lostHistoryIds.length);
    } catch {
      /* history is a UX nicety; never let it break sync */
    }
  }

  await driver.hydrate(epoch);
}

/**
 * Reflect a /api/sync push response onto local state: adopt any conflicts
 * the server reported (reject-stale — keep the server version, drop ours)
 * for decks (per-row optimistic concurrency) and cards (E129's
 * printing-group cardinality check), then stamp the canonical server revs
 * onto our just-written local rows so a later pull re-delivering them is an
 * idempotent no-op. Returns the highest server rev seen (used only as a
 * cross-tab broadcast hint — never as a pull cursor; see the note in push()).
 * Shared by the native queue drain (push) and the web write-through path
 * (webPush).
 *
 * Deck conflicts (E170): rather than just toasting "kept the server
 * version" and discarding the local edit, the pre-overwrite local IDB row is
 * captured here — the ONLY chance to grab it, since applyServerRows below
 * replaces it with the server's data — and queued into the conflict-panel
 * store so the user sees a real diff and can restore their edit on top of
 * the server's version. Falls back to the old toast when either side isn't
 * Deck-shaped (a delete-conflict has `serverData: null`, or malformed data
 * on some pre-migration row) — the panel would have nothing to diff anyway.
 * A conflict-frequency counter fires for every deck conflict regardless of
 * which path it takes (conflict-metrics.ts) — evidence for whether the
 * whole-deck LWW model needs revisiting.
 */
export async function applyPushResult(
  result: SyncPushResult,
  /** What was sent, to tell a deck's own write from another device's. */
  sent: SyncUpsert[],
  epoch: number,
  driver: Driver
): Promise<number> {
  let hint = 0;
  if (isStale(epoch)) return hint;
  const sentDecks = new Map(sent.filter((u) => u.kind === 'deck').map((u) => [u.id, u]));
  const sentData = new Map(sent.map((u) => [`${u.kind}:${u.id}`, u.data]));
  if (result.conflicts && result.conflicts.length > 0) {
    const panelable: DeckConflict[] = [];
    const toastable = result.conflicts.filter((c) => c.kind === 'card');
    const resend: queue.Mutation[] = [];
    await applyServerRows(
      result.conflicts.map((c) => ({
        kind: c.kind,
        id: c.id,
        data: c.serverData,
        rev: c.serverRev,
        deletedAt: c.serverData == null ? Date.now() : null,
        ...(c.importId !== undefined ? { importId: c.importId } : {}),
      })),
      false,
      epoch,
      driver,
      (existing, theirs) => {
        const out = refusedDeck(existing, sentDecks.get(theirs.id), theirs);
        const c = result.conflicts!.find((x) => x.kind === 'deck' && x.id === theirs.id)!;
        if (out.resend) {
          resend.push(upsertMutation('deck', c.id, out.write!.data, undefined, undefined));
        } else if (isDeckShaped(out.mine) && (c.serverData == null || isDeckShaped(c.serverData))) {
          recordDeckConflict(c.id);
          panelable.push({
            id: c.id,
            localDeck: out.mine,
            serverDeck: c.serverData == null ? null : (c.serverData as Deck),
            serverRev: c.serverRev,
            detectedAt: Date.now(),
          });
        } else if (!existing || out.mine !== undefined) {
          recordDeckConflict(c.id);
          toastable.push(c);
        }
        return out.write;
      }
    );
    if (isStale(epoch)) return hint;

    if (panelable.length > 0) conflictQueue.push(panelable);
    if (toastable.length > 0) toast.show({ message: describeConflicts(toastable), tone: 'info' });
    for (const c of result.conflicts) {
      if (c.serverRev > hint) hint = c.serverRev;
    }
    // A tab that had this edit on screen has no newer rev to pull it by.
    driver.tellRowsSaved();
    // Behind whatever is being sent now. Not awaited: it may be this very push.
    if (resend.length > 0) driver.resend(resend, epoch);
  }

  // Stamp the canonical server revs onto local rows. For upserts, the local row
  // exists in IDB with rev=0 — replace its rev so a subsequent pull doesn't
  // re-deliver it. For deletions / cascades, the local row is already gone (the
  // mutator removed it) so there's nothing to update.
  const revsByKind = new Map<EntityKind, Map<string, number>>();
  const deckRevs = new Map<string, number>();
  noteAcked(result.applied);
  for (const a of result.applied) {
    if (a.deletedAt != null) continue;
    setHeldRev(a.kind, a.id, a.rev);
    if (a.kind === 'deck') {
      deckRevs.set(a.id, a.rev);
      continue;
    }
    const revs = revsByKind.get(a.kind) ?? new Map<string, number>();
    revsByKind.set(a.kind, revs.set(a.id, a.rev));
  }
  for (const [kind, revs] of revsByKind) {
    if (isStale(epoch)) return hint;
    await estore.rewriteMany(
      kind,
      [...revs.keys()],
      (id, existing) => {
        if (!existing) return undefined;
        const rev = revs.get(id)!;
        // Edited since it was sent: still to be sent, on top of what was taken.
        // Marked saved, it would never be sent again if its own send failed.
        const data = sentData.get(`${kind}:${id}`);
        const newer =
          estore.isLocalOnly(existing) && !!data && !unchanged(kind, existing.data, data);
        return newer ? { ...existing, syncedRev: rev } : { ...existing, rev, syncedRev: rev };
      },
      true
    );
  }
  if (deckRevs.size > 0) {
    if (isStale(epoch)) return hint;
    await estore.rewriteMany('deck', [...deckRevs.keys()], (id, existing) =>
      ackedDeck(existing, sentDecks.get(id), deckRevs.get(id)!)
    );
  }

  if (result.cursor > hint) hint = result.cursor;
  return hint;
}
