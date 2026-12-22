/**
 * What this device's other tabs are told, over a BroadcastChannel (or the
 * `storage` event where there is none). A leaf module: the sync driver decides
 * what to do with what arrives.
 */

const CHANNEL_NAME = 'spellcontrol-sync-v2';
const STORAGE_KEY = 'spellcontrol-sync-v2-broadcast';

export type TabMessage = { sourceId: string } & (
  | /** The server has something newer than `cursor` may cover. */
    { type: 'sync-applied'; userId: string; cursor: number }
    /** Rows changed in IndexedDB that no pull will deliver: signed out, or unsent. */
  | { type: 'rows-saved'; userId: string | null }
);

const sourceId =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;

let channel: BroadcastChannel | null = null;
let receive: ((msg: TabMessage) => void) | null = null;

function deliver(msg: TabMessage | undefined): void {
  if (msg && msg.sourceId !== sourceId) receive?.(msg);
}
const onMessage = (ev: MessageEvent) => deliver(ev.data as TabMessage | undefined);
function onStorage(ev: StorageEvent): void {
  if (ev.key !== STORAGE_KEY || !ev.newValue) return;
  const idx = ev.newValue.indexOf(':');
  if (idx < 0) return;
  try {
    deliver(JSON.parse(ev.newValue.slice(idx + 1)) as TabMessage);
  } catch {
    /* ignore */
  }
}

/** Idempotent. */
export function listenToTabs(handler: (msg: TabMessage) => void): void {
  if (receive || typeof window === 'undefined') return;
  receive = handler;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', onMessage);
  } else {
    window.addEventListener('storage', onStorage);
  }
}

export function stopListeningToTabs(): void {
  if (!receive) return;
  receive = null;
  if (channel) {
    channel.removeEventListener('message', onMessage);
    channel.close();
    channel = null;
  } else {
    window.removeEventListener('storage', onStorage);
  }
}

type Unsent<T> = T extends unknown ? Omit<T, 'sourceId'> : never;

export function tellTabs(msg: Unsent<TabMessage>): void {
  const out = { ...msg, sourceId };
  try {
    if (channel) channel.postMessage(out);
    else localStorage.setItem(STORAGE_KEY, `${Date.now()}:${JSON.stringify(out)}`);
  } catch {
    /* ignore */
  }
}
