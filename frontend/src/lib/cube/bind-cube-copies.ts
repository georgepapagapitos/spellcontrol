import type { EnrichedCard } from '@/types/index';
import type { Deck } from '@/store/decks';
import type { SavedCube, CubePickSlot } from '@/store/cube';
import type { Pick } from './generate';
// Import from allocations-core, not ./allocations — the latter's `useAllocations`
// hook imports `useCubeStore` at value scope, which would cycle back through
// store/cube.ts now that it imports this module. allocations-core is the
// pure, store-free leaf (types only) this module's own contract requires.
import {
  buildAllocationMap,
  makeDeckAllocationInfo,
  type AllocationInfo,
} from '@/lib/collection/allocations-core';
import { printingFinishKey } from '@/lib/collection/collection-mutations';
import { copiesNamed, pickOwnedCopy } from '@/lib/collection/derived';

/**
 * Bind each pick of a (physical) cube to a free collection copy, mirroring
 * {@link saveGeneratedDeck}'s allocation pass. Pure — it reads no stores; the
 * caller passes the live collection / decks / other physical cubes so this
 * stays unit-testable and the cube store stays a dumb setter (no cross-store
 * imports / cycles).
 *
 * `otherPhysicalCubes` must already EXCLUDE the cube being bound (a cube can't
 * contend with itself). Decks + those cubes pre-seed the claimed set so a copy
 * already committed elsewhere is never double-claimed. Each returned slot keeps
 * a durable `printingFinishKey` shadow so the binding survives a collection
 * reimport (copyIds are regenerated on import) via {@link remapCubeAllocations}.
 *
 * CubeCard has no scryfallId (only oracleId), so there's no printing preference
 * to honor — the allocator picks the best free copy by finish/price.
 */
export function bindCubeCopies(
  picks: Pick[],
  collection: EnrichedCard[],
  decks: Deck[],
  otherPhysicalCubes: SavedCube[]
): CubePickSlot[] {
  const claimed = new Map<string, AllocationInfo>(buildAllocationMap(decks, otherPhysicalCubes));
  return picks.map((pick, i) => {
    const copy = pickOwnedCopy(pick.card.name, collection, claimed);
    if (!copy) {
      return { slotId: `${i}`, card: pick.card, allocatedCopyId: null, printingFinishKey: null };
    }
    // Mark claimed so a duplicate name later in the same cube can't grab it too.
    claimed.set(copy.copyId, makeDeckAllocationInfo('__cube_pending__', '', '', pick.card.name));
    return {
      slotId: `${i}`,
      card: pick.card,
      allocatedCopyId: copy.copyId,
      printingFinishKey: printingFinishKey(copy),
    };
  });
}

/**
 * Rebind a cube's picks after an edit (swap / add / remove / "Rebuild the
 * rest"), preserving the binding for any pick whose card is unchanged — only
 * a genuinely new card searches for a free copy, and a card that dropped out
 * simply has no slot left to claim it (released by omission). Same live-state
 * contract as {@link bindCubeCopies}: caller supplies the collection/decks/
 * other-physical-cubes state read at action time.
 *
 * `otherPhysicalCubes` must already EXCLUDE the cube being rebound.
 */
