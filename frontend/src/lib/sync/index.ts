import { logger } from '@/lib/util/logger';
import { setApplyingServer } from './applying-server';
import {
  pullSync,
  pushSync,
  clearCollectionSync,
  type SyncRow,
  type SyncUpsert,
  type SyncDeletion,
  type SyncCardGroupCheck,
  type SyncPushResult,
} from '@/lib/account/auth-api';
import * as queue from './mutation-queue';
import * as estore from './entity-store';
import { isWipePending, reportLoadFailure, wipePersistent } from './local-wipe';
import { clearOwner, loadOwner, saveOwner } from './owner-key';
import { areWritesLocked, bumpWipeEpoch, currentWipeEpoch, isStale, isWiped } from './wipe-epoch';
import { setSettledOwner } from './settled-owner';
import { lockWrites, unlockWrites } from './wipe-epoch';
import { announceDeviceSession, isForeignSession, rotateDeviceSession } from './device-session';
import { markForeignSession } from './device-session';
import { emptyAccountStores, hideAccountStores, resetInMemoryStores } from './reset-stores';
import { clearLockMark, isLockMarked, markLock } from './session-lock';
import { migrateLegacyCubesWith } from './legacy-cubes';
import { noteSessionRejected } from './session-rejected';
import type { EntityKind } from './entity-store';
import { applyPrices } from '@/lib/collection/card-prices';
import {
  baseRevFor,
  cardGroupIdentity,
  cardGroupKeyStr,
  seedCardPrices,
  stripCardPrice,
  type EnrichedCardish,
} from './card-rows';
import { freshenCollectionImages, freshenDeckImages } from '@/lib/cards/card-image-versions';
import { remapAllAllocations } from '@/lib/cube/remap-cube-allocations';
import { toast } from '@/store/toasts';
import { conflictQueue, type DeckConflict } from '@/store/conflicts';
import { recordDeckConflict } from './conflict-metrics';
import { describeConflicts, isDeckShaped, notifyForeignDeckEdit } from './conflict-copy';
import type { EnrichedCard } from '@/types/index';
import type { Deck } from '@/store/decks';
import { offlineSavedLine } from '@/lib/util/shared-copy';

/**
 * Whether a mutation should go to the durable IDB outbox + debounced drain
 * (vs. immediate server write-through). True for a not-yet-signed-in guest —
 * their local edits must persist and promote to the server on sign-in (the
 * "build logged-out, then sign in" flow, e.g. copying a shared deck). A
 * signed-in client is a thin online client: it writes straight through with no
 * durable outbox.
 */
function shouldQueueLocally(): boolean {
  return !currentOwnerId;
}

/**
 * Delta-sync driver.
 *
 * Server is the source of truth for authed users. Local state lives in IDB
 * (`entity-store`) plus a durable mutation queue (`mutation-queue`); the
 * Zustand stores hold a hydrated in-memory view. Every mutation flows:
 *
 *   1. Store mutator updates in-memory state.
 *   2. Mutator calls one of the persistXxxState helpers below.
 *   3. The helper diffs the new in-memory shape against IDB, writes the
 *      changed rows to entity-store, and enqueues per-row upserts/deletes.
 *   4. A debounced push() drains the queue, POSTs to /api/sync, and stamps
 *      the canonical server revs back onto the local rows. (Signed-in web
 *      clients skip the durable queue and write through immediately via
 *      webPush; native + logged-out guests keep the debounced queue.)
 *
 * Web has no durable queue, so its outbox is the IDB rows themselves: a row
 * still at rev 0 after a failed write-through (or a tab closed mid-push) is
 * kept, counted as pending, and re-sent on the next start / online / focus /
 * Retry (see `webUnsyncedIds`, `pushUnsyncedRows`). A bulk import detaches
 * its push (`PersistOptions.detachPush`) so the UI can hand the collection
 * back while the many-request push finishes in the background, reporting
 * slice progress through `getPushProgress`.
 *
 * Every pull is paged delta `GET /api/sync?since=<cursor>`; tombstones in
 * the response remove the row locally so a deletion on one device shows up
 * on every other device the next time it pulls. No whole-blob PUT, no
 * baseVersion, no 409. Last-write-wins per row for every kind except decks:
 * when clientRev > 0 the server may reject a stale deck write and return it
 * as a conflict in-band; the client re-applies the server version locally.
 *
 * Cards get a narrower version of the same idea (E129): a card row's own
 * `rev` is still unconditional LWW (single-field edits never conflict), but
 * quantity is row CARDINALITY — one row per copy — so two devices adding/
 * removing different copyIds of the same printing from a stale shared count
 * never collide per-row and the server would otherwise silently union to a
 * total neither device intended. `cardGroupChecks` on the push body asserts
 * the client's believed live copyIds for a (scryfallId, finish) group; if the
 * server's actual live set has since changed, every upsert/deletion touching
 * that group in the batch is rejected together and reported via the same
 * `conflicts[]` channel as decks (HTTP 200, never 409).
 */

const CURSOR_KEY = 'spellcontrol-sync-cursor';
const BROADCAST_CHANNEL_NAME = 'spellcontrol-sync-v2';
const BROADCAST_STORAGE_KEY = 'spellcontrol-sync-v2-broadcast';

const PUSH_DEBOUNCE_MS = 500;
/** Ops per /api/sync request when the native durable queue drains. */
const NATIVE_DRAIN_BATCH = 500;
const FOCUS_PULL_THROTTLE_MS = 3000;

let cursor = 0;
let currentOwnerId: string | null = null;
let isPulling = false;
let isPushing = false;
let pushPending = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let lastFocusPullAt = 0;
let listenersAttached = false;
let broadcastChannel: BroadcastChannel | null = null;
/**
 * Suspend-rehydration depth. While > 0, applyServerRows skips the expensive
 * in-memory store rehydration so a caller doing many sync writes in a row
 * (a multi-page bootstrap pull, a bulk import) rehydrates ONCE at the end
 * instead of once per write. A counter, not a boolean, so nested
 * withSuspendedHydration scopes don't prematurely re-enable rehydration.
 */
let hydrationSuspendDepth = 0;
/**
 * `kind:id` of every row a pull has written to IDB that the in-memory stores
 * have not been rebuilt from yet. A pull lands each page in IDB first and the
 * stores catch up only at rehydrateStoresFromIdb() — for a multi-page pull,
 * once at the very end — so in between, a store snapshot is NOT the account:
 * it is missing every row in this set. persistKind diffs a snapshot against
 * IDB and tombstones the difference; handed a mid-pull snapshot it deleted
 * 2,001 of an 11.5k-card account on the server (playtest batch 9: an accepted
 * trade settling on a fresh device, 30s into its first pull). Rows in this set
 * are never tombstoned by a snapshot diff. Cleared by every rehydration.
 */
const unhydratedIds = new Set<string>();
/**
 * One drift-triggered refetch per session (E291). A second one would mean the
 * refetch itself did not converge, which is not a staleness problem and would
 * turn into a pull loop.
 */
let reconciledThisSession = false;

// The applyingServer flag lives in its own module so subscribers can read it
// synchronously without an import cycle. Re-exported so existing
// `sync.isApplyingServer()` callers keep working.
export { isApplyingServer } from './applying-server';
export { backfillOracleIds } from './oracle-backfill';
export { clearStorageKeepingWipeMarker, isWipePending as isLocalWipePending } from './local-wipe';

type SyncState = 'idle' | 'syncing' | 'ready';
let syncedState: SyncState = 'idle';
let lastSyncedAt: number | null = null;
type SyncedListener = () => void;
const syncedListeners = new Set<SyncedListener>();

const sourceId =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;

// ── Public observability API (preserved from the prior driver) ─────────────

export function onSyncedChange(fn: SyncedListener): () => void {
  syncedListeners.add(fn);
  return () => syncedListeners.delete(fn);
}
export function getSyncState(): SyncState {
  return syncedState;
}
export function getLastSyncedAt(): number | null {
  return lastSyncedAt;
}

// ── Legibility signals (surfaced in the header SyncIndicator) ────────────────
// Pending = queued local mutations not yet on the server. Online = navigator
// connectivity. syncError = the last push OR pull failed (kept separate so a
// failed push isn't masked by a later successful pull). All three notify via
// the same onSyncedChange listeners so the UI can render honest status.
let pendingCount = 0;
let online = typeof navigator !== 'undefined' && 'onLine' in navigator ? navigator.onLine : true;
let pushError = false;
let pullError = false;
let syncError = false;

export function getPendingCount(): number {
  return pendingCount;
}
/**
 * The header's count (`getPendingCount`), re-read now: the durable queue plus
 * THIS tab's unsynced rows. Another tab's failed write-through is not in it;
 * `countUnsavedOnDevice` adds those. A failed IndexedDB read throws, so a
 * caller can treat an unreadable count as unknown, never as the last number.
 */
export async function countPendingNow(): Promise<number> {
  const n = (await queue.size()) + webUnsyncedIds.size;
  if (n !== pendingCount) {
    pendingCount = n;
    emit();
  }
  return n;
}
/**
 * What sign-out would lose: this tab's count, or every rev-0 row on the
 * device (any tab's), whichever is larger. The two overlap, so not summed.
 * Throws when either can't be read.
 */
