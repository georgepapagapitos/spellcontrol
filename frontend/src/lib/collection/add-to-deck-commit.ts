import { useDecksStore, withAllocationHealDeferred, type Deck, type DeckCard } from '@/store/decks';
import { DECK_SLOT_ZONES } from '@/store/deck-zones';
import { useCubeStore } from '@/store/cube';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardsByIds, getOwnedPrinting } from '@/deck-builder/services/scryfall/client';
import type { EnrichedCard } from '@/types/index';
import { buildAllocationMap, type StealableCopy } from './allocations';
import { findReleased, recordCubeReleases, type CubeRelease } from '@/lib/deck/revert-move';
import type { AddToDeckZone } from './add-to-deck';

/**
 * Each copy's own printing as a deck card, keyed by scryfallId: the batched
 * lookup first, then one request per printing it missed (which falls back to
 * the name, keeping the copy's id and art). Throws when a printing can't be
 * had at all, so the caller can offer Retry instead of adding a blank card.
 */
export async function resolveCopyPrintings(
  copies: readonly EnrichedCard[]
): Promise<Map<string, ScryfallCard>> {
  const ids = [...new Set(copies.map((c) => c.scryfallId))];
  const found = await getCardsByIds(ids).catch(() => new Map<string, ScryfallCard>());
  for (const copy of copies) {
    if (found.has(copy.scryfallId)) continue;
    found.set(
      copy.scryfallId,
      await getOwnedPrinting(copy.scryfallId, copy.name, copy.imageNormal)
    );
  }
  return found;
}

/** Where a pulled copy sat in a deck, recorded at the move so Undo can put back
 *  just that one binding (never a whole-row snapshot: under last-write-wins sync
 *  a snapshot would wipe any edit made to the donor in the meantime). A cube
 *  donor is recorded as a {@link CubeRelease}. */
type PulledFrom =
  | { kind: 'slot'; deckId: string; slotId: string; copyId: string }
  | { kind: 'commander' | 'partner'; deckId: string; cardName: string; copyId: string };

function recordDonor(donor: StealableCopy): PulledFrom | null {
  switch (donor.donorZone) {
    case 'cube':
      return null;
    case 'commander':
    case 'partner':
      return donor.donorCard
        ? {
            kind: donor.donorZone,
            deckId: donor.donorDeckId,
            cardName: donor.donorCard.name,
            copyId: donor.copyId,
          }
        : null;
    default:
      return donor.donorSlotId
        ? {
            kind: 'slot',
            deckId: donor.donorDeckId,
            slotId: donor.donorSlotId,
            copyId: donor.copyId,
          }
        : null;
  }
}

/** Slot bindings grouped by deck, so each deck takes one write. */
function byDeck<T extends { deckId: string }>(items: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const it of items) out.set(it.deckId, [...(out.get(it.deckId) ?? []), it]);
  return out;
}

/** Leave each donor slot or seat listed without its copy, as the editor's
 *  "leave a gap" does: the deck still wants the card, it just no longer holds
 *  this one. Slots go one write per donor deck. */
function leaveGaps(from: readonly PulledFrom[]): void {
  const decks = useDecksStore.getState();
  const slots = from.filter((f): f is Extract<PulledFrom, { kind: 'slot' }> => f.kind === 'slot');
  for (const [deckId, list] of byDeck(slots)) {
    decks.setCardAllocations(
      deckId,
      list.map((f) => ({ slotId: f.slotId, copyId: null }))
    );
  }
  for (const f of from) {
    if (f.kind !== 'commander' && f.kind !== 'partner') continue;
    const deck = useDecksStore.getState().decks.find((d) => d.id === f.deckId);
    const seat = f.kind === 'commander' ? deck?.commander : deck?.partnerCommander;
    if (!seat) continue;
    if (f.kind === 'commander') decks.setCommander(f.deckId, seat, null);
    else decks.setPartnerCommander(f.deckId, seat, null);
  }
}

/** Put each pulled copy back where it was, one binding at a time. A binding
 *  is skipped when the copy has been claimed since, or its slot, seat or pick
 *  is gone, holds another copy, or now names another card. */
