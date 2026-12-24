/**
 * Undo of a cross-deck move (E1159). The Undo used to write both decks' pre-move
 * snapshots back, which under last-write-wins sync wiped any edit made to
 * either deck since, from another tab or device. Instead, record only the
 * slots and seats the move touched, and put those back into the live deck.
 */
import type { Deck, DeckCard } from '@/store/decks';
import type { CubePickSlot, SavedCube } from '@/store/cube';
import { buildAllocationMap } from '@/lib/collection/allocations-core';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { getMaxCopies } from './deck-validation';
import { copiesInDeck } from './suggestion-rules';
import { DECK_SLOT_ZONES, type DeckZone } from '@/store/deck-zones';

type Seat = 'commander' | 'partnerCommander';
const SEATS = [
  { seat: 'commander', copy: 'commanderAllocatedCopyId', released: 'commanderReleased' },
  {
    seat: 'partnerCommander',
    copy: 'partnerCommanderAllocatedCopyId',
    released: 'partnerCommanderReleased',
  },
] as const;

/** One slot as it was before the move and as the move left it; null when absent. */
interface SlotChange {
  zone: DeckZone;
  slotId: string;
  index: number;
  before: DeckCard | null;
  after: DeckCard | null;
  /** For a slot the move removed: the copies of its card the deck held then. */
  had?: number;
}

export interface DeckMoveChange {
  deckId: string;
  slots: SlotChange[];
  seats: { seat: Seat; before: Deck; after: Deck }[];
}

/** What a move changes about a slot: its card and what holds it. */
const binding = (c: DeckCard) =>
  [c.card.id, c.allocatedCopyId ?? '', !!c.proxy, !!c.released].join('|');

function seatBinding(deck: Deck, s: (typeof SEATS)[number]): string {
  return [deck[s.seat]?.id ?? '', deck[s.copy] ?? '', !!deck[s.released]].join('|');
}

/** The slots and seats that differ between `before` and `after`. */
export function recordMove(before: Deck, after: Deck): DeckMoveChange {
  const slots: SlotChange[] = [];
  for (const zone of DECK_SLOT_ZONES) {
    const was = before[zone] ?? [];
    const is = after[zone] ?? [];
    const now = new Map(is.map((c) => [c.slotId, c]));
    was.forEach((c, index) => {
      const next = now.get(c.slotId) ?? null;
      now.delete(c.slotId);
      if (!next || binding(next) !== binding(c))
        slots.push({
          zone,
          slotId: c.slotId,
          index,
          before: c,
          after: next,
          had: next ? undefined : copiesInDeck(c.card.name, before),
        });
    });
    for (const c of now.values())
      slots.push({ zone, slotId: c.slotId, index: is.indexOf(c), before: null, after: c });
  }
  const seats = SEATS.filter((s) => seatBinding(before, s) !== seatBinding(after, s)).map((s) => ({
    seat: s.seat,
    before,
    after,
  }));
  return { deckId: before.id, slots, seats };
}

/**
 * `live` with the move taken back, or null when a slot or seat it touched has
 * changed since (or is gone). Everything else in `live` is kept.
 */
export function revertMove(change: DeckMoveChange, live: Deck): Deck | null {
  const next: Deck = { ...live };
  for (const { zone, slotId, index, before, after } of change.slots) {
    const list = [...(next[zone] ?? [])];
    const at = list.findIndex((c) => c.slotId === slotId);
    const current = at < 0 ? null : list[at];
    // A slot the move removed must still be gone from every zone.
    const back = !after && DECK_SLOT_ZONES.some((z) => next[z]?.some((c) => c.slotId === slotId));
    if (back || (after && (!current || binding(current) !== binding(after)))) return null;
    if (!before) list.splice(at, 1);
    else if (!current) list.splice(Math.min(index, list.length), 0, before);
    // Only the binding goes back: tags and order set since the move stay.
    else
      list[at] = {
        ...current,
        card: before.card,
        allocatedCopyId: before.allocatedCopyId,
        proxy: before.proxy,
        released: before.released,
      };
    next[zone] = list;
  }
  for (const { seat, before, after } of change.seats) {
    const s = SEATS.find((x) => x.seat === seat)!;
    if (seatBinding(live, s) !== seatBinding(after, s)) return null;
    Object.assign(next, {
      [s.seat]: before[s.seat],
      [s.copy]: before[s.copy],
      [s.released]: before[s.released],
    });
  }
  return change.slots.some((c) => overfills(c, next)) ? null : next;
}

