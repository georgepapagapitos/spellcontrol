/**
 * Reads this device's synced rows while `/api/auth/me` is still out, so a
 * signed-in launch doesn't wait for the server and then for IndexedDB.
 *
 * The rows are only held here. Nothing is shown and no store is touched until
 * `startSync` takes them, which it does only for the account the server
 * confirmed, and `takeBootRead` gives them up only if the device is still
 * exactly as it was: same owner, same device-session stamp, no wipe, no lock,
 * and no row written by any tab. Otherwise they are dropped and the stores
 * read IndexedDB as before.
 */
import * as estore from './entity-store';
import { isForeignSession } from './device-session';
import { isWipePending } from './local-wipe';
import { CURSOR_KEY, loadOwner } from './owner-key';
import { watchRowWrites } from './row-writes';
import { isLockMarked } from './session-lock';
import { currentWipeEpoch, isStale } from './wipe-epoch';

/** The live rows of each synced kind, as IndexedDB returned them. */
export type SyncedRows = Record<estore.SyncedKind, estore.StoredRow[]>;

export async function readSyncedRows(): Promise<SyncedRows> {
  const read = await Promise.all(estore.SYNCED_KINDS.map((kind) => estore.getAllLive(kind)));
  return Object.fromEntries(estore.SYNCED_KINDS.map((k, i) => [k, read[i]])) as SyncedRows;
}

interface BootRead {
  owner: string;
  rows: SyncedRows;
  stillCurrent: () => Promise<boolean>;
}

let held: Promise<BootRead | null> | null = null;

/** The device's rows are `owner`'s, with nothing owed on them. */
function isOwnersDevice(owner: string): boolean {
  return loadOwner() === owner && !isWipePending() && !isLockMarked() && !isForeignSession();
}

const cursorNow = () => {
  try {
    return localStorage.getItem(CURSOR_KEY);
  } catch {
    return null;
  }
};

async function read(owner: string): Promise<BootRead | null> {
  // A frame for the first paint: deserializing a large collection is one long task.
  await afterPaint();
  if (!isOwnersDevice(owner) || !(await estore.confirmDeviceSession())) return null;
  const unwritten = watchRowWrites();
  const epoch = currentWipeEpoch();
  const cursor = cursorNow();
  const stamp = await estore.readDeviceStamp();
  const rows = await readSyncedRows();
  const stillCurrent = async () => {
    const sameStamp = (await estore.readDeviceStamp()) === stamp;
    // Checked after the await, so nothing can change between this and the use.
    return (
      sameStamp && isOwnersDevice(owner) && !isStale(epoch) && unwritten() && cursorNow() === cursor
    );
  };
  return { owner, rows, stillCurrent };
}

function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    // A background tab gets no frames: the timer alone starts the read there.
    const fallback = setTimeout(resolve, 100);
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(fallback);
        resolve();
      }, 0)
    );
  });
}

/**
 * Start reading for the account this device remembers. Does nothing unless the
 * rows are that account's: a guest, a first visit or a locked device reads
 * nothing extra. Returns whether a read started.
 */
export function startBootRead(rememberedUserId: string | undefined): boolean {
  if (!rememberedUserId || !isOwnersDevice(rememberedUserId)) return false;
  held = read(rememberedUserId).catch(() => null);
  return true;
}

/** Let the held rows go: a tab nobody is signed in on keeps none of an
 *  account's rows in memory (as `lockEndedSession` empties the stores). */
export function dropBootRead(): void {
  held = null;
}

/** Test seam: whether rows are still held in memory. */
export function _holdsBootReadForTests(): boolean {
  return held !== null;
}

/**
 * The held rows, once and only for `userId`, or null when there are none or the
 * device changed since they were read.
 */
export async function takeBootRead(userId: string | undefined): Promise<SyncedRows | null> {
  const pending = held;
  held = null;
  const got = await pending;
  if (!got || got.owner !== userId) return null;
  return (await got.stillCurrent().catch(() => false)) ? got.rows : null;
}
