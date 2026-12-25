/**
 * What a settlement has to tell the person. It is written down before the
 * trade is sent, so an answer that never arrives (or a tab closed on it) still
 * gets said by a later pass.
 */
import { toast } from '@/store/toasts';
import { DECK_SLOT_ZONES, zoneSlots } from '@/store/deck-zones';
import type { Deck } from '@/store/decks';
import type { SavedCube } from '@/store/cube';
import type { EnrichedCard } from '@/types/index';
import type { TradeOffer } from './trades-client';
import type { SettlementRelease } from './trade-settlement';

export interface TradeNote {
  /** Who the trade was with. */
  who: string;
  /** "2 cards in, 1 out". */
  summary: string;
  /** Copies the plan takes away and adds, to tell whether it ran. */
  removed: string[];
  added: string[];
  short: string[];
  differs: string[];
  released: SettlementRelease[];
  substituted: string[];
  unresolved: string[];
}

export const TRADE_NOTES_KEY = 'spellcontrol-trade-notes';
// ponytail: newest 20 kept; only trades whose answer was lost linger.
const MAX_NOTES = 20;

/** One side of one offer: the other party on a shared device has another. */
export const tradeKey = (offer: Pick<TradeOffer, 'id' | 'counterpartyId'>): string =>
  `${offer.id}:${offer.counterpartyId}`;

function readAll(): Record<string, TradeNote> {
  try {
    return JSON.parse(localStorage.getItem(TRADE_NOTES_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function writeAll(notes: Record<string, TradeNote>): void {
  try {
    const kept = Object.entries(notes).slice(-MAX_NOTES);
    localStorage.setItem(TRADE_NOTES_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* no storage: a lost answer then goes unsaid, as before */
  }
}

export const readNote = (key: string): TradeNote | undefined => readAll()[key];
export const saveNote = (key: string, note: TradeNote): void =>
  writeAll({ ...readAll(), [key]: note });
export function clearNote(key: string): void {
  const notes = readAll();
  if (!(key in notes)) return;
  delete notes[key];
  writeAll(notes);
}

/**
 * What of a note is still true of the collection, or null when the collection
 * doesn't show its changes (another device settled with other copies). A slot
 * that has a real copy again no longer needs saying.
 */
export function stillApplies(
  note: TradeNote,
  cards: readonly EnrichedCard[],
  decks: readonly Deck[],
  cubes: readonly SavedCube[]
): TradeNote | null {
  const owned = new Set(cards.map((c) => c.copyId));
  const landed =
    note.removed.length > 0
      ? note.removed.every((id) => !owned.has(id))
      : note.added.some((id) => owned.has(id));
  if (!landed) return null;
  const real = new Set(cards.filter((c) => !c.proxy).map((c) => c.copyId));
  const released = note.released.filter((r) => stillShort(r, real, decks, cubes));
  return { ...note, released };
}

/** Whether a deck or cube of that name still has a slot for it with no real copy. */
function stillShort(
  { name, ownerName }: SettlementRelease,
  real: ReadonlySet<string>,
  decks: readonly Deck[],
  cubes: readonly SavedCube[]
): boolean {
  const lacks = (copyId: string | null | undefined) => !copyId || !real.has(copyId);
  return (
    decks
      .filter((d) => d.name === ownerName)
      .some(
        (d) =>
          (d.commander?.name === name && lacks(d.commanderAllocatedCopyId)) ||
          (d.partnerCommander?.name === name && lacks(d.partnerCommanderAllocatedCopyId)) ||
          DECK_SLOT_ZONES.some((zone) =>
            zoneSlots(d, zone).some((s) => s.card.name === name && lacks(s.allocatedCopyId))
          )
      ) ||
    cubes
      .filter((c) => c.name === ownerName)
      .some((c) => (c.picks ?? []).some((p) => p.card.name === name && lacks(p.allocatedCopyId)))
  );
}

export function announceTrade(note: TradeNote): void {
  const warn = (message: string) => toast.show({ message, tone: 'warn' });
  toast.show({
    message: `Trade with ${note.who} settled: ${note.summary}`,
    tone: 'success',
  });
  if (note.short.length > 0) {
    warn(`You no longer had ${note.short.join(', ')}. Removed what was there instead.`);
  }
  if (note.differs.length > 0) warn(`Gave a different copy. ${note.differs.join(' ')}`);
  // The remap has already left each slot as a card still needed (the deck
  // editor's leave-gap outcome) or put a proxy in it; say which happened, and
  // which deck or cube it happened to.
  for (const proxy of [false, true]) {
    const lost = note.released.filter((r) => !!r.proxy === proxy);
    if (lost.length === 0) continue;
    const owners = [...new Set(lost.map((r) => r.ownerName))].join(', ');
    const names = lost.map((r) => r.name).join(', ');
    const then = proxy
      ? lost.length === 1
        ? 'where your proxy holds its place'
        : 'where your proxies hold their places'
      : 'which now needs a copy';
    warn(
      !proxy && lost.length > 1
        ? `${names} left ${owners}. Each needs a copy there now.`
        : `${names} left ${owners}, ${then}.`
    );
  }
  if (note.substituted.length > 0) {
    warn(
      `Added ${note.substituted.join(', ')} as a different printing. The exact one couldn't be looked up.`
    );
  }
  if (note.unresolved.length > 0) {
    warn(
      `Couldn't look up ${note.unresolved.join(', ')}. Add ${
        note.unresolved.length === 1 ? 'it' : 'them'
      } by hand.`
    );
  }
}
