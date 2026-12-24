/**
 * Which server copy a deck edit was made on. The device's row holds an unsent
 * edit and that rev together (`rev: 0`, `syncedRev`), and a save is sent from
 * the row, so the pair can't come apart. These are the only ways a server row
 * may land on it: the base moves up only onto a write of this device's own that
 * the edit was made on (E1240). A `forked` edit, written by a tab that hadn't
 * seen what the device held, was made on none of them.
 */
import { baseRevFor } from './card-rows';
import type { StoredRow } from './entity-store';
import { sameStoredRow, storedKey } from './held-rows';

/**
 * Saves sent with no answer yet: the server may hold any one of them. A
 * fingerprint each, oldest first, in localStorage so that a reload or another
 * tab still knows its own write when it comes back.
 */
const KEY = 'spellcontrol:sync:unanswered-decks';
type Unanswered = Record<string, string[] | undefined>;

function load(): Unanswered {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Unanswered;
  } catch {
    return {};
  }
}
function store(id: string, prints: string[]): void {
  const { [id]: _, ...rest } = load();
  try {
    localStorage.setItem(KEY, JSON.stringify(prints.length ? { ...rest, [id]: prints } : rest));
  } catch {
    /* full storage: at worst the person is asked about their own write */
  }
}
/** FNV-1a over the content, key order aside. */
function print(data: unknown): string {
  const text = data && typeof data === 'object' ? storedKey('deck', data) : String(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}.${(h >>> 0).toString(36)}`;
}

export function noteSent(id: string, data: unknown): void {
  // ponytail: the last four per deck; more lost answers in a row ask the person.
  store(id, [...(load()[id] ?? []).slice(-3), print(data)]);
}
export function clearSent(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
/** `data` was accepted: it and whatever went before it are answered. */
function accepted(id: string, data: unknown): void {
  const prints = load()[id];
  if (prints) store(id, prints.slice(prints.lastIndexOf(print(data)) + 1));
}

const same = (a: unknown, b: unknown): boolean =>
  !!a && !!b && sameStoredRow('deck', a as object, b as object);
const wasSent = (id: string, data: unknown) => !!data && !!load()[id]?.includes(print(data));
/** A live row with an edit the server hasn't confirmed. */
const unsent = (row: StoredRow | undefined): row is StoredRow =>
  !!row && row.deletedAt == null && row.rev <= 0;

/** What a pulled deck leaves on the device, or undefined to leave it alone. */
export function pulledDeck(
  existing: StoredRow | undefined,
  incoming: StoredRow
): StoredRow | undefined {
  const base = baseRevFor(existing);
  if (!unsent(existing)) {
    if (incoming.deletedAt != null) return incoming;
    // A pull already in flight when our push committed brings the older rev.
    if (incoming.rev !== base) return incoming.rev > base ? incoming : undefined;
    if (!existing || existing.deletedAt != null) return incoming;
    return JSON.stringify(existing.data) === JSON.stringify(incoming.data) ? undefined : incoming;
  }
  // The edit stays as it is: its send will be refused, and the person asked.
  if (incoming.rev <= base || incoming.deletedAt != null) return undefined;
  if (same(existing.data, incoming.data)) return incoming;
  if (existing.forked) return undefined;
  if (wasSent(existing.id, incoming.data)) return { ...existing, syncedRev: incoming.rev };
  // A new deck whose first answer was lost, since changed elsewhere: claim a
  // rev the server doesn't have, so that it refuses.
  if (base === 0 && load()[existing.id]) {
    return { ...existing, syncedRev: Math.max(1, incoming.rev - 1) };
  }
  return undefined;
}

/** The server took `sent`, made on `claimed`, at `rev`. */
export function ackedDeck(
  existing: StoredRow | undefined,
  sent: { data: unknown; clientRev?: number } | undefined,
  rev: number
): StoredRow | undefined {
  if (!existing || existing.deletedAt != null || !sent) return undefined;
  accepted(existing.id, sent.data);
  if (same(existing.data, sent.data)) return { ...existing, rev, syncedRev: rev, forked: false };
  // A newer edit, made on what was just accepted: still to be sent.
  return unsent(existing) && !existing.forked && baseRevFor(existing) === (sent.clientRev ?? 0)
    ? { ...existing, syncedRev: rev }
    : undefined;
}

export interface Refusal {
  /** The row to store, if it changes. */
  write?: StoredRow;
  /** This device's edit, for the person to choose. Unset: nothing to ask. */
  mine?: unknown;
  /** The clash was with our own write: send the newer edit again. */
  resend?: boolean;
}

/** The server refused `sent`; `theirs` is the row it holds instead. */
export function refusedDeck(
  existing: StoredRow | undefined,
  sent: { data: unknown } | undefined,
  theirs: StoredRow
): Refusal {
  const base = baseRevFor(existing);
  const pending = unsent(existing);
  const ours = wasSent(theirs.id, theirs.data) || same(sent?.data, theirs.data);
  store(theirs.id, []);
  if (ours && pending && !existing.forked && !same(existing.data, theirs.data)) {
    return { write: { ...existing, syncedRev: theirs.rev }, resend: true };
  }
  // Nothing newer to adopt: an edit made on the server's copy is kept.
  const write = base < theirs.rev || (!pending && base === theirs.rev) ? theirs : undefined;
  // Deleted here meanwhile: the delete goes next, and there is nothing to ask.
  if ((ours && !existing?.forked) || !existing) return { write };
  // The row is the latest edit, unless it is no longer the one behind the clash.
  const mine = pending && base < theirs.rev ? existing.data : sent?.data;
  return same(mine, theirs.data) ? { write } : { write, mine };
}
