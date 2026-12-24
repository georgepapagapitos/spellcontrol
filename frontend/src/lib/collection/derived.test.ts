/**
 * The shared lookups (E1209) must answer exactly as the full scans they
 * replaced, ties included: the order decides which physical copy a deck takes.
 */
import { describe, expect, it } from 'vitest';
import {
  allocationMap,
  collectionIndex,
  copiesNamed,
  copiesOfPrinting,
  ownedNamesOf,
  ownedOracleIdsOf,
  pickOwnedCopy,
} from './derived';
import { buildAllocationMap, pickCollectionCopy, type AllocationInfo } from './allocations-core';
import { randomScenario } from './derived.fixtures';

describe('derived lookups', () => {
  it('pick the same copy as a full scan, claim after claim', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { collection, wants } = randomScenario(seed);
      const scan = new Map<string, AllocationInfo>();
      const indexed = new Map<string, AllocationInfo>();
      for (const want of wants) {
        const old = pickCollectionCopy(want.name, collection, scan, want.id, want.finish);
        const now = pickOwnedCopy(want.name, collection, indexed, want.id, want.finish);
        expect(now, `seed ${seed}`).toBe(old);
        if (old) scan.set(old.copyId, {} as AllocationInfo);
        if (now) indexed.set(now.copyId, {} as AllocationInfo);
      }
    }
  });

  it('group by name and printing in collection order', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { collection, wants } = randomScenario(seed);
      for (const { name, id } of wants) {
        expect(copiesNamed(collection, name)).toEqual(collection.filter((c) => c.name === name));
        expect(copiesOfPrinting(collection, id!)).toEqual(
          collection.filter((c) => c.scryfallId === id)
        );
      }
      expect([...ownedNamesOf(collection)]).toEqual([...new Set(collection.map((c) => c.name))]);
      expect(ownedOracleIdsOf(collection).list).toEqual([
        ...new Set(collection.flatMap((c) => (c.oracleId ? [c.oracleId] : []))),
      ]);
    }
  });

  it('build one allocation map per decks and cubes version', () => {
    const { decks } = randomScenario(7);
    const cubes: never[] = [];
    const first = allocationMap(decks, cubes);
    expect(allocationMap(decks, cubes)).toBe(first);
    expect(first).toEqual(buildAllocationMap(decks, cubes));
    expect(allocationMap([...decks], cubes)).not.toBe(first);
  });

  it('index a collection once per version', () => {
    const { collection } = randomScenario(3);
    expect(collectionIndex(collection)).toBe(collectionIndex(collection));
    expect(collectionIndex([...collection])).not.toBe(collectionIndex(collection));
  });
});
