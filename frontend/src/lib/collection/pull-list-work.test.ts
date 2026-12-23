/**
 * The Decks page derives a pull list per deck. Each used to scan the whole
 * collection for every unbound slot and copy the whole allocation map, so the
 * page froze as decks and cards grew (E1209). The work guards count reads; the
 * equivalence test holds the indexed lookups to a plain full-scan resolver.
 */
import { describe, expect, it, vi } from 'vitest';
import { buildPullList, indexCollection } from './pull-list';
import { computeDeckPullCounts } from './use-deck-pull-counts';
import { pickCollectionCopy, type AllocationInfo } from './allocations';
import type { Deck } from '@/store/decks';
import type { ScryfallCard } from '@/deck-builder/types';
import type { BinderDef, EnrichedCard } from '@/types/index';

const binder: BinderDef = {
  id: 'b1',
  name: 'Everything',
  position: 0,
  filterGroups: [{ filter: {} }],
  sorts: [{ field: 'name', dir: 'asc' }],
  pocketSize: null,
  doubleSided: false,
  fixedCapacity: null,
  color: '#fff',
  createdAt: 0,
  updatedAt: 0,
};

/** Names with a duplicate in another case, a DFC, and a very long one. */
const NAMES = [
  'Sol Ring',
  'sol ring',
  'Delver of Secrets // Insectile Aberration',
  'Island',
  'Arcane Signet',
  'Asmoranomardicadaistinaculdacar',
  'Counterspell',
];

/** Small seeded generator, so a failure replays. */
function rng(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}

function scenario(seed: number) {
  const r = rng(seed);
  const size = seed === 1 ? 0 : 5 + r(40);
  const collection = Array.from({ length: size }, (_, i) => {
    const name = NAMES[r(NAMES.length)];
    const finish = (['nonfoil', 'foil', 'etched'] as const)[r(3)];
    return {
      // Some copies carry no id at all.
      copyId: r(12) === 0 ? (undefined as unknown as string) : `c${i}`,
      name,
      scryfallId: `${name}-${r(3)}`,
      setCode: 'TST',
      setName: 'Test',
      collectorNumber: String(r(3)),
      rarity: 'common',
      finish,
      foil: finish !== 'nonfoil',
      proxy: r(8) === 0,
      purchasePrice: r(4),
      sourceCategory: '',
      sourceFormat: 'plain',
    } as EnrichedCard;
  });
  const allocations = new Map<string, AllocationInfo>();
  for (const c of collection) {
    if (c.copyId && r(4) === 0) {
      const ownerId = r(3) === 0 ? 'deck-1' : `other-${r(3)}`;
      allocations.set(c.copyId, { ownerId, ownerName: ownerId } as AllocationInfo);
    }
  }
  // Several slots per name, so quantities above 1 are common.
  const slots = Array.from({ length: 1 + r(20) }, (_, i) => {
    const name = NAMES[r(NAMES.length)];
    const bound = r(3) === 0 ? (collection[r(size || 1)]?.copyId ?? 'gone') : null;
    return {
      slotId: `s${i}`,
      card: { id: `${name}-${r(3)}`, name } as ScryfallCard,
      allocatedCopyId: bound,
    };
  });
  const deck = {
    id: 'deck-1',
    name: 'Deck',
    commander: null,
    partnerCommander: null,
    cards: slots,
    sideboard: [],
  } as unknown as Deck;
  return { collection, allocations, deck };
}