export async function countUnsavedOnDevice(): Promise<number> {
  const rows = Math.max(await countPendingNow(), await estore.countLocalOnly());
  return rows + (await countPendingGames());
}
/**
 * Games finished offline that wait on the device to post at the next sign-in
 * (E1125). A wipe drops them too, so they count as unsaved.
 */
export async function countPendingGames(): Promise<number> {
  const { usePlayStore } = await import('@/store/play');
  return usePlayStore.getState().pendingResults.length;
}
/**
 * True while a web push is in flight. Its rows aren't in this tab's count
 * until it fails, so sign-out reads an active push as "not known to be saved".
 */
export function isWebPushActive(): boolean {
  return webPushActive > 0;
}
export function isOnline(): boolean {
  return online;
}
export function hasSyncError(): boolean {
  return syncError;
}

/**
 * Slice-level progress of a multi-request web push (a big import saving to the
 * account). `done`/`total` count /api/sync requests; `ops` is the row count the
 * whole push carries. null when no chunked push is running — a single-request
 * push is over before anyone could read it, so it never reports.
 */
export interface PushProgress {
  done: number;
  total: number;
  ops: number;
}
let pushProgress: PushProgress | null = null;

export function getPushProgress(): PushProgress | null {
  return pushProgress;
}
function setPushProgress(p: PushProgress | null): void {
  pushProgress = p;
  emit();
}

/**
 * Web's stand-in for the native durable outbox: `kind:id` of every live IDB
 * row that is local-only (rev 0) and NOT currently in flight — a write-through
 * that failed, or rows a closed tab left half-pushed. They stay on the device
 * (never reverted), count as pending in the header, block the drift wipe in
 * `pull()`, and are re-sent by `pushUnsyncedRows` on start / online / focus /
 * the toast's Retry. Native never populates it: its queue plays this role.
 */
const webUnsyncedIds = new Set<string>();
/** Web pushes in flight (serialized, so 0 or 1 in practice). */
let webPushActive = 0;
/**
 * `kind:id` of every rev-0 row the LAST `rehydrateStoresFromIdb` read. A
 * by-product of a read that happens anyway, so `startSync` can seed
 * `webUnsyncedIds` without a second full pass over IDB.
 */
let hydratedUnsyncedIds = new Set<string>();

function emit(): void {
  for (const fn of syncedListeners) fn();
}
function markSynced(): void {
  lastSyncedAt = Date.now();
  emit();
}

/** Re-read the outstanding local work (durable queue + web unsynced rows). */
async function refreshPending(): Promise<void> {
  try {
    await countPendingNow();
  } catch {
    /* ignore — a transient IDB read failure shouldn't crash the UI */
  }
}
function setOnline(v: boolean): void {
  if (v !== online) {
    online = v;
    emit();
  }
}
function recomputeError(): void {
  const v = pushError || pullError;
  if (v !== syncError) {
    syncError = v;
    emit();
  }
}

// ── Cursor + owner persistence ─────────────────────────────────────────────

function loadCursor(): number {
  try {
    const v = localStorage.getItem(CURSOR_KEY);
    const n = v ? Number(v) : 0;
    cursor = Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    cursor = 0;
  }
  return cursor;
}
function saveCursor(v: number): void {
  cursor = v;
  try {
    localStorage.setItem(CURSOR_KEY, String(v));
  } catch {
    /* ignore */
  }
}
function clearCursor(): void {
  cursor = 0;
  try {
    localStorage.removeItem(CURSOR_KEY);
  } catch {
    /* ignore */
  }
}
/** The account the device's rows belong to (the owner key), or null. */
export const deviceOwnerId = (): string | null => loadOwner();
/**
 * Who holds the device's rows, and since which hand-over: read before a
 * session check goes out, so the guest hydrate it leads to can tell whether
 * another tab signed the device in or out meanwhile (any hand-over moves the
 * stamp, a same-account sign-in included).
 */
