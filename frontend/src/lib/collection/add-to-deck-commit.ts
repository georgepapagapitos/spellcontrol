import { useDecksStore, withAllocationHealDeferred, type Deck } from '@/store/decks';
import { useCubeStore, type SavedCube } from '@/store/cube';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardsByIds, getOwnedPrinting } from '@/deck-builder/services/scryfall/client';
import type { EnrichedCard } from '@/types/index';
import type { StealableCopy } from './allocations';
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

/** Leave the donor's slot or seat listed without the copy, as the editor's
 *  "leave a gap" does: the deck still wants the card, it just no longer holds
 *  this one. A cube pick is released by copy. */
function leaveGap(donor: StealableCopy): void {
  const decks = useDecksStore.getState();
  switch (donor.donorZone) {
    case 'cube':
      useCubeStore.getState().releaseCubePick(donor.donorId, donor.copyId);
      return;
    case 'commander':
      if (donor.donorCard) decks.setCommander(donor.donorDeckId, donor.donorCard, null);
      return;
    case 'partner':
      if (donor.donorCard) decks.setPartnerCommander(donor.donorDeckId, donor.donorCard, null);
      return;
    default:
      if (donor.donorSlotId) decks.setCardAllocation(donor.donorDeckId, donor.donorSlotId, null);
  }
}

/**
 * Add the copies to the deck's zone in one write, each slot claiming its own
 * copy, and release every pulled copy from its donor. Returns the Undo:
 * it takes the new slots back out and restores each donor deck and cube as
 * it was. Both directions run as one unit for the double-claim heal, so the
 * moved copy is never stripped mid-move (see withAllocationHealDeferred).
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
  const decksNow = useDecksStore.getState().decks;
  const donorDecks = [
    ...new Set(pulls.filter((p) => p.donorKind === 'deck').map((p) => p.donorDeckId)),
  ]
    .map((id) => decksNow.find((d) => d.id === id))
    .filter((d): d is Deck => !!d);
  const cubesNow = useCubeStore.getState().saved;
  const donorCubes = [...new Set(pulls.filter((p) => p.donorKind === 'cube').map((p) => p.donorId))]
    .map((id) => cubesNow.find((c) => c.id === id))
    .filter((c): c is SavedCube => !!c);

  let slotIds: string[] = [];
  withAllocationHealDeferred(() => {
    // A cube and a deck are separate rows with no shared heal, so the cube
    // lets go first: a crash between the writes leaves the copy free, never
    // claimed twice (the same order executeReallocation uses).
    for (const p of pulls) if (p.donorKind === 'cube') leaveGap(p);
    slotIds = useDecksStore.getState().bulkAddCards(
      deckId,
      zone,
      entries.map((e) => ({ card: e.card, allocatedCopyId: e.copyId }))
    );
    for (const p of pulls) if (p.donorKind === 'deck') leaveGap(p);
  });

  return () => {
    const store = useDecksStore.getState();
    withAllocationHealDeferred(() => {
      store.bulkRemoveCards(deckId, zone, slotIds);
      for (const d of donorDecks) store.replaceDeck(d.id, d);
    });
    for (const c of donorCubes) useCubeStore.getState().updateSaved(c.id, { picks: c.picks });
  };
}
