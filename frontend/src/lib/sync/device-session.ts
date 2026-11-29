/**
 * Device session (E1125): which account era this tab's view of the device
 * belongs to, shared by every tab of the browser.
 *
 * The device's rows change hands at a sign-out (any wipe) and at a sign-in
 * that adopts them for a new owner. Each hand-over writes a fresh random
 * token, the stamp, into IndexedDB (`entity-store`, in the same transaction
 * as the wipe) and announces it to the other tabs. A tab holds every token it
 * booted with or created itself. A stamp it never held means another tab
 * handed the device over: this tab's in-memory account is no longer the
 * device's, so it writes nothing more (`wipe-epoch`'s `isStale` reads
 * `isForeignSession`) and reloads, which boots it as whoever is signed in now.
 *
 * Three ways a tab finds out, so correctness never rests on one message:
 *  - the announcement (BroadcastChannel, and a localStorage key whose storage
 *    event also reaches tabs without BroadcastChannel);
 *  - a check of the stored stamp when the tab becomes visible, and before
 *    every push (`entity-store`'s `confirmDeviceSession`);
 *  - every IndexedDB row write, which reads the stamp inside its own
 *    transaction and writes nothing when it is foreign. A write that lands
 *    after the wipe is refused even if no message has arrived yet.
 *
 * Only a hand-over announces, and a tab that hears one only reloads, so tabs
 * can't set each other off: a reload boots by adopting the stored stamp and
 * creates no token of its own unless the device changes hands again.
 *
 * Zero imports, like `applying-server.ts`, so `wipe-epoch` and `entity-store`
 * can read it without a cycle.
 */

const CHANNEL_NAME = 'spellcontrol-device-session';
/** Written on every announcement; its storage event is the fallback signal. */
const ANNOUNCE_KEY = 'spellcontrol-device-session';

/** Every token this tab has held. Old ones stay valid while a hand-over lands. */
const held = new Set<string>();
let adopted = false;
let foreign = false;
let listening = false;
let channel: BroadcastChannel | null = null;
let check: (() => void) | null = null;
let reload: () => void = () => location.reload();

function newToken(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `s-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

/** True once another tab has handed the device over. Never resets. */
export function isForeignSession(): boolean {
  return foreign;
}

/** Stop writing and reload. Idempotent. */
export function markForeignSession(): void {
  if (foreign) return;
  foreign = true;
  try {
    reload();
  } catch {
    /* no location (tests): the fence above still holds */
  }
}

/**
 * Compare the stamp copies a transaction found with what this tab holds.
 * Every store keeps its own copy (`entity-store`), and a copy can be missing:
 * a fresh device, or a tab on a build from before stamps cleared a store. A
 * missing copy says nothing, so only the copies that are there are passed.
 * The first copies a tab sees are adopted. After that, a present copy this tab
 * never held is the one sign that another tab handed the device over: it
 * returns false and marks the tab foreign.
 */
export function acceptStamps(present: readonly string[]): boolean {
  if (foreign) return false;
  if (!adopted) {
    adopted = true;
    for (const stamp of present) held.add(stamp);
    listen();
    return true;
  }
  if (present.every((stamp) => held.has(stamp))) return true;
  markForeignSession();
  return false;
}

/** Whether this tab has adopted the device's stamps yet (it does at boot). */
export function hasAdoptedStamps(): boolean {
  return adopted;
}

/**
 * A new token for a hand-over this tab is making. Held from now on. It
 * doesn't count as adopting: a tab that hands over before it ever read the
 * stored stamp (it boots by reading it, so only in tests) adopts that stamp
 * at its next write, as it would have at boot.
 */
export function rotateDeviceSession(): string {
  const token = newToken();
  held.add(token);
  listen();
  return token;
}

/**
 * Tell the other tabs. Call once the stamp is stored, or failed to store. A
 * tab that turned out to be foreign meanwhile made no hand-over (its write
 * was refused), so it stays quiet rather than reload the tab that did.
 */
export function announceDeviceSession(token: string): void {
  if (foreign) return;
  try {
    channel?.postMessage(token);
  } catch {
    /* closed channel: the storage event below still goes out */
  }
  try {
    localStorage.setItem(ANNOUNCE_KEY, token);
  } catch {
    /* no localStorage: the channel and the stored stamp still go out */
  }
}

/** The stored-stamp check to run when the tab becomes visible again. */
export function setDeviceSessionCheck(fn: () => void): void {
  check = fn;
}

function heard(token: unknown): void {
  if (typeof token !== 'string' || !adopted || held.has(token)) return;
  markForeignSession();
}

function onStorage(ev: StorageEvent): void {
  if (ev.key === ANNOUNCE_KEY && ev.newValue) heard(ev.newValue);
}

function onMessage(ev: MessageEvent): void {
  heard(ev.data);
}

function onVisible(): void {
  if (document.visibilityState === 'visible') check?.();
}

/** Installed once, for the tab's whole life, signed in or not. */
function listen(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('storage', onStorage);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', onMessage);
  }
}

/** Test-only: forget everything, and replace the reload. */
export function _resetDeviceSessionForTests(onReload: () => void = () => {}): void {
  held.clear();
  adopted = false;
  foreign = false;
  reload = onReload;
  if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  channel?.close();
  channel = null;
  listening = false;
}