export async function deviceCheckpoint(): Promise<string> {
  // Adopt first: on a device's first boot after this build, adopting writes
  // its first stamp, which would otherwise read as a change (E1127).
  await estore.confirmDeviceSession();
  return `${loadOwner() ?? ''}:${await estore.readDeviceStamp()}`;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/** The guest hydrate found an ended session's unsaved changes (E1125). */
export interface SessionLock {
  /** How many, or null when the count couldn't be read. */
  unsynced: number | null;
  /** How many of them are games played offline, waiting to post. */
  games: number;
}

/**
 * What a guest hydrate found: nothing to hold back (null), an expired
 * session's lock, or 'recheck' when the device was signed in after the
 * session check that made this tab a guest, which is stale now.
 */
export type LocalHydrate = SessionLock | 'recheck' | null;

/**
 * Guest-mode hydration. Loads the local IDB rows into the in-memory stores
 * without starting sync — guests have no account, so nothing is ever pushed
 * and their data lives only in this device's IDB until they later sign in.
 * Resolves with a lock instead when the rows belong to an account whose
 * session ended (see `lockEndedSession`). `checkpoint` is `deviceCheckpoint()`
 * as it was when the session check that made this tab a guest was sent.
 */
/** Bumped by every sign-in: a guest hydrate that started before one stops (E1127). */
let signInGeneration = 0;

export async function hydrateLocal(checkpoint?: string): Promise<LocalHydrate> {
  const generation = signInGeneration;
  // Another tab signed this device in or out, and this one is reloading.
  if (!(await estore.confirmDeviceSession())) return null;
  // A sign-out whose wipe failed left the last account's rows behind: finish
  // that first, and if it still fails show nothing rather than those rows.
  // Only the account stores are settled empty; the guest's own device state
  // (a working cube, preferences) is not the last account's and stays.
  if (isWipePending()) {
    if (!(await wipePersistent())) {
      // Not a foreign tab's to blank: the play store persists what it holds.
      if (!isForeignSession()) await emptyAccountStores();
      return null;
    }
    // Recovered: finish what the failed wipe skipped, so the guest starts on
    // a device that holds nothing of the last account. Without the owner key
    // cleared, signing in to another account would wipe the guest's work.
    clearCursor();
    clearOwner();
    clearLockMark();
    await resetInMemoryStores();
  }
  // An owner with nobody signed in: that account's session ended on the
  // server. Its rows are never shown to whoever is here now. Unless the device
  // changed hands after the check was sent: another tab signed it in
  // meanwhile, so the check is stale, and a lock now would offer to clear
  // what that sign-in just adopted.
  // A lock marker with no owner key and no wipe owed guards nothing: it would
  // only push a guest into clearing their own rows (E1127).
  if (!loadOwner()) clearLockMark();
  if (loadOwner()) {
    // A checkpoint that can't be read now proves nothing: lock as usual.
    const now = await deviceCheckpoint().catch(() => checkpoint);
    if (checkpoint !== undefined && checkpoint !== now) return 'recheck';
    return lockEndedSession(() => generation === signInGeneration);
  }
  loadCursor();
  await estore.deleteLegacyDatabasesOnce();
  await rehydrateStoresFromIdb();
  return null;
}

/**
 * The rows on this device belong to an account whose session the server
 * ended (E1125). Sessions last a fixed 30 days, so every device gets here, and
 * it must lose nothing: no wipe, whatever is or isn't unsaved. The rows stay,
 * the owner key stays, nothing is shown to whoever is here and nothing is
 * written until that account signs back in (which restores everything) or
 * someone clears the device. A different account signing in still wipes
 * them (the owner mismatch). The count is for the dialog's words.
 */
async function lockEndedSession(current: () => boolean): Promise<SessionLock | null> {
  // Someone signed in while this hydrate ran: a late lock would hit them.
  if (!current()) return null;
  detachLifecycleListeners();
  lockWrites();
  markLock();
  resetDriverState();
  syncedState = 'idle';
  emit();
  await hideAccountStores(current);
  if (!current()) return null;
  let unsynced: number | null;
  let games = 0;
  try {
    games = await countPendingGames();
    unsynced = await countUnsavedOnDevice();
  } catch {
    unsynced = null;
  }
  return { unsynced, games };
}

/**
 * "Clear this device" from the expired-session lock. Only while the lock
 * still stands (marked on the device, or held in this tab if the marker
 * couldn't be written): a sign-in in another tab, even after a full page
 * load, lifts it and hands the device over, and then this tab reloads instead
 * of deleting rows that are no longer locked. False means reloading.
 */
export async function clearLockedDevice(): Promise<boolean> {
  // A wipe still owed (a sign-out's, or a clear's) can always be retried.
  // An owner key with nobody signed in is the device's rows too (a hydrate
  // that threw before it could lock, E1127): Clear must not just reload.
  const locked = isLockMarked() || areWritesLocked() || isWipePending() || !!loadOwner();
  if (!locked || !(await estore.confirmDeviceSession())) {
    markForeignSession();
    return false;
  }
  try {
    await stopSyncAndWipeLocal();
  } catch (err) {
    // Found foreign partway: nothing was cleared and the tab is reloading.
    if (isForeignSession()) return false;
    throw err;
  }
  return true;
}

/**
 * Starts the sync lifecycle for a signed-in user. Drains anything queued
 * locally first (e.g. mutations made while offline), then pulls deltas since
 * the saved cursor and applies them. Idempotent — calling it twice for the
 * same user is a no-op-ish (it just re-pulls).
 */
export async function startSync(userId?: string): Promise<void> {
  signInGeneration++;
  syncedState = 'syncing';
  emit();
  if (!(await estore.confirmDeviceSession())) return;

  if (userId) {
    const prior = loadOwner();
    // In memory, or on the device: a sign-in after a full page load (Continue
    // with Google) follows a lock this module instance never saw.
    const wasLocked = areWritesLocked() || isLockMarked();
    if (isWipePending() || (prior && prior !== userId)) {
      // Different user is signing in on this device, or an earlier wipe never
      // finished. Wipe local first so we don't contaminate their account with
      // the prior user's mutations.
      try {
        await stopSyncAndWipeLocalInternal();
      } catch (err) {
        // Still blocked: never hydrate or adopt those rows. Settle on the
        // sync-error path so loaders stop, and keep the old owner key so the
        // next start tries again. local-wipe's notice says what to do.
        logger.error('[sync] could not clear the last account off this device:', err);
        // Shown as this account's only if the wipe provably emptied the
        // stores (games waiting to post included), and never as one whose
        // games may post: fail closed. A foreign tab is reloading.
        if (storesResetByWipe && !isForeignSession()) setSettledOwner(userId, false);
        pullError = true;
        recomputeError();
        syncedState = 'idle';
        emit();
        throw err;
      }
    }
    const ownerSaved = saveOwner(userId);
    currentOwnerId = userId;
    setSettledOwner(userId);
    // The device's rows change hands (a guest's, or a locked session's), so
    // every other tab's view of them is stale (device-session.ts). Not when
    // the owner key can't be written: every boot would then read "no owner",
    // hand over again and reload the other tabs, which would do the same.
    if ((prior !== userId && ownerSaved) || wasLocked) {
      await handOverDevice(rotateDeviceSession());
    }
  }
  loadCursor();
  await estore.deleteLegacyDatabasesOnce();
  // A lock stays on until the stores hold the account again: the hidden
  // stores are empty, and a write diffed against them would tombstone every
  // row (E1125). The read itself is let through the lock.
  try {
    await rehydrateStoresFromIdb(currentWipeEpoch(), true);
  } catch (err) {
    // Stores that couldn't be read are not the account: never let a write
    // diff them against the device, locked or not (E1127). The lock marker
    // stays, so the reload the notice offers is still locked too.
    lockWrites();
    reportLoadFailure(err);
    syncedState = 'idle';
    emit();
    return;
  }
  unlockWrites();
  clearLockMark();
  const epoch = currentWipeEpoch();
  attachLifecycleListeners();
  await refreshPending();

  // Drain any queued local-only mutations first so the server has them
  // before we ask for deltas; then pull whatever the server has newer than
  // our cursor.
  await push();
  // Web: rows a previous session left local-only (a tab closed mid-import, a
  // failed write-through) are still in IDB at rev 0. Send them BEFORE the
  // pull — the drift check there compares row counts with the server, and
  // unsent rows would read as drift and be wiped. Scanned after push() so a
  // guest's just-drained queue rows (now stamped with a rev) aren't re-sent.
  await scanUnsyncedRows();
  await pushUnsyncedRows();
  await pull();

  // Signed out while starting: the wipe already settled the state.
  if (isStale(epoch)) return;
  syncedState = 'ready';
  emit();
}

/**
 * Stop the sync lifecycle and clear local IDB + queue + cursor. Used on
 * logout and on cross-user sign-in. Resets the in-memory stores to empty.
 */
export async function stopSyncAndWipeLocal(): Promise<void> {
  detachLifecycleListeners();
  try {
    await stopSyncAndWipeLocalInternal();
  } finally {
    syncedState = 'idle';
    emit();
  }
}

/** Whether the last wipe got as far as emptying the in-memory stores. */
let storesResetByWipe = false;

async function stopSyncAndWipeLocalInternal(): Promise<void> {
  storesResetByWipe = false;
  // Before any await: everything already in flight is now stale (wipe-epoch.ts).
  bumpWipeEpoch();
  // A hand-over: the new stamp is stored with the row wipe, so no other tab's
  // write lands after it, and they all hear of it (device-session.ts).
  const stamp = rotateDeviceSession();
  const wiped = await wipePersistent(stamp);
  // Another tab took the device over first: its rows, its cursor, its
  // account's keys and the persisted stores are not this tab's to clear, and
  // it has nothing to announce.
  if (!wiped && isForeignSession()) {
    resetDriverState();
    throw new Error('[sync] wipe skipped: another tab signed this device in or out');
  }
  // Told now, so the others stop writing (their persisted stores included)
  // before this tab resets those below.
  announceDeviceSession(stamp);
  clearCursor();
  // A failed wipe keeps the owner key: a different account signing in next
  // still hits the mismatch wipe, even if the marker could not be written.
  // It keeps an expired session's lock on too.
  if (wiped) {
    clearOwner();
    unlockWrites();
    clearLockMark();
  }
  resetDriverState();
  try {
    // Reset in-memory stores. Imported here to avoid a top-level cycle.
    await resetInMemoryStores();
    storesResetByWipe = true;
  } finally {
    // Told again, with a token of its own, once the stores persisted to
    // localStorage are empty too: a tab that read them before the reset
    // (even after the first announcement) loaded before this one, and so
    // reloads when it hears it (E1127). It is never stored as a stamp.
    announceDeviceSession(rotateDeviceSession());
  }
  // The caller still learns of it (local-wipe's notice tells the person).
  if (!wiped) throw new Error('[sync] local wipe incomplete; retried before the next hydrate');
}

/** Store and announce a sign-in's new device-session stamp. */
async function handOverDevice(stamp: string): Promise<void> {
  try {
    // Compare and set: false means another tab handed over first, and this
    // one is foreign now (so the announcement below stays quiet).
    await estore.stampDeviceSession(stamp);
  } catch (err) {
    logger.warn('[sync] could not store the device-session stamp:', err);
  }
  announceDeviceSession(stamp);
}

/** The driver's per-session state, back to signed out. */
function resetDriverState(): void {
  currentOwnerId = null;
  setSettledOwner(null);
  lastSyncedAt = null;
  pendingCount = 0;
  pushError = false;
  pullError = false;
  syncError = false;
  reconciledThisSession = false;
  unhydratedIds.clear();
  webUnsyncedIds.clear();
  hydratedUnsyncedIds = new Set();
  pushProgress = null;
}

/**
 * Empty the collection for a signed-in user by asking the SERVER to tombstone
 * every card, import and list row, rather than enqueuing one delete per row.
 *
 * The queue-per-row path cannot do this reliably: it deletes only what this
 * device has locally, and a device's local view can be a small subset of the
 * account. Rows whose rev sits below the local cursor are never re-delivered by
 * a delta pull, so they are invisible here and survive every attempt. One
 * account held 36,883 live cards while the app could see 500.
 *
 * Returns false for a guest (no account to clear) so the caller falls back to
 * the local-only path. Throws if the request fails, so the caller can report it
 * rather than claiming a wipe that never happened.
 */
export async function clearCollectionRemote(): Promise<boolean> {
  if (!currentOwnerId || !(await estore.confirmDeviceSession())) return false;
  await clearCollectionSync();
  // Queued card/import/list ops are now obsolete and would resurrect rows on
  // the next drain; the local rows are gone server-side, so drop both.
  await queue.dropKinds(['card', 'import', 'list']);
  await estore.wipeKinds(['card', 'import', 'list']);
  await refreshPending();
  // Pull the tombstones so the cursor advances past them — otherwise the next
  // pull replays the whole clear as a delta.
  await pull();
  return true;
}

/**
 * Best-effort push of any queued mutations. Called by `logout()` before the
 * session cookie is invalidated so a pending deletion is sent first.
 */
export async function flushSync(): Promise<void> {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  await push();
  // Web: let a detached (background) push finish, then retry anything it
  // left unsent — logout wipes IDB, so this is the last chance for those rows.
  await webPushChain;
  await pushUnsyncedRows();
}

/**
 * Explicit user-driven refresh (pull-to-refresh): flush any pending local
 * mutations, then pull server deltas. Awaitable so the UI can keep a spinner up
 * until it settles. Bypasses the focus-pull throttle — this is an intentional
 * gesture, not a passive lifecycle event.
 */
export async function refreshNow(): Promise<void> {
  if (!currentOwnerId) return;
  await push();
  await pushUnsyncedRows();
  await pull();
}

/**
 * Re-send the web rows that are still local-only (see `webUnsyncedIds`). The
 * toast's Retry, the online/focus listeners and `startSync` all land here.
 * No-op on native (the durable queue owns retries there) and when nothing is
 * outstanding. Rows are re-read from IDB at send time and anything that has
 * since been stamped with a server rev (a pull delivered it, say) is dropped
 * from the set rather than re-sent.
 */
export async function pushUnsyncedRows(): Promise<void> {
  if (shouldQueueLocally() || webUnsyncedIds.size === 0) return;
  const epoch = currentWipeEpoch();
  const muts: queue.Mutation[] = [];
  for (const kind of estore.ALL_KINDS) {
    const wanted = new Set<string>();
    for (const key of webUnsyncedIds) {
      if (key.startsWith(`${kind}:`)) wanted.add(key.slice(kind.length + 1));
    }
    if (wanted.size === 0) continue;
    const local = await estore.getAllLive(kind);
    const groupCounts = kind === 'card' ? confirmedGroupCounts(local) : undefined;
    for (const row of local) {
      if (!wanted.has(row.id)) continue;
      if (row.rev > 0) {
        webUnsyncedIds.delete(`${kind}:${row.id}`);
        continue;
      }
      // A row with no base rev never reached the server: it is a brand-new
      // copy, so it gets the same printing-group tag a fresh persist would.
      const isNew = baseRevFor(row) <= 0;
      muts.push(
        upsertMutation(kind, row.id, row.data, row.importId, isNew ? groupCounts : undefined)
      );
    }
  }
  if (isStale(epoch)) return;
  await refreshPending();
  if (muts.length === 0) return;
  // Deletes never sit in the unsynced set (a failed delete is reverted), so
  // there is nothing to restore on failure and the priors map stays empty.
  await webPush(muts, new Map(), epoch);
}

/**
 * Seed `webUnsyncedIds` with every live row still at rev 0, from the snapshot
 * the startup hydrate already took (no second pass over IDB). Run once per
 * `startSync`, after the durable queue has drained: a guest's queued rows are
 * rev 0 in that snapshot too, but `pushUnsyncedRows` re-reads each candidate
 * at send time and drops any the drain has since stamped. Native skips it.
 */
async function scanUnsyncedRows(): Promise<void> {
  if (shouldQueueLocally()) return;
  for (const key of hydratedUnsyncedIds) webUnsyncedIds.add(key);
  await refreshPending();
}

// ── Mutation entry points (called from stores) ──────────────────────────────

/**
 * Write a single row to local IDB and enqueue a server upsert. Coalesces in
 * the queue if a previous queued op already targets the same row.
 */
export async function recordUpsert(
  kind: EntityKind,
  id: string,
  data: unknown,
  importId?: string
): Promise<void> {
  // Strip device-local price fields from card data before it becomes a synced
  // row (prices live in card-prices.ts, never on the sync path).
  const syncData =
    kind === 'card' ? stripCardPrice(data as { purchasePrice?: number; pricedAt?: number }) : data;
  const epoch = currentWipeEpoch();
  const prior = await estore.getById(kind, id);
  if (isStale(epoch)) return;
  const syncedRev = baseRevFor(prior);
  await estore.putMany(kind, [
    {
      id,
      data: syncData,
      rev: 0, // local-only marker; server will assign a real rev on push
      ...(syncedRev > 0 ? { syncedRev } : {}),
      deletedAt: null,
      ...(kind === 'card' ? { importId: importId ?? '' } : {}),
    },
  ]);
  const mut: queue.Mutation = {
    op: 'upsert',
    kind,
    id,
    data: syncData,
    ...(kind === 'card' ? { importId: importId ?? '' } : {}),
    ...(kind === 'deck' && syncedRev > 0 ? { clientRev: syncedRev } : {}),
  };
  if (isStale(epoch)) return;
  if (shouldQueueLocally()) {
    await queue.enqueue(mut);
    void refreshPending();
    schedulePush();
  } else {
    await webPush([mut], new Map([[`${kind}:${id}`, prior]]), epoch);
  }
}

/**
 * Remove a row from local IDB and enqueue a server deletion. Card and
 * binder/deck/list deletions are independent — deleting an import on the
 * server cascades to its cards, so the client doesn't need to also enqueue
 * card-deletes for cards belonging to a deleted import (the cascade tombstones
 * arrive on the next pull and rehydrateStores drops them locally).
 */
export async function recordDelete(kind: EntityKind, id: string): Promise<void> {
  const epoch = currentWipeEpoch();
  const prior = await estore.getById(kind, id);
  if (isStale(epoch)) return;
  await estore.deleteMany(kind, [id]);
  const mut: queue.Mutation = { op: 'delete', kind, id };
  if (isStale(epoch)) return;
  if (shouldQueueLocally()) {
    await queue.enqueue(mut);
    void refreshPending();
    schedulePush();
  } else {
    await webPush([mut], new Map([[`${kind}:${id}`, prior]]), epoch);
  }
}

/** Options for the persist helpers. */
export interface PersistOptions {
  /**
   * Web only: resolve once the rows are in IDB and the server push has been
   * queued behind any earlier web write, instead of after the push completes.
   * For a bulk import that turns a many-request push into background work the
   * caller can stop blocking on; progress and failure are reported through
   * `getPushProgress` / the pending count / the toast, exactly as when awaited.
   * Native ignores it (its queue drain is always detached).
   */
  detachPush?: boolean;
}

/**
 * Card-only (E129): confirmed (server-known) member count per printing+finish
 * group, computed once per persist so a brand-new copyId only gets tagged for
 * the reject-stale check when it's joining an ALREADY-owned group. A
 * first-time bulk import creates thousands of brand-new groups with zero
 * pre-existing members — none of those need (or can cheaply afford) the
 * server round-trip a check costs, and skipping them keeps import perf
 * unchanged.
 */
function confirmedGroupCounts(local: estore.StoredRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of local) {
    if (baseRevFor(row) <= 0) continue;
    const g = cardGroupIdentity(row.data);
    if (!g) continue;
    const k = cardGroupKeyStr(g);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/**
 * The outbound upsert for one row. `groupCounts` is passed only for a card
 * that is NEW to this device: joining an already-owned printing+finish group
 * is a cardinality change, so it gets tagged for buildOutbound to verify the
 * group's live membership against the server before the add lands (E129).
 */
function upsertMutation(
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
 * Diff a kind's full in-memory array against the live rows in IDB, write
 * the delta to IDB, and enqueue upserts/deletes. The replacement for the
 * legacy `saveCollection(buildStored(state))` whole-blob pattern: store
 * mutators still call one of these helpers after every mutation, but per-
 * row sync semantics are computed here instead of after a full PUT.
 *
 * Only persists rows that actually changed since the last synced copy: a row
 * already carrying a server rev (>0) whose data is byte-identical to IDB is
 * skipped. Re-pushing those unchanged rows was the "constantly syncing" smell
 * (E38) — one card edit re-enqueued the entire collection — and it also reset
 * every row's server rev to 0 locally. The diff still computes deletions.
 */
async function persistKind<T>(
  kind: EntityKind,
  rows: T[],
  getId: (row: T) => string,
  getImportId?: (row: T) => string,
  opts?: PersistOptions
): Promise<void> {
  const epoch = currentWipeEpoch();
  const local = await estore.getAllLive(kind);
  if (isStale(epoch)) return;
  const localById = new Map(local.map((r) => [r.id, r]));
  const desiredIds = new Set(rows.map(getId));

  const groupConfirmedCounts = kind === 'card' ? confirmedGroupCounts(local) : undefined;

  // O(kind-size) JSON.stringify per call to detect changes — fine at
  // realistic collection sizes (one diff per user action, no network); hash the
  // rows if a profiler ever flags it. Identical stringify ⟹ identical content,
  // so skipping is never lossy. Unpushed rows (rev 0) are never skipped, so a
  // pending mutation that was dropped pre-ack still gets retried.
  const changedRows: estore.StoredRow[] = [];
  const muts: queue.Mutation[] = [];
  for (const r of rows) {
    const id = getId(r);
    const existing = localById.get(id);
    const unchanged =
      existing != null &&
      existing.rev > 0 &&
      existing.deletedAt == null &&
      JSON.stringify(existing.data) === JSON.stringify(r);
    if (unchanged) continue;
    const syncedRev = baseRevFor(existing);
    changedRows.push({
      id,
      data: r,
      rev: 0,
      ...(syncedRev > 0 ? { syncedRev } : {}),
      deletedAt: null,
      ...(kind === 'card' && getImportId ? { importId: getImportId(r) } : {}),
    });
    const mut = upsertMutation(
      kind,
      id,
      r,
      kind === 'card' && getImportId ? getImportId(r) : undefined,
      existing == null ? groupConfirmedCounts : undefined
    );
    if (mut.op === 'upsert' && kind === 'deck' && syncedRev > 0) mut.clientRev = syncedRev;
    muts.push(mut);
  }
  if (changedRows.length > 0) await estore.putMany(kind, changedRows);
  if (isStale(epoch)) return;

  const toDelete: string[] = [];
  let unhydratedKept = 0;
  for (const id of localById.keys()) {
    if (desiredIds.has(id)) continue;
    // Absent from the snapshot because the stores never saw it, not because
    // the user removed it — see unhydratedIds. Skipping is never lossy: the
    // row is live on the server and reaches the store at the next rehydrate.
    if (unhydratedIds.has(`${kind}:${id}`)) {
      unhydratedKept++;
      continue;
    }
    toDelete.push(id);
  }
  if (unhydratedKept > 0) {
    logger.warn(
      `[sync] ${kind} persisted while a pull was landing rows; kept ${unhydratedKept} pulled rows the snapshot had not seen`
    );
  }
  if (toDelete.length > 0) await estore.deleteMany(kind, toDelete);
  if (isStale(epoch)) return;
  for (const id of toDelete) {
    // Removing a copy is always a cardinality change; read its group from the
    // pre-delete local row (estore.deleteMany hard-deletes, so this is our
    // last chance to know which printing it belonged to — E129).
    const prior = localById.get(id);
    const cardGroup = kind === 'card' ? cardGroupIdentity(prior?.data) : undefined;
    const syncedRev = baseRevFor(prior);
    muts.push({
      op: 'delete',
      kind,
      id,
      ...(cardGroup ? { cardGroup } : {}),
      ...(cardGroup && syncedRev > 0 ? { syncedRev } : {}),
    });
  }

  if (muts.length > 0) {
    if (shouldQueueLocally()) {
      await queue.enqueueBatch(muts);
      void refreshPending();
      schedulePush();
    } else {
      // Web: no durable outbox. localById holds the pre-edit rows (read before
      // the optimistic IDB writes above), so it doubles as the revert snapshot
      // for the deletes (upserts that fail stay local — see webPushInner).
      const priors = new Map<string, estore.StoredRow | undefined>();
      for (const m of muts) priors.set(`${m.kind}:${m.id}`, localById.get(m.id));
      const pushed = webPush(muts, priors, epoch);
      if (!opts?.detachPush) await pushed;
    }
  }
}

export const persistCardsState = (
  cards: ReadonlyArray<{ copyId: string; importId?: string }>,
  opts?: PersistOptions
): Promise<void> => {
  // Seed device-local prices from the live cards BEFORE stripping them, so every
  // card-persist path (import/add/move/restore) keeps its price across reloads.
  seedCardPrices(cards as EnrichedCardish[]);
  return persistKind(
    'card',
    (cards as EnrichedCardish[]).map(stripCardPrice),
    (c) => c.copyId,
    (c) => c.importId ?? '',
    opts
  );
};

export const persistImportsState = (
  imports: ReadonlyArray<{ id: string }>,
  opts?: PersistOptions
): Promise<void> =>
  persistKind('import', imports as Array<{ id: string }>, (i) => i.id, undefined, opts);

export const persistBindersState = (binders: ReadonlyArray<{ id: string }>): Promise<void> =>
  persistKind('binder', binders as Array<{ id: string }>, (b) => b.id);

export const persistListsState = (
  lists: ReadonlyArray<{ id: string }>,
  opts?: PersistOptions
): Promise<void> =>
  persistKind('list', lists as Array<{ id: string }>, (l) => l.id, undefined, opts);

export const persistDecksState = (decks: ReadonlyArray<{ id: string }>): Promise<void> =>
  persistKind('deck', decks as Array<{ id: string }>, (d) => d.id);

export const persistGamesState = (games: ReadonlyArray<{ id: string }>): Promise<void> =>
  persistKind('game', games as Array<{ id: string }>, (g) => g.id);

export const persistCubesState = (cubes: ReadonlyArray<{ id: string }>): Promise<void> =>
  persistKind('cube', cubes as Array<{ id: string }>, (c) => c.id);

// ── Oracle-id backfill ───────────────────────────────────────────────────────

/** Device-local one-shot marker so a converged collection isn't re-scanned. */
// ── Pull / push ─────────────────────────────────────────────────────────────

/**
 * Drain the delta stream from the current cursor. Returns whether anything was
 * applied, plus the server's live row counts (only present on the last page).
 *
 * Suspends per-page store rehydration for the whole (possibly many-page) pull
 * so the in-memory stores rebuild exactly ONCE at the end. Without this, a
 * bootstrap pull of a large collection (~12k cards over 6 pages) rebuilt +
 * re-materialized the entire collection on every page — O(pages) full fat-array
 * copies + binder materializations that OOM'd a phone browser on load.
 * applyServerRows still writes each page to IDB per-page; only the expensive
 * in-memory hydration is deferred.
 */
async function pullPages(epoch: number): Promise<{
  appliedAny: boolean;
  counts?: Partial<Record<EntityKind, number>>;
}> {
  // A cursor of 0 means we have no local rows yet (cursor + IDB are wiped
  // together), so there's nothing to delete — tell the server to skip every
  // historical tombstone and send only live rows. Captured once: it applies to
  // every page of this bootstrap pull even as the cursor advances.
  const fresh = cursor === 0;
  let appliedAny = false;
  let counts: Partial<Record<EntityKind, number>> | undefined;
  await withSuspendedHydration(async () => {
    while (true) {
      const page = await pullSync(cursor, undefined, fresh);
      if (isStale(epoch)) break;
      if (page.rows.length > 0) {
        await applyServerRows(page.rows, true, epoch);
        // Never advance a cursor past rows a wipe just threw away.
        if (isStale(epoch)) break;
        saveCursor(page.cursor);
        markSynced();
        appliedAny = true;
      }
      if (!page.hasMore) {
        counts = page.counts;
        break;
      }
    }
  });
  return { appliedAny, counts };
}

/**
 * Has this device drifted out of agreement with the account? (E291)
 *
 * A delta pull only ever returns rows newer than the cursor, so a row that
 * stayed at its old rev while the cursor moved past it — an earlier push the
 * server rejected, for instance — is never re-delivered and vanishes from this
 * device with no way back. One account held 36,883 live cards while its app
 * showed 500 and could not act on the rest. Nothing detected it, because
 * nothing ever compared the two. This does.
 *
 * Skipped while the outbound queue is non-empty: unpushed local writes mean the
 * counts SHOULD differ, and re-bootstrapping then would throw them away.
 */
async function hasDriftedFromServer(
  serverCounts: Partial<Record<EntityKind, number>>
): Promise<boolean> {
  if ((await queue.size()) > 0) return false;
  // Web's equivalents of a non-empty queue: a push still in flight (a big
  // import saving in the background while a focus pull runs) or rows waiting
  // for a retry. Both make the local count legitimately exceed the server's.
  if (webPushActive > 0 || webUnsyncedIds.size > 0) return false;
  for (const kind of estore.ALL_KINDS) {
    const server = serverCounts[kind];
    if (server === undefined) continue; // older server build — nothing to check
    if ((await estore.countLive(kind)) !== server) {
      logger.warn(
        `[sync] local ${kind} count disagrees with the server ` +
          `(local ${await estore.countLive(kind)}, server ${server})`
      );
      return true;
    }
  }
  return false;
}

async function pull(): Promise<void> {
  if (isPulling || !currentOwnerId) return;
  isPulling = true;
  const epoch = currentWipeEpoch();
  try {
    const first = await pullPages(epoch);
    if (isStale(epoch)) return;
    const counts = first.counts;
    let appliedAny = first.appliedAny;

    // Drift means the delta stream can no longer describe the account, so a
    // second delta would be just as blind. Throw the local rows and the cursor
    // away and refetch from scratch. Once per session: if the counts still
    // disagree after a clean refetch the cause is not staleness, and looping
    // would only hammer the server.
    if (counts && !reconciledThisSession && (await hasDriftedFromServer(counts))) {
      if (isStale(epoch)) return;
      reconciledThisSession = true;
      logger.warn('[sync] refetching from scratch to resync with the server');
      await estore.wipeAll();
      clearCursor();
      const again = await pullPages(epoch);
      if (isStale(epoch)) return;
      appliedAny = appliedAny || again.appliedAny;
    }

    if (appliedAny) await rehydrateStoresFromIdb(epoch);
    broadcastCursor();
    pullError = false;
    recomputeError();
  } catch (err) {
    if (isStale(epoch)) return;
    noteSessionRejected(err);
    logger.warn('[sync] pull failed:', err);
    pullError = true;
    recomputeError();
  } finally {
    isPulling = false;
  }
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
async function applyPushResult(result: SyncPushResult, epoch: number): Promise<number> {
  let hint = 0;
  if (isStale(epoch)) return hint;
  if (result.conflicts && result.conflicts.length > 0) {
    const panelable: DeckConflict[] = [];
    const toastable = result.conflicts.filter((c) => c.kind === 'card');
    for (const c of result.conflicts) {
      if (c.kind !== 'deck') continue;
      recordDeckConflict(c.id);
      const local = await estore.getById('deck', c.id);
      if (isDeckShaped(local?.data) && isDeckShaped(c.serverData)) {
        panelable.push({
          id: c.id,
          localDeck: local!.data,
          serverDeck: c.serverData,
          detectedAt: Date.now(),
        });
      } else {
        toastable.push(c);
      }
    }

    if (isStale(epoch)) return hint;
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
      epoch
    );
    if (isStale(epoch)) return hint;

    if (panelable.length > 0) conflictQueue.push(panelable);
    if (toastable.length > 0) toast.show({ message: describeConflicts(toastable), tone: 'info' });
    for (const c of result.conflicts) {
      if (c.serverRev > hint) hint = c.serverRev;
    }
  }

  // Stamp the canonical server revs onto local rows. For upserts, the local row
  // exists in IDB with rev=0 — replace its rev so a subsequent pull doesn't
  // re-deliver it. For deletions / cascades, the local row is already gone (the
  // mutator removed it) so there's nothing to update.
  const byKind: Record<string, estore.StoredRow[]> = {};
  for (const a of result.applied) {
    if (a.deletedAt != null) continue;
    const existing = await estore.getById(a.kind, a.id);
    if (existing) {
      (byKind[a.kind] ??= []).push({ ...existing, rev: a.rev, syncedRev: a.rev });
    }
  }
  for (const [kind, rows] of Object.entries(byKind)) {
    if (isStale(epoch)) return hint;
    await estore.putMany(kind as EntityKind, rows);
  }

  if (result.cursor > hint) hint = result.cursor;
  return hint;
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
async function buildOutbound(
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
  for (const m of muts) {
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
    const liveCards = await estore.getAllLive('card');
    const checks: SyncCardGroupCheck[] = [];
    for (const g of candidateGroups.values()) {
      const key = cardGroupKeyStr(g);
      // Set, not concat: a row restored by an earlier conflict can be live in
      // IDB while its delete is still queued, and a duplicated id would fail
      // the server's exact set comparison for no reason.
      const baseline = [
        ...new Set(
          liveCards
            .filter((row) => {
              const identity = cardGroupIdentity(row.data);
              return baseRevFor(row) > 0 && identity != null && cardGroupKeyStr(identity) === key;
            })
            .map((row) => row.id)
            .concat(deletedConfirmedByGroup.get(key) ?? [])
        ),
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

/**
 * Serialize web write-throughs. Without the native durable queue's single-drain
 * lock, two rapid edits to the same deck would POST concurrently, both reading
 * the same pre-ack `syncedRev` → the second self-conflicts. Chaining them lets
 * each push's ack stamp the new `syncedRev` before the next reads it (see
 * buildOutbound). Errors are swallowed off the chain so one failure doesn't
 * wedge later writes; callers still await their own run for its own result.
 */
let webPushChain: Promise<void> = Promise.resolve();
function webPush(
  muts: queue.Mutation[],
  priors: Map<string, estore.StoredRow | undefined>,
  epoch: number
): Promise<void> {
  const run = webPushChain.then(() => webPushInner(muts, priors, epoch));
  webPushChain = run.catch(() => {});
  return run;
}

/** Settles once the write-throughs already started have finished, ok or not.
 *  Sends nothing and re-sends nothing; a write started later is not awaited. */
export function writeThroughSettled(): Promise<void> {
  return webPushChain;
}

/**
 * Web (online-only) outbound write. In place of the native durable queue +
 * debounced drain, web POSTs the batch straight to the server and reflects the
 * result. On failure (offline / server error) the rows that never reached the
 * server split two ways: upserts STAY on the device as unsynced rows (see
 * `webUnsyncedIds` — the header counts them and they are re-sent on online /
 * focus / Retry / next start), while deletes are reverted to their pre-edit
 * snapshot, because a hard-deleted row has nothing left to re-send from.
 */
// Cap web /api/sync POSTs well under the server's MAX_BATCH_SIZE (5000): an
// un-chunked push of a big import 413'd and the collection never synced on
// mobile web. 2000 keeps a 13k-card import to 7 round trips instead of 26 at
// the native drain's 500, while leaving headroom under the cap.
const WEB_PUSH_CHUNK = 2000;

async function webPushInner(
  muts: queue.Mutation[],
  priors: Map<string, estore.StoredRow | undefined>,
  // Captured when the write was made, not when it reaches the chain: a write
  // queued behind a push that a wipe overtook must not go out at all.
  epoch: number
): Promise<void> {
  // The stored stamp too: a message from another tab can be missed.
  if (isStale(epoch) || !(await estore.confirmDeviceSession())) return;
  // muts the SERVER has committed — advanced right after pushSync resolves, so a
  // throw in the local rev-stamp (applyPushResult) below never reverts a chunk
  // the server already accepted (F19: that showed a visible revert of committed
  // data). A subsequent pull() stamps the canonical rev idempotently.
  let committed = 0;
  const totalSlices = Math.ceil(muts.length / WEB_PUSH_CHUNK);
  const reportProgress = totalSlices > 1;
  webPushActive++;
  if (reportProgress) setPushProgress({ done: 0, total: totalSlices, ops: muts.length });
  try {
    for (let start = 0; start < muts.length; start += WEB_PUSH_CHUNK) {
      const slice = muts.slice(start, start + WEB_PUSH_CHUNK);
      // Everything from `start` on is still outstanding on the server, so that
      // remainder — not the slice — is the printing-group baseline.
      const { upserts, deletions, cardGroupChecks } = await buildOutbound(slice, muts.slice(start));
      if (isStale(epoch)) return;
      const result = await pushSync({ upserts, deletions, cardGroupChecks });
      if (isStale(epoch)) return;
      committed = start + slice.length;
      if (reportProgress) {
        setPushProgress({
          done: Math.ceil(committed / WEB_PUSH_CHUNK),
          total: totalSlices,
          ops: muts.length,
        });
      }
      const hint = await applyPushResult(result, epoch);
      if (isStale(epoch)) return;
      broadcastCursor(hint);
    }
    pushError = false;
    recomputeError();
    markSynced();
  } catch (err) {
    // The device was wiped meanwhile: nothing to keep, revert or report.
    if (isStale(epoch)) return;
    noteSessionRejected(err);
    logger.warn('[sync] web write failed; keeping unsent rows on this device:', err);
    // Committed chunks keep their optimistic value (the server has them;
    // pull() reconciles the rev). Of the rest, upserts are kept locally and
    // marked unsynced; deletes are reverted.
    const restoreByKind = new Map<EntityKind, estore.StoredRow[]>();
    let kept = 0;
    let reverted = 0;
    for (const m of muts.slice(committed)) {
      if (m.op === 'upsert') {
        webUnsyncedIds.add(`${m.kind}:${m.id}`);
        kept++;
        continue;
      }
      const prior = priors.get(`${m.kind}:${m.id}`);
      if (!prior) continue;
      const arr = restoreByKind.get(m.kind) ?? [];
      arr.push(prior);
      restoreByKind.set(m.kind, arr);
      reverted++;
    }
    for (const [kind, rows] of restoreByKind) {
      if (isStale(epoch)) return;
      await estore.putMany(kind, rows);
    }
    if (reverted > 0) await rehydrateStoresFromIdb(epoch);
    // A wipe can land during the restore above: then there is nothing to say.
    if (isStale(epoch)) return;
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;
    // 413 is the account's storage cap: the server's message says what to do,
    // and a Retry would only hit the same wall.
    const overCap = (err as { status?: number })?.status === 413;
    if (kept > 0) {
      const what = kept === 1 ? '1 change' : `${kept.toLocaleString()} changes`;
      toast.show(
        offline
          ? {
              message: `You're offline. ${offlineSavedLine(kept)}`,
              tone: 'info',
            }
          : overCap
            ? { message: `${(err as Error).message} ${what} kept on this device.`, tone: 'error' }
            : {
                message: `Couldn't save ${what}. Kept on this device.`,
                tone: 'error',
                actionLabel: 'Retry',
                onAction: () => void pushUnsyncedRows(),
              }
      );
    } else {
      toast.show({
        message: offline
          ? "You're offline. Changes can't be saved."
          : overCap
            ? (err as Error).message
            : "Couldn't save that change. Try again.",
        tone: 'error',
      });
    }
    pushError = true;
    recomputeError();
  } finally {
    // Whatever the server took is no longer unsynced (a retry push re-sends
    // rows that are in the set; a first push normally finds none there).
    if (!isStale(epoch)) {
      for (const m of muts.slice(0, committed)) webUnsyncedIds.delete(`${m.kind}:${m.id}`);
      void refreshPending();
    }
    webPushActive--;
    if (reportProgress) setPushProgress(null);
  }
}

async function push(): Promise<void> {
  if (isPushing || !currentOwnerId) {
    if (isPushing) pushPending = true;
    return;
  }
  isPushing = true;
  const epoch = currentWipeEpoch();
  // Highest rev the server reports while draining. Used only as a cross-tab
  // broadcast hint — never adopted as our own pull cursor (see below).
  let serverRevHint = cursor;
  // Did this drain actually send anything? A drain that finds an empty queue
  // has proved nothing about connectivity, so it must not clear `pushError` —
  // see the guard below.
  let pushedSomething = false;
  let reportedProgress = false;
  try {
    if (!(await estore.confirmDeviceSession())) return;
    // Every confirmed card delete still queued, read ONCE for this drain rather
    // than per batch (a 13k-card clear would otherwise re-walk the whole queue
    // 26 times). Acked ids are dropped below, so each batch's printing-group
    // baseline names exactly the copies the server still holds.
    let pendingDeletes = await queue.pendingCardDeletes();
    // Same slice progress the web push reports, so a queued bulk import on
    // native shows "Saving 3/7…" in the header instead of a bare spinner.
    // Sized once from the queue depth at drain start; ops enqueued mid-drain
    // just extend the loop, and the count clamps rather than overflows.
    const queued = await queue.size();
    const totalSlices = Math.ceil(queued / NATIVE_DRAIN_BATCH);
    const reportProgress = totalSlices > 1;
    reportedProgress = reportProgress;
    if (reportProgress) setPushProgress({ done: 0, total: totalSlices, ops: queued });
    let drained = 0;
    while (true) {
      const batch = await queue.peekBatch(NATIVE_DRAIN_BATCH);
      if (batch.length === 0) break;

      const { upserts, deletions, cardGroupChecks } = await buildOutbound(
        batch.map((b) => b.m),
        pendingDeletes
      );
      if (isStale(epoch)) return;
      const result = await pushSync({ upserts, deletions, cardGroupChecks });
      if (isStale(epoch)) return;
      const hint = await applyPushResult(result, epoch);
      if (isStale(epoch)) return;
      if (hint > serverRevHint) serverRevHint = hint;

      await queue.ack(batch.map((b) => b.seq));
      pushedSomething = true;
      drained++;
      if (reportProgress) {
        setPushProgress({ done: Math.min(drained, totalSlices), total: totalSlices, ops: queued });
      }
      const sent = new Set(batch.map((b) => b.m.id));
      pendingDeletes = pendingDeletes.filter((m) => !sent.has(m.id));
      void refreshPending();

      // NEVER do `saveCursor(result.cursor)` here. The POST response's cursor is
      // the server's global max rev *after our writes* — adopting it as our pull
      // cursor would skip any lower-rev rows other devices wrote that we haven't
      // pulled yet, silently dropping them from this device (the bug that
      // stranded a deleted collection mid-converge). The cursor may only advance
      // via pull(), which applies every row in rev order. Our own just-pushed
      // rows are stamped into IDB above, so the next pull re-delivering them is a
      // cheap idempotent no-op. (applyPushResult already folded result.cursor
      // into the returned hint, so serverRevHint reflects it without adopting it
      // as our pull cursor.)
      markSynced();
    }
    // Nudge peer tabs to pull (we wrote new revs), but pass the server hint
    // explicitly rather than our own cursor — our cursor intentionally lags.
    broadcastCursor(serverRevHint);
    // Only a drain that actually sent something may clear the error. An empty
    // queue is not evidence the last write succeeded: on web the durable queue
    // is ALWAYS empty (writes go straight through in `webPushInner`), so a
    // debounced no-op drain used to wipe out the error a failed write-through
    // had just raised — the header SyncIndicator and mobile tab-bar dot both
    // read `hasSyncError()`, so the user's "couldn't save" signal disappeared
    // while their change was still unsaved. It also made `sync.test.ts` flake
    // on loaded CI, where the 500ms debounce lands mid-assertion.
    if (pushedSomething) {
      pushError = false;
      recomputeError();
    }
    if (pushPending) {
      pushPending = false;
      schedulePush();
    }
  } catch (err) {
    if (isStale(epoch)) return;
    noteSessionRejected(err);
    logger.warn('[sync] push failed:', err);
    // Leave the queue intact — retry on next mutation, focus, or online.
    pushError = true;
    recomputeError();
  } finally {
    isPushing = false;
    // Only clear what THIS drain reported — on web an empty-queue drain can
    // overlap a chunked write-through that owns the progress signal.
    if (reportedProgress) setPushProgress(null);
  }
}

/**
 * Test-only: suppress the debounced auto-push so a test drains only when it
 * says so (`flushSync` / `refreshNow` / `startSync` still push normally).
 *
 * `sync.test.ts` stages queue state by writing to `mutation-queue` directly and
 * then asserts on it. The 500ms debounce `startSync` legitimately leaves
 * scheduled would fire mid-test on a loaded machine and drain that state out
 * from under the assertion — three different tests failed that way on CI, each
 * looking like an unrelated bug (an empty queue, a missing mock call, a cleared
 * error flag), which is why this file had a reputation for flaking rather than
 * one traceable cause. Same spirit as `_resetDbPromiseForTests` in
 * `entity-store` / `mutation-queue`: a seam so tests control the async, not a
 * behavior change. Never called from app code.
 */
export function _setAutoPushEnabledForTests(enabled: boolean): void {
  autoPushEnabled = enabled;
  if (!enabled && pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}
let autoPushEnabled = true;

function schedulePush(): void {
  if (!autoPushEnabled) return;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void push();
  }, PUSH_DEBOUNCE_MS);
}

// ── Apply server deltas → local IDB + in-memory stores ─────────────────────

async function applyServerRows(
  rows: SyncRow[],
  notifyForeignDeckEdits: boolean,
  epoch: number
): Promise<void> {
  if (isStale(epoch)) return;
  // Batch by kind so we can write all upserts / all deletes in one IDB tx per kind.
  const upsertsByKind = new Map<EntityKind, estore.StoredRow[]>();
  const deletionsByKind = new Map<EntityKind, { id: string; rev: number; deletedAt: number }[]>();
  for (const r of rows) {
    if (r.deletedAt != null) {
      const arr = deletionsByKind.get(r.kind) ?? [];
      arr.push({ id: r.id, rev: r.rev, deletedAt: r.deletedAt });
      deletionsByKind.set(r.kind, arr);
    } else {
      const arr = upsertsByKind.get(r.kind) ?? [];
      arr.push({
        id: r.id,
        data: r.data,
        rev: r.rev,
        syncedRev: r.rev,
        deletedAt: null,
        ...(r.kind === 'card' ? { importId: r.importId ?? '' } : {}),
      });
      upsertsByKind.set(r.kind, arr);
    }
  }
  // Snapshot the deck revs we already had BEFORE the putMany overwrite below,
  // so we can tell a genuine foreign edit from our own just-pushed row coming
  // back on a routine focus/online/visibilitychange pull (our push already
  // stamps the server rev into IDB, so that re-delivery is an idempotent
  // no-op — see applyPushResult).
  const deckUpserts = upsertsByKind.get('deck');
  const priorDeckRevs = new Map<string, number>();
  if (deckUpserts) {
    const localDecks = new Map<string, estore.StoredRow | undefined>();
    for (const u of deckUpserts) {
      const local = await estore.getById('deck', u.id);
      localDecks.set(u.id, local);
      priorDeckRevs.set(u.id, baseRevFor(local));
    }
    // A pull that was already in flight when our own push committed delivers
    // the row at the OLDER rev. Writing it would roll IDB's rev and data back
    // under the stamp the push just wrote, so the next edit goes out with a
    // stale clientRev and the server rejects it as another device's change:
    // the "changed on another device" panel, opened by this device alone.
    // Only a strictly older row is dropped. At the SAME rev the server row is
    // applied when the data differs (an edit made after the push was sent
    // carries the acked rev, and the server copy is what converges), and
    // skipped when it is identical or when the local row is an unpushed edit.
    const keep = deckUpserts.filter((u) => {
      const prior = priorDeckRevs.get(u.id) ?? 0;
      if (u.rev !== prior) return u.rev > prior;
      const local = localDecks.get(u.id);
      if (!local || local.deletedAt != null) return true;
      if (local.rev === 0) return false;
      return JSON.stringify(local.data) !== JSON.stringify(u.data);
    });
    if (keep.length === 0) upsertsByKind.delete('deck');
    else upsertsByKind.set('deck', keep);
  }

  for (const [kind, rows] of upsertsByKind) {
    if (isStale(epoch)) return;
    await estore.putMany(kind, rows);
    for (const r of rows) unhydratedIds.add(`${kind}:${r.id}`);
  }
  // Write a tombstone row (data: null, deletedAt set) rather than hard-removing
  // the key, so a re-delivered tombstone on a lagging cursor stays deleted
  // instead of resurrecting as a live row. getAllLive filters these out.
  // Batched (one tx per kind) — a delta carrying thousands of tombstones must
  // not open thousands of IDB transactions.
  for (const [kind, dels] of deletionsByKind) {
    if (isStale(epoch)) return;
    await estore.putTombstones(kind, dels);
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
  const changedDeckIds = new Set<string>([
    ...(deckUpserts?.filter((r) => r.rev > (priorDeckRevs.get(r.id) ?? 0)).map((r) => r.id) ?? []),
    ...(deletionsByKind.get('deck')?.map((d) => d.id) ?? []),
  ]);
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

  if (hydrationSuspendDepth === 0) {
    await rehydrateStoresFromIdb(epoch);
  }
}

/**
 * Suspend rehydrateStoresFromIdb() while a caller is doing many sync calls in
 * a row (e.g. a batch import that calls persistKind() N times). Without this
 * we'd rehydrate the in-memory stores after every persist; with it we wait
 * for the caller to drop the suspension and rehydrate once.
 *
 * Used by the bootstrap pull (see pull()) and available to any future bulk
 * write path. Re-entrant via the depth counter.
 */
export function withSuspendedHydration<T>(fn: () => Promise<T>): Promise<T> {
  hydrationSuspendDepth++;
  return fn().finally(() => {
    hydrationSuspendDepth--;
  });
}

/**
 * True while the in-memory stores may lag IDB: a pull is in flight, a
 * multi-page pull holds rehydration suspended, pulled rows await a rehydrate,
 * or the session's first pull has not settled (bails on a sync error, like
 * useAwaitingFirstPull). A collection snapshot taken now is not the account —
 * plan nothing against it. Guests (no owner) never wait.
 */
export function isPullApplying(): boolean {
  return (
    isPulling ||
    hydrationSuspendDepth > 0 ||
    unhydratedIds.size > 0 ||
    (currentOwnerId !== null && syncedState === 'syncing' && !syncError)
  );
}

/** Resolves once isPullApplying() is false. */
export async function waitForPullQuiescent(): Promise<void> {
  while (isPullApplying()) await new Promise((r) => setTimeout(r, 100));
}

// ── Cross-tab + lifecycle listeners ────────────────────────────────────────

function attachLifecycleListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  if (typeof window === 'undefined') return;

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('focus', onFocus);
  window.addEventListener('beforeunload', onBeforeUnload);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof BroadcastChannel !== 'undefined') {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    broadcastChannel.addEventListener('message', onBroadcast);
  } else {
    window.addEventListener('storage', onStorageBroadcast);
  }
}

function detachLifecycleListeners(): void {
  if (!listenersAttached) return;
  listenersAttached = false;
  if (typeof window === 'undefined') return;
  window.removeEventListener('online', onOnline);
  window.removeEventListener('offline', onOffline);
  window.removeEventListener('focus', onFocus);
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  if (broadcastChannel) {
    broadcastChannel.removeEventListener('message', onBroadcast);
    broadcastChannel.close();
    broadcastChannel = null;
  } else {
    window.removeEventListener('storage', onStorageBroadcast);
  }
}

function onOnline(): void {
  setOnline(true);
  void push();
  void pushUnsyncedRows();
  void pull();
}
function onOffline(): void {
  setOnline(false);
}
function onFocus(): void {
  const now = Date.now();
  if (now - lastFocusPullAt < FOCUS_PULL_THROTTLE_MS) return;
  lastFocusPullAt = now;
  void pushUnsyncedRows();
  void pull();
}
/**
 * A tab closing mid-push would strand the unsent tail as local-only rows.
 * They are recovered on the next start (scanUnsyncedRows), but only in THIS
 * browser — the user's other devices would not see the import until then, so
 * warn while a push is actually in flight. Silent otherwise.
 */
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (webPushActive === 0 || isForeignSession()) return;
  e.preventDefault();
  // Legacy hook for browsers that still require it to show the prompt.
  e.returnValue = '';
}
function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') onFocus();
}

interface SyncBroadcast {
  type: 'sync-applied';
  userId: string;
  cursor: number;
  sourceId: string;
}

function broadcastCursor(hint: number = cursor): void {
  if (!currentOwnerId) return;
  const msg: SyncBroadcast = {
    type: 'sync-applied',
    userId: currentOwnerId,
    cursor: hint,
    sourceId,
  };
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage(msg);
    } catch {
      /* ignore */
    }
  } else if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(BROADCAST_STORAGE_KEY, `${Date.now()}:${JSON.stringify(msg)}`);
    } catch {
      /* ignore */
    }
  }
}

