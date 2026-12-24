import { useCallback, useMemo } from 'react';
import { useBinderByCopyIdAfterPaint } from '@/lib/binder/use-binder-by-copy';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import type { BinderInfo } from '@/lib/binder/binder-refs';
import { filterCostPlanByOwnership } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import { type ChangeOwnership } from '@/lib/coach/deck-change';
import {
  allocationMap,
  collectionIndex,
  copiesOfPrinting,
  ownedNamesOf,
  ownedOracleIdsOf,
} from '@/lib/collection/derived';
import {
  type AllocationInfo,
  classifyPrintingAvailability,
  bindableFinishesByPrinting,
  useCollectionByCopyId,
} from '@/lib/collection/allocations';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Finish } from '@/types';
import type { EnrichedCard } from '@spellcontrol/binder-routing';
import { committedElsewhere } from '@/lib/deck/held-elsewhere';
import { holdsOf, type Hold } from '@/lib/coach/contention';

/** `compute`, once per key: an answer is worked out only when a screen asks. */
function perKey<T>(compute: (key: string) => T): (key: string) => T {
  const cache = new Map<string, T>();
  return (key) => {
    if (!cache.has(key)) cache.set(key, compute(key));
    return cache.get(key) as T;
  };
}

/** How the copies of one card are spread, seen from the deck `deckId`. */
function tallyCopies(
  copies: readonly EnrichedCard[],
  allocations: ReadonlyMap<string, AllocationInfo>,
  deckId: string | undefined
): { free: number; deck: number; cube: number } {
  const e = { free: 0, deck: 0, cube: 0 };
  for (const copy of copies) {
    const claim = allocations.get(copy.copyId);
    // A copy claimed by THIS deck counts as free (we can keep it); a cube claim
    // (deckId='') never matches a deck id, so cube copies are never "free here".
    if (!claim || claim.deckId === deckId) e.free += 1;
    else if (claim.ownerKind === 'cube') e.cube += 1;
    else e.deck += 1;
  }
  return e;
}