/**
 * Whether putting a removed slot back leaves more copies than the format
 * allows: the player added the card again since the move.
 */
function overfills({ before, after, had = 0 }: SlotChange, deck: Deck): boolean {
  if (!before || after) return false;
  const config = DECK_FORMAT_CONFIGS[deck.format];
  const { name } = before.card;
  if (config.hasCommander && [deck.commander, deck.partnerCommander].some((c) => c?.name === name))
    return true;
  const copies = copiesInDeck(name, deck);
  return copies > had && copies > getMaxCopies(before.card, config.isSingleton);
}

/**
 * A pick a physical cube let go of for the move. Named by its card: a cube's
 * `slotId` is the pick's position, renumbered by every remove, swap and ban.
 */
export interface CubeRelease {
  cubeId: string;
  slotId: string;
  oracleId: string;
  name: string;
  copyId: string;
  printingFinishKey: string | null;
}

export function recordCubeReleases(before: SavedCube, after: SavedCube): CubeRelease[] {
  const now = new Map(after.picks.map((p) => [p.slotId, p.allocatedCopyId]));
  return before.picks.flatMap((p) =>
    p.allocatedCopyId && now.get(p.slotId) !== p.allocatedCopyId
      ? [
          {
            cubeId: before.id,
            slotId: p.slotId,
            oracleId: p.card.oracleId,
            name: p.card.name,
            copyId: p.allocatedCopyId,
            printingFinishKey: p.printingFinishKey,
          },
        ]
      : []
  );
}

/** The empty pick of the released card, wherever it sits now. */
export function findReleased(cube: SavedCube, r: CubeRelease): CubePickSlot | undefined {
  const free = cube.picks.filter(
    (p) => !p.allocatedCopyId && p.card.oracleId === r.oracleId && p.card.name === r.name
  );
  return free.find((p) => p.slotId === r.slotId) ?? free[0];
}

export interface UndoMovePlan {
  decks: Deck[];
  /** The releases to claim back, each at its pick's position now. */
  claims: CubeRelease[];
}

/**
 * What to write to take a whole move back, or null when any part of it can no
 * longer go back: a slot, seat or pick changed or left, or a copy that would
 * return is claimed somewhere else now. All or nothing, so an Undo never leaves
 * half a move behind.
 */
export function planUndoMove(
  changes: readonly DeckMoveChange[],
  releases: readonly CubeRelease[],
  decks: readonly Deck[],
  cubes: readonly SavedCube[]
): UndoMovePlan | null {
  const reverted: Deck[] = [];
  for (const change of changes) {
    const live = decks.find((d) => d.id === change.deckId);
    const next = live && revertMove(change, live);
    if (!next) return null;
    reverted.push(next);
  }
  let nextCubes = cubes;
  const claims: CubeRelease[] = [];
  for (const r of releases) {
    const cube = nextCubes.find((c) => c.id === r.cubeId);
    const pick = cube && findReleased(cube, r);
    if (!pick) return null;
    claims.push({ ...r, slotId: pick.slotId });
    nextCubes = nextCubes.map((c) =>
      c === cube
        ? {
            ...c,
            picks: c.picks.map((p) => (p === pick ? { ...p, allocatedCopyId: r.copyId } : p)),
          }
        : c
    );
  }
  const rebound = new Set([...changes.flatMap(reboundCopies), ...releases.map((r) => r.copyId)]);
  let taken = false;
  buildAllocationMap(
    decks.map((d) => reverted.find((r) => r.id === d.id) ?? d),
    nextCubes,
    ({ copyId }) => (taken ||= rebound.has(copyId))
  );
  return taken ? null : { decks: reverted, claims };
}

/** The copies an Undo would bind again. */
function reboundCopies(change: DeckMoveChange): string[] {
  const slots = change.slots.flatMap((c) =>
    c.before?.allocatedCopyId ? [c.before.allocatedCopyId] : []
  );
  const seats = change.seats.flatMap(({ seat, before }) => {
    const s = SEATS.find((x) => x.seat === seat)!;
    return before[s.copy] ?? [];
  });
  return [...slots, ...seats];
}