export function rebindCubePicks(
  newPicks: Pick[],
  oldSlots: CubePickSlot[],
  collection: EnrichedCard[],
  decks: Deck[],
  otherPhysicalCubes: SavedCube[]
): CubePickSlot[] {
  const oldByOracle = new Map(oldSlots.map((s) => [s.card.oracleId, s]));
  const liveCopyIds = new Set(collection.map((c) => c.copyId));
  const claimed = new Map<string, AllocationInfo>(buildAllocationMap(decks, otherPhysicalCubes));

  // Decide, per new pick, whether it preserves an old binding — consumed from
  // oldByOracle (by array order) so two picks that coincidentally share an
  // oracleId can't both claim the same old slot. Reserve every preserved
  // binding BEFORE any fresh search runs, so a fresh pick can't steal a copy
  // a later-in-array preserved pick still needs.
  const preserved = new Map<number, CubePickSlot>();
  newPicks.forEach((pick, i) => {
    const old = oldByOracle.get(pick.card.oracleId);
    if (old?.allocatedCopyId && liveCopyIds.has(old.allocatedCopyId)) {
      preserved.set(i, old);
      oldByOracle.delete(pick.card.oracleId);
    }
  });
  for (const old of preserved.values()) {
    claimed.set(
      old.allocatedCopyId!,
      makeDeckAllocationInfo('__cube_pending__', '', '', old.card.name)
    );
  }

  return newPicks.map((pick, i) => {
    const old = preserved.get(i);
    if (old) {
      return {
        slotId: `${i}`,
        card: pick.card,
        allocatedCopyId: old.allocatedCopyId,
        printingFinishKey: old.printingFinishKey,
      };
    }
    const copy = pickOwnedCopy(pick.card.name, collection, claimed);
    if (!copy) {
      return { slotId: `${i}`, card: pick.card, allocatedCopyId: null, printingFinishKey: null };
    }
    claimed.set(copy.copyId, makeDeckAllocationInfo('__cube_pending__', '', '', pick.card.name));
    return {
      slotId: `${i}`,
      card: pick.card,
      allocatedCopyId: copy.copyId,
      printingFinishKey: printingFinishKey(copy),
    };
  });
}

/** `slots` minus any binding whose copy has left the collection or has since
 *  been claimed by a deck or another physical cube (an Undo must not take it
 *  back). `otherPhysicalCubes` excludes the cube the slots belong to. */
export function releaseClaimed(
  slots: CubePickSlot[],
  collection: EnrichedCard[],
  decks: Deck[],
  otherPhysicalCubes: SavedCube[]
): CubePickSlot[] {
  const live = new Set(collection.map((c) => c.copyId));
  const claimed = buildAllocationMap(decks, otherPhysicalCubes);
  return slots.map((s) =>
    s.allocatedCopyId && (!live.has(s.allocatedCopyId) || claimed.has(s.allocatedCopyId))
      ? { ...s, allocatedCopyId: null, printingFinishKey: null }
      : s
  );
}

/**
 * The bindings a deleted cube comes back with. A later claim wins: a pick whose
 * copy a deck or another cube has taken since (or that left the collection)
 * gets another free copy of the card, or none. A pick that had no copy stays
 * that way. `lost` counts the picks that had one and now don't.
 */
export function reclaimSlots(
  slots: CubePickSlot[],
  collection: EnrichedCard[],
  decks: Deck[],
  otherPhysicalCubes: SavedCube[]
): { picks: CubePickSlot[]; lost: number } {
  const kept = releaseClaimed(slots, collection, decks, otherPhysicalCubes);
  const claimed = new Map<string, AllocationInfo>(buildAllocationMap(decks, otherPhysicalCubes));
  const take = (copyId: string, name: string) =>
    claimed.set(copyId, makeDeckAllocationInfo('__cube_pending__', '', '', name));
  for (const s of kept) if (s.allocatedCopyId) take(s.allocatedCopyId, s.card.name);

  let lost = 0;
  const picks = kept.map((slot, i) => {
    if (slot.allocatedCopyId || !slots[i].allocatedCopyId) return slot;
    const copy =
      copiesNamed(collection, slot.card.name).find(
        (c) => !claimed.has(c.copyId) && printingFinishKey(c) === slots[i].printingFinishKey
      ) ?? pickOwnedCopy(slot.card.name, collection, claimed);
    if (!copy) {
      lost++;
      return slot;
    }
    take(copy.copyId, copy.name);
    return { ...slot, allocatedCopyId: copy.copyId, printingFinishKey: printingFinishKey(copy) };
  });
  return { picks, lost };
}