function onBroadcast(ev: MessageEvent): void {
  const msg = ev.data as SyncBroadcast | undefined;
  if (!msg || msg.type !== 'sync-applied') return;
  if (msg.sourceId === sourceId) return;
  if (msg.userId !== currentOwnerId) return;
  if (msg.cursor <= cursor) return;
  void pull();
}

function onStorageBroadcast(ev: StorageEvent): void {
  if (ev.key !== BROADCAST_STORAGE_KEY || !ev.newValue) return;
  const idx = ev.newValue.indexOf(':');
  if (idx < 0) return;
  try {
    const msg = JSON.parse(ev.newValue.slice(idx + 1)) as SyncBroadcast;
    if (msg.type !== 'sync-applied') return;
    if (msg.sourceId === sourceId) return;
    if (msg.userId !== currentOwnerId) return;
    if (msg.cursor <= cursor) return;
    void pull();
  } catch {
    /* ignore */
  }
}

// ── Store hydration (loads IDB rows into Zustand state) ────────────────────

/** One-time move of pre-sync cubes into IDB (`legacy-cubes.ts`). */
export const migrateLegacyCubes = (): Promise<void> => migrateLegacyCubesWith(recordUpsert);

type AnyRecord = Record<string, unknown>;

/** Extract the non-null data payloads from a set of IDB rows. */
function liveData(rows: estore.StoredRow[]): AnyRecord[] {
  return rows.map((r) => r.data).filter((d): d is AnyRecord => d != null && typeof d === 'object');
}