function restoreDonors(from: readonly PulledFrom[], releases: readonly CubeRelease[]): void {
  const live = useDecksStore.getState().decks;
  const claimed = buildAllocationMap(live, useCubeStore.getState().saved);
  const free = from.filter((f) => !claimed.has(f.copyId));

  const slots = free.filter((f): f is Extract<PulledFrom, { kind: 'slot' }> => f.kind === 'slot');
  for (const [deckId, list] of byDeck(slots)) {
    const deck = live.find((d) => d.id === deckId);
    if (!deck) continue;
    const binds = list.filter((f) => {
      const slot = findSlot(deck, f.slotId);
      return !!slot && slot.allocatedCopyId == null && !slot.proxy && !slot.released;
    });
    useDecksStore.getState().setCardAllocations(
      deckId,
      binds.map((f) => ({ slotId: f.slotId, copyId: f.copyId }))
    );
  }
  // A pick is found by its card: every remove, swap and ban renumbers them.
  for (const r of releases) {
    if (claimed.has(r.copyId)) continue;
    const cube = useCubeStore.getState().saved.find((c) => c.id === r.cubeId);
    const pick = cube && findReleased(cube, r);
    if (pick)
      useCubeStore.getState().claimCubePick(r.cubeId, pick.slotId, r.copyId, r.printingFinishKey);
  }
  for (const f of free) {
    if (f.kind !== 'commander' && f.kind !== 'partner') continue;
    const deck = live.find((d) => d.id === f.deckId);
    if (!deck) continue;
    const seat = f.kind === 'commander' ? deck.commander : deck.partnerCommander;
    const held =
      f.kind === 'commander' ? deck.commanderAllocatedCopyId : deck.partnerCommanderAllocatedCopyId;
    if (!seat || seat.name !== f.cardName || held) continue;
    if (f.kind === 'commander') useDecksStore.getState().setCommander(f.deckId, seat, f.copyId);
    else useDecksStore.getState().setPartnerCommander(f.deckId, seat, f.copyId);
  }
}

function findSlot(deck: Deck, slotId: string): DeckCard | undefined {
  for (const zone of DECK_SLOT_ZONES) {
    const hit = (deck[zone] ?? []).find((c) => c.slotId === slotId);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Add the copies to the deck's zone in one write, each slot claiming its own
 * copy, and release every pulled copy from its donor. Returns the Undo, which
 * is targeted: it takes out only the slots this add created and re-binds
 * only the slots, seats and picks it emptied, so an edit made to any of
 * those decks or cubes since (another tab, another device) survives. Both
 * directions run as one unit for the double-claim heal, so the moved copy is
 * never stripped mid-move (see withAllocationHealDeferred).
 */
export function commitAddToDeck({
  deckId,
  zone,
  entries,
  pulls,
}: {
  deckId: string;
  zone: AddToDeckZone;
  entries: Array<{ card: ScryfallCard; copyId: string }>;
  pulls: readonly StealableCopy[];
}): () => void {
  const from = pulls.map(recordDonor).filter((f): f is PulledFrom => !!f);

  const cubesBefore = useCubeStore.getState().saved;
  let releases: CubeRelease[] = [];
  let slotIds: string[] = [];
  withAllocationHealDeferred(() => {
    // A cube and a deck are separate rows with no shared heal, so the cube
    // lets go first: a crash between the writes leaves the copy free, never
    // claimed twice (the same order executeReallocation uses).
    for (const p of pulls) {
      if (p.donorKind === 'cube') useCubeStore.getState().releaseCubePick(p.donorId, p.copyId);
    }
    const cubesNow = useCubeStore.getState().saved;
    releases = cubesBefore.flatMap((before) => {
      const now = cubesNow.find((c) => c.id === before.id);
      return now ? recordCubeReleases(before, now) : [];
    });
    slotIds = useDecksStore.getState().bulkAddCards(
      deckId,
      zone,
      entries.map((e) => ({ card: e.card, allocatedCopyId: e.copyId }))
    );
    leaveGaps(from);
  });

  return () => {
    withAllocationHealDeferred(() => {
      useDecksStore.getState().bulkRemoveCards(deckId, zone, slotIds);
      restoreDonors(from, releases);
    });
  };
}
