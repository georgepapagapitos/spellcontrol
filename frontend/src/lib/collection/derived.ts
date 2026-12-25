/**
 * Lookups derived from the collection and the decks, shared by every screen
 * (E1209). Each hook used to index the collection for itself, and every deck
 * edit scanned it again.
 *
 * Results are memoized on the identity of the inputs, in WeakMaps: one build
 * per collection (or decks + cubes) version, however many callers, and an
 * entry goes when the stores let go of its input, sign-out and account switch
 * included. The stores replace these arrays on change and never edit them in
 * place; callers must not edit a result.
 *
 * Every bucket keeps collection order, which the copy preference breaks ties
 * on, so a lookup through a bucket picks the copy a full scan would.
 */
import { buildAllocationMap, pickCollectionCopy, type AllocationInfo } from './allocations-core';
import type { Deck } from '@/store/decks';
import type { SavedCube } from '@/store/cube';
import type { EnrichedCard, Finish } from '@/types/index';

function weakMemo<K extends object, V>(build: (key: K) => V): (key: K) => V {
  const cache = new WeakMap<K, V>();
  return (key) => {
    let value = cache.get(key);
    if (value === undefined) {
      value = build(key);
      cache.set(key, value);
    }
    return value;
  };
}

export interface CollectionIndex {
  byCopyId: Map<string, EnrichedCard>;
  byName: Map<string, EnrichedCard[]>;
  byLowerName: Map<string, EnrichedCard[]>;
}

function addTo(map: Map<string, EnrichedCard[]>, key: string, card: EnrichedCard): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(card);
  else map.set(key, [card]);
}

/** One pass over the collection, unshared. Prefer {@link collectionIndex}. */
export function indexCollection(collection: readonly EnrichedCard[]): CollectionIndex {
  const byCopyId = new Map<string, EnrichedCard>();
  const byName = new Map<string, EnrichedCard[]>();
  const byLowerName = new Map<string, EnrichedCard[]>();
  for (const c of collection) {
    byCopyId.set(c.copyId, c);
    addTo(byName, c.name, c);
    // A damaged row can carry no name; it must not take the whole index down.
    addTo(byLowerName, (c.name ?? '').toLowerCase(), c);
  }
  return { byCopyId, byName, byLowerName };
}

/** The shared index of one collection version. */
export const collectionIndex = weakMemo(indexCollection);

const NONE: EnrichedCard[] = [];

/** Every copy of exactly this name, in collection order. */
export function copiesNamed(collection: readonly EnrichedCard[], name: string): EnrichedCard[] {
  return collectionIndex(collection).byName.get(name) ?? NONE;
}

const printingIndex = weakMemo((collection: readonly EnrichedCard[]) => {
  const byPrinting = new Map<string, EnrichedCard[]>();
  for (const c of collection) addTo(byPrinting, c.scryfallId, c);
  return byPrinting;
});

const oracleIndex = weakMemo((collection: readonly EnrichedCard[]) => {
  const byOracle = new Map<string, EnrichedCard[]>();
  for (const c of collection) if (c.oracleId) addTo(byOracle, c.oracleId, c);
  return byOracle;
});

/** Every copy of this card (`oracleId`), in collection order. */
export function copiesOfOracle(
  collection: readonly EnrichedCard[],
  oracleId: string
): EnrichedCard[] {
  return oracleIndex(collection).get(oracleId) ?? NONE;
}

/** Every copy of this printing (`scryfallId`), in collection order. */
export function copiesOfPrinting(
  collection: readonly EnrichedCard[],
  scryfallId: string
): EnrichedCard[] {
  return printingIndex(collection).get(scryfallId) ?? NONE;
}

export const ownedNamesOf = weakMemo(
  (collection: readonly EnrichedCard[]): Set<string> =>
    new Set(collectionIndex(collection).byName.keys())
);

export const ownedOracleIdsOf = weakMemo((collection: readonly EnrichedCard[]) => {
  const ids = new Set<string>();
  for (const c of collection) if (c.oracleId) ids.add(c.oracleId);
  return { list: Array.from(ids), set: ids };
});

/** Copies grouped by lowercased name, from a by-copy-id lookup. */
export const lowerNameGroups = weakMemo((byCopyId: ReadonlyMap<string, EnrichedCard>) => {
  const groups = new Map<string, EnrichedCard[]>();
  for (const c of byCopyId.values()) addTo(groups, c.name.toLowerCase(), c);
  return groups;
});

const allocationsByDecks = weakMemo((decks: readonly Deck[]) =>
  weakMemo((cubes: readonly SavedCube[]) => buildAllocationMap(decks, cubes))
);

/**
 * `buildAllocationMap`, built once per (decks, cubes). Shared: a caller that
 * marks further claims as it goes copies it first (`new Map(...)`).
 */
export function allocationMap(
  decks: readonly Deck[],
  cubes: readonly SavedCube[]
): Map<string, AllocationInfo> {
  return allocationsByDecks(decks)(cubes);
}

/**
 * `pickCollectionCopy` over the named copies only, for callers that pick in a
 * loop: the whole collection is indexed once, not scanned once per card.
 */
export function pickOwnedCopy(
  name: string,
  collection: readonly EnrichedCard[],
  allocated: Map<string, AllocationInfo>,
  preferredScryfallId?: string,
  preferredFinish?: Finish
): EnrichedCard | null {
  return pickCollectionCopy(
    name,
    copiesNamed(collection, name),
    allocated,
    preferredScryfallId,
    preferredFinish
  );
}
