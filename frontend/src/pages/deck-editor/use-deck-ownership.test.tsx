// @vitest-environment happy-dom
/**
 * A deck edit must not re-read the collection (E1209), and the lazy, per-name
 * answers must match the whole-collection tallies they replaced.
 */
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDeckOwnership } from './use-deck-ownership';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCollectionStore } from '@/store/collection';
import {
  bindableFinishesByPrinting,
  buildAllocationMap,
  classifyPrintingAvailability,
} from '@/lib/collection/allocations';
import { committedElsewhere } from '@/lib/deck/held-elsewhere';
import { holdsOf } from '@/lib/coach/contention';
import { randomScenario } from '@/lib/collection/derived.fixtures';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types';

vi.mock('@/lib/binder/use-binder-by-copy', () => {
  const none = new Map();
  return { useBinderByCopyIdAfterPaint: () => none };
});

function mount(collection: EnrichedCard[], decks: Deck[]) {
  useCollectionStore.setState({ cards: collection, hydrating: false });
  useDecksStore.setState({ decks });
  return renderHook(() => {
    const live = useDecksStore((s) => s.decks);
    return useDeckOwnership({ collectionCards: collection, deck: live[0] });
  });
}

/** The same decks with one card added to the first: a new array, one new deck. */
function edited(decks: Deck[]): Deck[] {
  const [first, ...rest] = decks;
  const slot = { slotId: 'new', card: { id: 'x', name: 'Sol Ring' }, allocatedCopyId: null };
  return [{ ...first, cards: [...first.cards, slot as Deck['cards'][number]] }, ...rest];
}

describe('useDeckOwnership', () => {
  it('reads no card of the collection again for a deck edit', () => {
    const { collection, decks } = randomScenario(11);
    let passes = 0;
    const counted = new Proxy(collection, {
      get(target, key, receiver) {
        if (key === '0') passes++;
        return Reflect.get(target, key, receiver);
      },
    });
    const view = mount(counted, decks);
    // Build the lazy indexes before counting.
    view.result.current.ownershipFor('Sol Ring');
    view.result.current.resolveAvailability({ id: 'Island-1' } as ScryfallCard);
    passes = 0;
    act(() => {
      useDecksStore.setState({ decks: edited(decks) });
    });
    const o = view.result.current;
    o.ownershipFor('Sol Ring');
    o.freeCountFor('Island');
    o.holdsFor('Counterspell');
    o.resolveAvailability({ id: 'Island-1' } as ScryfallCard);
    o.resolveOwnedFinishes({ id: 'Island-1' } as ScryfallCard);
    expect(passes).toBe(0);
  });

  it('answers as the whole-collection scans did', () => {
    for (let seed = 1; seed <= 80; seed++) {
      const { collection, decks, wants } = randomScenario(seed);
      const view = mount(collection, decks);
      const o = view.result.current;
      // The store releases double claims on write: compare against its decks.
      const { decks: stored } = useDecksStore.getState();
      const deckId = decks[0].id;
      const allocations = buildAllocationMap(stored, []);
      const finishes = bindableFinishesByPrinting(collection, allocations, deckId);
      const holders = committedElsewhere(collection, allocations, deckId);
      for (const { name, id } of wants) {
        const copies = collection.filter((c) => c.name.toLowerCase() === name.toLowerCase());
        const claims = copies.map((c) => allocations.get(c.copyId));
        const free = claims.filter((a) => !a || a.deckId === deckId).length;
        const expected = !copies.length
          ? 'unowned'
          : free
            ? 'owned'
            : claims.some((a) => a?.ownerKind !== 'cube')
              ? 'in-other-deck'
              : 'in-cube';
        expect(o.ownershipFor(name), `seed ${seed}`).toBe(expected);
        expect(o.freeCountFor(name)).toBe(free);
        expect(o.holdsFor(name)).toEqual(holdsOf(name, holders.get(name.toLowerCase()), stored));
        const printing = { id: id! } as ScryfallCard;
        expect(o.resolveAvailability(printing)).toBe(
          classifyPrintingAvailability(id!, collection, allocations, deckId)
        );
        expect(o.resolveOwnedFinishes(printing)).toEqual(finishes.get(id!) ?? []);
      }
      view.unmount();
    }
  });
});