/** Slot resolution the long way: every lookup scans the whole collection. */
function resolveByScan(
  deck: Deck,
  collection: EnrichedCard[],
  allocations: Map<string, AllocationInfo>
) {
  const taken = new Map(allocations);
  const pulled: EnrichedCard[] = [];
  const unbound: ScryfallCard[] = [];
  for (const s of deck.cards) {
    const copy = s.allocatedCopyId
      ? [...collection].reverse().find((c) => c.copyId === s.allocatedCopyId)
      : undefined;
    if (copy) pulled.push(copy);
    else unbound.push(s.card);
  }
  for (const c of pulled) if (!taken.has(c.copyId)) taken.set(c.copyId, {} as AllocationInfo);
  const shortfall = new Map<string, number>();
  for (const card of unbound) {
    const free = pickCollectionCopy(card.name, collection, taken, card.id);
    if (free) {
      pulled.push(free);
      taken.set(free.copyId, {} as AllocationInfo);
    } else {
      const k = card.name.toLowerCase();
      shortfall.set(k, (shortfall.get(k) ?? 0) + 1);
    }
  }
  const short = [...shortfall].map(([k, qty]) => {
    const owners = new Set<string>();
    for (const c of collection) {
      const holder = allocations.get(c.copyId);
      if (c.name.toLowerCase() === k && holder && holder.ownerId !== deck.id) {
        owners.add(holder.ownerName);
      }
    }
    return { k, qty, owners: [...owners] };
  });
  return {
    pulled: pulled.map((c) => String(c.copyId)).sort(),
    short: short.sort((a, b) => a.k.localeCompare(b.k)),
  };
}

describe('indexed pull list matches a full scan', () => {
  it('picks the same copies, shortfall and holders across mixed data', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { collection, allocations, deck } = scenario(seed);
      const before = [...allocations];
      const groups = buildPullList(deck, collection, [binder], allocations);
      const rows = groups.flatMap((g) => g.rows);
      const actual = {
        pulled: rows.flatMap((r) => r.copyIds.map(String)).sort(),
        short: rows
          .filter((r) => r.copyIds.length === 0)
          .map((r) => ({ k: r.key, qty: r.qty, owners: r.owners ?? [] }))
          .sort((a, b) => a.k.localeCompare(b.k)),
      };
      expect(actual, `seed ${seed}`).toEqual(resolveByScan(deck, collection, allocations));
      // A shared index changes nothing, and resolving never writes allocations.
      const shared = buildPullList(
        deck,
        collection,
        [binder],
        allocations,
        undefined,
        undefined,
        indexCollection(collection)
      );
      expect(shared, `seed ${seed}`).toEqual(groups);
      expect([...allocations]).toEqual(before);
    }
  });
});

describe('computeDeckPullCounts work', () => {
  /** Counts every read of a copy's name or id. */
  function counted(n: number) {
    let reads = 0;
    const collection = Array.from({ length: n }, (_, i) => {
      const card = { scryfallId: 'x', finish: 'nonfoil', foil: false, setCode: 'TST' };
      Object.defineProperty(card, 'name', { get: () => (reads++, `Card ${i}`) });
      Object.defineProperty(card, 'copyId', { get: () => (reads++, `c${i}`) });
      return card as unknown as EnrichedCard;
    });
    return { collection, reads: () => reads };
  }
  const decks = (n: number) =>
    Array.from({ length: n }, (_, d) => ({
      id: `d${d}`,
      name: 'D',
      commander: null,
      partnerCommander: null,
      sideboard: [],
      cards: Array.from({ length: 10 }, (_, i) => ({
        slotId: `${d}-${i}`,
        card: { id: 'x', name: i % 2 ? `Card ${i}` : `Missing ${i}` },
        allocatedCopyId: null,
      })),
    })) as unknown as Deck[];

  it('reads the collection once for the page, not once per slot of every deck', () => {
    const size = 2000;
    const readsFor = (deckCount: number) => {
      const c = counted(size);
      computeDeckPullCounts(decks(deckCount), c.collection, [binder], new Map(), undefined);
      return c.reads();
    };
    // Twenty more decks must cost less than one pass over the collection.
    expect(readsFor(21) - readsFor(1)).toBeLessThan(size);
  });

  it('does not copy the allocation map for each deck', () => {
    const allocations = new Map<string, AllocationInfo>();
    const iterate = vi.fn(() => Map.prototype.entries.call(allocations));
    allocations[Symbol.iterator] = iterate;
    computeDeckPullCounts(decks(5), counted(20).collection, [binder], allocations, undefined);
    expect(iterate).not.toHaveBeenCalled();
  });
});