export function useDeckOwnership({
  collectionCards,
  deck,
}: {
  collectionCards: EnrichedCard[];
  deck: Deck;
}) {
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);

  const collectionById = useCollectionByCopyId();

  // Cards-only lookups, shared with every other screen (lib/collection/derived).
  const { list: ownedOracleIds, set: ownedOracleIdSet } = ownedOracleIdsOf(collectionCards);
  // Owned card names — lets the gap-analysis suggestions flag cards the user
  // already has in their collection.
  const ownedNames = ownedNamesOf(collectionCards);
  const printingAllocationMap = allocationMap(decks, savedCubes);

  // Allocation-aware ownership for a card name (mirrors DeckAnalysisPanel) so
  // every Tune surface agrees: 'owned' = a free/unallocated copy (or one already
  // in THIS deck) exists; 'in-other-deck' = every copy is claimed by other decks;
  // else 'unowned'. Re-derived live — never the persisted isOwned snapshot. This
  // matters because pickCollectionCopy only claims FREE copies, so a card whose
  // copies are all elsewhere can't actually be added tonight.
  // Tallied per name as asked: a deck edit must not re-read the collection.
  const tallyFor = useMemo(() => {
    const { byLowerName } = collectionIndex(collectionCards);
    return perKey((key) => {
      const copies = key ? byLowerName.get(key) : undefined;
      return copies ? tallyCopies(copies, printingAllocationMap, deck?.id) : null;
    });
  }, [collectionCards, printingAllocationMap, deck?.id]);

  const ownershipFor = useCallback(
    (name: string): ChangeOwnership => {
      const e = tallyFor(name.toLowerCase());
      if (!e) return 'unowned';
      if (e.free > 0) return 'owned';
      // Prefer the deck label over the cube label when copies are split — a deck
      // is the more familiar, more actionable place to pull from.
      if (e.deck > 0) return 'in-other-deck';
      if (e.cube > 0) return 'in-cube';
      return 'unowned';
    },
    [tallyFor]
  );

  // Ownership-aware trim-cost plan (E23). Suppress cheaper-swap rows for cards the
  // user already owns and can field in this deck — you've already paid, so there's
  // no spend to trim. Only un-owned ('unowned') or all-copies-claimed-elsewhere
  // ('in-other-deck') cards keep a row. Live: re-derives from `ownershipFor` so
  // buying/selling/reallocating a copy updates the list without a re-analysis.
  const rawCostPlan = deck?.costPlan;
  const effectiveCostPlan = useMemo(
    () =>
      rawCostPlan
        ? filterCostPlanByOwnership(rawCostPlan, (name) => ownershipFor(name) === 'owned')
        : null,
    [rawCostPlan, ownershipFor]
  );

  // Free (unallocated) owned copies of a card name — drives the "N free" badge on
  // similar-card suggestions. Mirrors `ownershipFor` over the same live tally.
  const freeCountFor = useCallback(
    (name: string): number => tallyFor(name.toLowerCase())?.free ?? 0,
    [tallyFor]
  );

  // Cards every copy of which sits in another deck, and what taking one costs
  // that deck (E1038 4.2). Cached per name: the role counts behind a hold are a
  // pass over the other deck, and the Cuts lane asks about each candidate.
  const holdsFor = useMemo(() => {
    const { byLowerName } = collectionIndex(collectionCards);
    const holds = perKey((key) => {
      const holders = committedElsewhere(
        byLowerName.get(key) ?? [],
        printingAllocationMap,
        deck?.id ?? ''
      );
      return holdsOf(key, holders.get(key), decks);
    });
    return (name: string): Hold[] => holds(name.toLowerCase());
  }, [collectionCards, printingAllocationMap, decks, deck?.id]);

  // Per-printing availability for the edit-printing picker: does the user own
  // this exact printing, and is a copy free to bind here? Same live sources as
  // ownershipFor, but keyed by scryfallId rather than name.
  const resolveAvailability = useCallback(
    (printing: ScryfallCard): ChangeOwnership =>
      classifyPrintingAvailability(
        printing.id,
        copiesOfPrinting(collectionCards, printing.id),
        printingAllocationMap,
        deck?.id
      ),
    [collectionCards, printingAllocationMap, deck?.id]
  );
  // The finishes you physically have of a printing, so the picker can show
  // them and constrain the finish choice instead of offering every finish
  // Scryfall says exists.
  const resolveOwnedFinishes = useCallback(
    (printing: ScryfallCard): Finish[] =>
      bindableFinishesByPrinting(
        copiesOfPrinting(collectionCards, printing.id),
        printingAllocationMap,
        deck?.id
      ).get(printing.id) ?? [],
    [collectionCards, printingAllocationMap, deck?.id]
  );

  // Which binder each collection copy lives in, laid out from BinderPage's
  // own inputs, so the deck grid's badge names the binder the card is in.
  const binderByCopyId = useBinderByCopyIdAfterPaint();

  // Re-key binderByCopyId by card name — zero extra materializeBinders calls,
  // and reuses the same canonical routing computation the review queue uses,
  // so the add-cards binder chip (E169) can never disagree with where a card
  // actually files. Feeds CardSearchPanel's Collection tab.
  const binderByCardName = useMemo(() => {
    const map = new Map<string, BinderInfo[]>();
    if (binderByCopyId.size === 0) return map;
    for (const c of collectionCards) {
      const binders = binderByCopyId.get(c.copyId);
      if (!binders) continue;
      const arr = map.get(c.name);
      if (arr) {
        for (const b of binders) if (!arr.some((x) => x.id === b.id)) arr.push(b);
      } else {
        map.set(c.name, [...binders]);
      }
    }
    return map;
  }, [binderByCopyId, collectionCards]);

  return {
    collectionById,
    ownedOracleIds,
    ownedOracleIdSet,
    printingAllocationMap,
    ownedNames,
    ownershipFor,
    holdsFor,
    binderByCardName,
    freeCountFor,
    binderByCopyId,
    effectiveCostPlan,
    resolveAvailability,
    resolveOwnedFinishes,
  };
}