/**
 * Read every live row from IDB and set it onto the appropriate Zustand store.
 * Late-imports the stores to break a circular dependency (stores import this
 * module for the persist helpers).
 */
/** `epoch`: the caller's captured generation, so a stale caller hydrates nothing. */
async function rehydrateStoresFromIdb(
  epoch = currentWipeEpoch(),
  throughLock = false
): Promise<void> {
  // `throughLock`: startSync's read while an expired session's lock is still on.
  const stale = () => (throughLock ? isWiped(epoch) : isStale(epoch));
  if (stale()) return;
  // One-time: fold any pre-sync localStorage cubes into IDB BEFORE we read it,
  // so they're part of the hydrated set (no flash, and guests — who have no pull
  // to restore them — don't lose them). Idempotent + self-disabling.
  await migrateLegacyCubes();
  // Play history is no longer read here: a finished game's record is the
  // server's `game_results` row (store/play.ts loadHistory), not a per-user
  // synced entity. The 'game' kind stays in the store/schema for old rows.
  const [cards, imports, lists, binders, decks, cubes] = await Promise.all([
    estore.getAllLive('card'),
    estore.getAllLive('import'),
    estore.getAllLive('list'),
    estore.getAllLive('binder'),
    estore.getAllLive('deck'),
    estore.getAllLive('cube'),
  ]);

  // Note the rows still at rev 0 while they are in hand (see
  // hydratedUnsyncedIds) — the same rows a separate scan would have re-read.
  const unsynced = new Set<string>();
  // Typed by SYNCED_KINDS, so a kind added there must be read here too.
  const byKind: Record<estore.SyncedKind, estore.StoredRow[]> = {
    card: cards,
    import: imports,
    list: lists,
    binder: binders,
    deck: decks,
    cube: cubes,
  };
  for (const kind of estore.SYNCED_KINDS) {
    for (const r of byKind[kind]) if (estore.isLocalOnly(r)) unsynced.add(`${kind}:${r.id}`);
  }
  hydratedUnsyncedIds = unsynced;

  // Card rows are stored WITHOUT price (it lives device-local, see card-prices).
  // Merge the live price back on before the cards reach the in-memory store, so
  // every downstream consumer (display, sort, binder routing) sees a price.
  // Image URLs move onto the newest stamp this device knows the same way, so a
  // card stored before Scryfall replaced its preview photo shows the scan (see
  // card-image-versions). In memory only, like the price.
  const cardData = freshenCollectionImages(
    applyPrices(
      liveData(cards) as unknown as Array<{
        scryfallId: string;
        purchasePrice?: number;
        pricedAt?: number;
        imageNormal?: string;
      }>
    )
  );
  const importData = liveData(imports);
  const listData = liveData(lists);
  const binderData = liveData(binders);
  const deckData = freshenDeckImages(
    liveData(decks) as unknown as Deck[]
  ) as unknown as AnyRecord[];
  const cubeData = liveData(cubes);

  const { useCollectionStore } = await import('@/store/collection');
  const { useDecksStore } = await import('@/store/decks');
  const { useCubeStore } = await import('@/store/cube');
  // A wipe ran while the rows were read: they belong to the last account.
  if (stale()) return;

  setApplyingServer(true);
  try {
    // Casts: rows are stored with a typed shape on write (see persistKind),
    // but the read path passes through `unknown` for IDB hygiene. The state
    // setters take a partial of their state shape, so a `Parameters<…>[0]`
    // structural cast lets us hand off the concrete arrays without giving
    // them their original element type back here.
    useCollectionStore.setState({
      cards: cardData,
      importHistory: importData,
      lists: listData,
      binders: binderData,
      hydrating: false,
    } as unknown as Parameters<typeof useCollectionStore.setState>[0]);
    useDecksStore.setState({ decks: deckData, hydrated: true } as unknown as Parameters<
      typeof useDecksStore.setState
    >[0]);
    useCubeStore.setState({ saved: cubeData } as unknown as Parameters<
      typeof useCubeStore.setState
    >[0]);
  } finally {
    setApplyingServer(false);
  }
  // The stores now hold everything IDB holds.
  unhydratedIds.clear();

  // Release allocatedCopyId pointers orphaned by the collection/decks state
  // just applied above (E133) — without this, a stale pointer sits until the
  // next LOCAL collection mutation happens to trigger the same remap via
  // store/collection.ts's remapCollectionDependents. Runs after the
  // applyingServer guard has cleared (not inside the try/finally above) so
  // any release this performs is a genuine local correction that gets pushed
  // like any other decks-store write — same reasoning as the cross-deck
  // double-claim self-heal in store/decks.ts's subscriber. Mirrors
  // remapDeckAllocations's own decks-then-cubes ordering (store/collection.ts)
  // so a cube can't claim a copy a deck just reclaimed.
  if (deckData.length > 0) {
    // Same structural cast as the setState calls above: cardData's static
    // type is narrowed by applyPrices's generic to the price-relevant fields
    // only, but the underlying objects are full EnrichedCard rows.
    const cardsForRemap = cardData as unknown as EnrichedCard[];
    remapAllAllocations(cardsForRemap);
  }
  // Stored image URLs can predate a Scryfall re-scan: ask for current image
  // stamps (self-throttled to daily). Lazy: the module imports the stores.
  if (cardData.length > 0 || deckData.length > 0) {
    void import('@/lib/cards/refresh-image-versions')
      .then((m) => m.refreshImageVersions())
      .catch(() => {});
  }
}
