import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  useDecksStore,
  newDeckCard,
  selectDeck,
  effectiveBracket,
  commanderShortName,
  UNTITLED_DECK_NAME,
  type DeckCard,
} from './decks';
import { BRACKET_SCHEME } from '@spellcontrol/deck-metrics';
import { useDeckHistoryStore } from './deck-history';
import { useToastsStore } from './toasts';
import { setSettledOwner } from '@/lib/sync/settled-owner';
import type { ScryfallCard } from '@/deck-builder/types';

// Every deck mutation fires a fire-and-forget `import('@/lib/sync')` persist.
// This file runs in the node environment (no IndexedDB), so the real persist
// rejected after the test had ended and its logger.warn landed on a closing
// worker (EnvironmentTeardownError, E425). Persistence is covered by sync's own
// suite; here it is a resolved no-op so nothing logs late.
vi.mock('@/lib/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync')>()),
  persistDecksState: vi.fn().mockResolvedValue(undefined),
}));

function sfCard(name: string, id = 'sf-1'): ScryfallCard {
  return { name, id } as ScryfallCard;
}

function deckCard(name: string, id = 'sf-1'): DeckCard {
  return newDeckCard(sfCard(name, id));
}

const store = () => useDecksStore.getState();

beforeEach(() => {
  useDecksStore.setState({ decks: [] });
  useToastsStore.getState().clear();
});

const undoToast = () => useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');

describe('effectiveBracket', () => {
  it('prefers the manual override over the auto estimate', () => {
    expect(
      effectiveBracket({
        bracketOverride: 5,
        bracketEstimation: { bracket: 3 } as never,
      })
    ).toBe(5);
  });

  it('falls back to the auto estimate when no override is set', () => {
    expect(
      effectiveBracket({ bracketOverride: null, bracketEstimation: { bracket: 2 } as never })
    ).toBe(2);
    // E1153: a stamped estimate reads as itself; an unstamped old 4 reads as 5.
    expect(
      effectiveBracket({ bracketEstimation: { bracket: 4, scheme: '2026-12' } as never })
    ).toBe(4);
    expect(effectiveBracket({ bracketEstimation: { bracket: 4 } as never })).toBe(5);
  });

  it('is undefined when neither override nor estimate exists', () => {
    expect(effectiveBracket({})).toBeUndefined();
    expect(effectiveBracket({ bracketOverride: null })).toBeUndefined();
  });

  it('createDeck defaults bracketOverride to null', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    expect(selectDeck(id)(useDecksStore.getState())?.bracketOverride).toBeNull();
  });

  it('createDeck stamps the bracket scheme the deck was made under (E1153)', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    expect(selectDeck(id)(useDecksStore.getState())?.bracketScheme).toBe(BRACKET_SCHEME);
  });

  it('createDeck keeps the scheme a copied bracket was stated under (E1153)', () => {
    const id = store().createDeck({
      source: 'manual',
      commander: null,
      bracketOverride: 4,
      bracketScheme: '2026-12',
    });
    expect(selectDeck(id)(useDecksStore.getState())?.bracketScheme).toBe('2026-12');
  });
});

describe('useDecksStore — createDeck', () => {
  it('creates a manual deck with defaults and prepends it', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    const decks = store().decks;
    expect(decks).toHaveLength(1);
    expect(decks[0].id).toBe(id);
    expect(decks[0].name).toBe('Untitled deck');
    expect(decks[0].format).toBe('commander');
    expect(decks[0].cards).toEqual([]);
    expect(decks[0].color).toMatch(/^#/);
  });

  it('derives the deck name from the commander before the first comma', () => {
    store().createDeck({
      source: 'manual',
      commander: sfCard('Korvold, Fae-Cursed King'),
    });
    expect(store().decks[0].name).toBe('Korvold');
  });

  it('keeps an explicit name, format, and generation context', () => {
    store().createDeck({
      name: 'My Deck',
      format: 'standard',
      source: 'generated',
      commander: null,
      generationContext: {
        selectedThemes: [],
        targetBracket: 'all',
        landCount: 37,
        collectionMode: false,
      },
    });
    const d = store().decks[0];
    expect(d.name).toBe('My Deck');
    expect(d.format).toBe('standard');
    expect(d.source).toBe('generated');
    expect(d.generationContext?.landCount).toBe(37);
  });

  // `hiddenGems` was declared on the input and never assigned — a silent drop
  // waiting for the first caller to pass it.
  it('carries every analysis field it accepts, including hiddenGems', () => {
    store().createDeck({
      source: 'generated',
      commander: null,
      gapAnalysis: [],
      hiddenGems: [{ name: 'Sylvan Safekeeper' } as never],
      cardInclusionMap: { 'Sol Ring': 90 },
    });
    const d = store().decks[0];
    expect(d.hiddenGems).toEqual([{ name: 'Sylvan Safekeeper' }]);
    expect(d.cardInclusionMap).toEqual({ 'Sol Ring': 90 });
  });

  it('prepends newer decks ahead of older ones', () => {
    const first = store().createDeck({ name: 'First', source: 'manual', commander: null });
    const second = store().createDeck({ name: 'Second', source: 'manual', commander: null });
    expect(store().decks.map((d) => d.id)).toEqual([second, first]);
  });
});

describe('useDecksStore — update / rename / delete', () => {
  it('updateDeck merges updates and bumps updatedAt', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    const before = store().decks[0].updatedAt;
    store().updateDeck(id, { name: 'Renamed', color: '#abcdef' });
    const d = store().decks[0];
    expect(d.name).toBe('Renamed');
    expect(d.color).toBe('#abcdef');
    expect(d.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it('updateDeck with silent=true does not bump updatedAt (background analysis writes)', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    const before = store().decks[0].updatedAt;
    store().updateDeck(id, { deckGrade: { letter: 'A' } as never }, true);
    const d = store().decks[0];
    expect(d.deckGrade).toEqual({ letter: 'A' });
    expect(d.updatedAt).toBe(before);
  });

  it('markArrivalsReviewed stamps lastArrivalReviewAt without bumping updatedAt', () => {
    const id = store().createDeck({ source: 'manual', commander: null });
    store().createDeck({ name: 'Other', source: 'manual', commander: null });
    const before = store().decks.find((d) => d.id === id)!.updatedAt;
    store().markArrivalsReviewed(id);
    const d = store().decks.find((x) => x.id === id)!;
    expect(d.lastArrivalReviewAt).toBeGreaterThan(0);
    expect(d.updatedAt).toBe(before);
    expect(store().decks.find((x) => x.id !== id)?.lastArrivalReviewAt).toBeUndefined();
  });

  it('updateDeck leaves other decks untouched', () => {
    const a = store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().createDeck({ name: 'B', source: 'manual', commander: null });
    store().updateDeck(a, { name: 'A2' });
    expect(store().decks.find((d) => d.id === a)?.name).toBe('A2');
    expect(store().decks.find((d) => d.name === 'B')).toBeDefined();
  });

  it('renameDeck changes only the name', () => {
    const id = store().createDeck({ name: 'Old', source: 'manual', commander: null });
    store().renameDeck(id, 'New');
    expect(store().decks[0].name).toBe('New');
  });

  it('deleteDeck removes the matching deck', () => {
    const a = store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().createDeck({ name: 'B', source: 'manual', commander: null });
    store().deleteDeck(a);
    expect(store().decks.map((d) => d.name)).toEqual(['B']);
  });

  it('deleteDeck offers an Undo toast that restores the deck', () => {
    const a = store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().deleteDeck(a);
    const t = undoToast();
    expect(t?.message).toBe('Deleted A');
    t!.onAction!();
    expect(store().decks.find((d) => d.id === a)?.name).toBe('A');
  });

  it('deleteDeck is a no-op (no toast) for an unknown id', () => {
    store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().deleteDeck('nope');
    expect(store().decks).toHaveLength(1);
    expect(undoToast()).toBeUndefined();
  });

  it('deleteAllDecks empties the list', () => {
    store().createDeck({ source: 'manual', commander: null });
    store().createDeck({ source: 'manual', commander: null });
    store().deleteAllDecks();
    expect(store().decks).toEqual([]);
  });

  it('deleteAllDecks offers an Undo toast that restores every deck', () => {
    store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().createDeck({ name: 'B', source: 'manual', commander: null });
    store().deleteAllDecks();
    const t = undoToast();
    expect(t?.message).toBe('Deleted 2 decks');
    t!.onAction!();
    expect(
      store()
        .decks.map((d) => d.name)
        .sort()
    ).toEqual(['A', 'B']);
  });

  it('deleteAllDecks on an empty list does nothing and shows no toast', () => {
    store().deleteAllDecks();
    expect(undoToast()).toBeUndefined();
  });
});

describe('undoing the delete of a deck created public (E1251)', () => {
  const make = (name: string) =>
    store().createDeck({ name, source: 'manual', commander: null, initialVisibility: 'public' });
  const undo = () => {
    undoToast()!.onAction!();
    return store().decks.map((d) => d.initialVisibility);
  };
  const said = () => useToastsStore.getState().toasts.map((t) => t.message);
  beforeEach(() => setSettledOwner('u1'));
  afterEach(() => setSettledOwner(null));

  it.each([
    ['deleteDeck', () => store().deleteDeck(store().decks[0].id)],
    ['deleteDecks', () => store().deleteDecks(store().decks.map((d) => d.id))],
    ['deleteAllDecks', () => store().deleteAllDecks()],
  ] as const)('%s: comes back private, and says so', (_name, remove) => {
    make('A');
    remove();
    expect(undo()).toEqual(['private']);
    expect(said()).toContain('Restored as private.');
  });

  it('counts several', () => {
    make('A');
    make('B');
    store().deleteAllDecks();
    expect(undo()).toEqual(['private', 'private']);
    expect(said()).toContain('Restored 2 decks as private.');
  });

  it('says nothing of a deck that was never public', () => {
    store().createDeck({ name: 'A', source: 'manual', commander: null });
    store().deleteAllDecks();
    expect(undo()).toEqual([undefined]);
    expect(said().some((m) => /private/.test(m))).toBe(false);
  });
});

describe('useDecksStore — duplicateDeck', () => {
  it('returns null for an unknown deck id', () => {
    expect(store().duplicateDeck('nope')).toBeNull();
  });

  it('deep-clones a deck, resets allocations, and renames it', () => {
    const id = store().createDeck({
      name: 'Original',
      source: 'manual',
      commander: sfCard('Atraxa'),
      commanderAllocatedCopyId: 'copy-x',
      cards: [{ ...deckCard('Sol Ring'), allocatedCopyId: 'copy-y' }],
      sideboard: [deckCard('Swamp')],
    });
    const copyId = store().duplicateDeck(id);
    expect(copyId).not.toBeNull();
    const copy = store().decks.find((d) => d.id === copyId)!;
    expect(copy.name).toBe('Original (copy)');
    expect(copy.commanderAllocatedCopyId).toBeNull();
    expect(copy.cards[0].allocatedCopyId).toBeNull();
    expect(copy.cards[0].slotId).not.toBe(store().decks.find((d) => d.id === id)!.cards[0].slotId);
    expect(copy.sideboard).toHaveLength(1);
  });

  it('preserves tags and addedAt across all three zones while still resetting allocations and slotIds', () => {
    const taggedCard = (name: string, allocatedCopyId: string | null): DeckCard => ({
      ...deckCard(name),
      allocatedCopyId,
      addedAt: 12345,
      tags: ['Ramp'],
    });
    const id = store().createDeck({
      name: 'Original',
      source: 'manual',
      commander: sfCard('Atraxa'),
      cards: [taggedCard('Sol Ring', 'copy-a')],
      sideboard: [taggedCard('Swamp', 'copy-b')],
      considering: [taggedCard('Rampant Growth', 'copy-c')],
    });
    const copyId = store().duplicateDeck(id);
    const original = store().decks.find((d) => d.id === id)!;
    const copy = store().decks.find((d) => d.id === copyId)!;

    for (const zone of ['cards', 'sideboard', 'considering'] as const) {
      const originalSlot = original[zone][0];
      const copySlot = copy[zone][0];
      expect(copySlot.tags).toEqual(['Ramp']);
      expect(copySlot.addedAt).toBe(12345);
      expect(copySlot.allocatedCopyId).toBeNull();
      expect(copySlot.slotId).not.toBe(originalSlot.slotId);
    }
  });
});

describe('useDecksStore — card mutations', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('addCard appends a slot and returns its id', () => {
    const slotId = store().addCard(id, sfCard('Sol Ring'));
    const d = store().decks[0];
    expect(d.cards).toHaveLength(1);
    expect(d.cards[0].slotId).toBe(slotId);
    expect(d.cards[0].allocatedCopyId).toBeNull();
    expect(d.cards[0].addedAt).toBeGreaterThan(0);
  });

  it('addCard carries an allocated copy id when given', () => {
    store().addCard(id, sfCard('Sol Ring'), 'copy-1');
    expect(store().decks[0].cards[0].allocatedCopyId).toBe('copy-1');
  });

  it('removeCard drops the matching slot', () => {
    const slotId = store().addCard(id, sfCard('Sol Ring'));
    store().addCard(id, sfCard('Swamp'));
    store().removeCard(id, slotId);
    expect(store().decks[0].cards.map((c) => c.card.name)).toEqual(['Swamp']);
  });

  it('setCardAllocation updates the slot binding', () => {
    const slotId = store().addCard(id, sfCard('Sol Ring'));
    store().setCardAllocation(id, slotId, 'copy-9');
    expect(store().decks[0].cards[0].allocatedCopyId).toBe('copy-9');
    store().setCardAllocation(id, slotId, null);
    expect(store().decks[0].cards[0].allocatedCopyId).toBeNull();
  });

  it('updateCardPrinting swaps the card and clears the allocation', () => {
    const slotId = store().addCard(id, sfCard('Sol Ring', 'sf-1'), 'copy-1');
    store().updateCardPrinting(id, slotId, sfCard('Sol Ring', 'sf-2'));
    const slot = store().decks[0].cards[0];
    expect(slot.card.id).toBe('sf-2');
    expect(slot.allocatedCopyId).toBeNull();
  });

  it('updateCardPrinting binds the given copy when one is passed', () => {
    const slotId = store().addCard(id, sfCard('Sol Ring', 'sf-1'), 'copy-1');
    store().updateCardPrinting(id, slotId, sfCard('Sol Ring', 'sf-2'), 'copy-2');
    const slot = store().decks[0].cards[0];
    expect(slot.card.id).toBe('sf-2');
    expect(slot.allocatedCopyId).toBe('copy-2');
  });

  it('replaceCards swaps the whole main list', () => {
    store().addCard(id, sfCard('Sol Ring'));
    store().replaceCards(id, [deckCard('Plains'), deckCard('Island')]);
    expect(store().decks[0].cards.map((c) => c.card.name)).toEqual(['Plains', 'Island']);
  });
});

describe('useDecksStore — swapCard (atomic)', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('removes the out-slot and adds the in-card in one update, returning the new id', () => {
    const outSlot = store().addCard(id, sfCard('Lightning Bolt'), 'copy-old');
    store().addCard(id, sfCard('Mountain'));
    const newSlot = store().swapCard(id, outSlot, sfCard('Young Pyromancer'), 'copy-new');
    const names = store().decks[0].cards.map((c) => c.card.name);
    expect(names).toContain('Young Pyromancer');
    expect(names).not.toContain('Lightning Bolt');
    expect(names).toContain('Mountain'); // untouched
    const added = store().decks[0].cards.find((c) => c.slotId === newSlot)!;
    expect(added.card.name).toBe('Young Pyromancer');
    expect(added.allocatedCopyId).toBe('copy-new');
    expect(added.addedAt).toBeGreaterThan(0);
  });

  it('keeps the deck card-count stable across the swap (no transient state)', () => {
    const outSlot = store().addCard(id, sfCard('A'));
    store().addCard(id, sfCard('B'));
    expect(store().decks[0].cards).toHaveLength(2);
    store().swapCard(id, outSlot, sfCard('C'));
    expect(store().decks[0].cards).toHaveLength(2);
  });

  it('is a no-op (returns empty id) when the out-slot is missing', () => {
    store().addCard(id, sfCard('A'));
    const result = store().swapCard(id, 'missing-slot', sfCard('C'));
    expect(result).toBe('');
    expect(store().decks[0].cards.map((c) => c.card.name)).toEqual(['A']);
  });

  it('is a no-op for an unknown deck', () => {
    const result = store().swapCard('nope', 'slot', sfCard('C'));
    expect(result).toBe('');
  });
});

describe('useDecksStore — replaceDeck (undo/redo restore)', () => {
  it('restores a prior snapshot wholesale while preserving the live id', () => {
    const id = store().createDeck({ name: 'Original', source: 'manual', commander: null });
    store().addCard(id, sfCard('Sol Ring'));
    const before = structuredClone(store().decks[0]);

    // Mutate away from the snapshot.
    store().addCard(id, sfCard('Mana Crypt'));
    store().renameDeck(id, 'Changed');
    expect(store().decks[0].cards).toHaveLength(2);

    // Restore the snapshot.
    store().replaceDeck(id, before);
    const d = store().decks[0];
    expect(d.id).toBe(id);
    expect(d.name).toBe('Original');
    expect(d.cards.map((c) => c.card.name)).toEqual(['Sol Ring']);
  });

  it('is a no-op for an unknown deck id', () => {
    store().createDeck({ name: 'Keep', source: 'manual', commander: null });
    const ghost = structuredClone(store().decks[0]);
    store().replaceDeck('not-here', { ...ghost, id: 'not-here', name: 'Ghost' });
    expect(store().decks.map((d) => d.name)).toEqual(['Keep']);
  });
});

describe('useDecksStore — sideboard and zones', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('addSideboardCard / removeSideboardCard manage the sideboard', () => {
    const slotId = store().addSideboardCard(id, sfCard('Negate'), 'copy-2');
    expect(store().decks[0].sideboard[0].allocatedCopyId).toBe('copy-2');
    store().removeSideboardCard(id, slotId);
    expect(store().decks[0].sideboard).toEqual([]);
  });

  // Zone moves go through bulkMoveZone (E180) — the old single-slot
  // moveBetweenZones primitive was retired once every caller batched.
  it('bulkMoveZone moves a card from cards to sideboard', () => {
    const slotId = store().addCard(id, sfCard('Counterspell'));
    store().bulkMoveZone(id, [slotId], 'cards', 'sideboard');
    expect(store().decks[0].cards).toHaveLength(0);
    expect(store().decks[0].sideboard.map((c) => c.card.name)).toEqual(['Counterspell']);
  });

  it('bulkMoveZone moves a card from sideboard to cards', () => {
    const slotId = store().addSideboardCard(id, sfCard('Duress'));
    store().bulkMoveZone(id, [slotId], 'sideboard', 'cards');
    expect(store().decks[0].sideboard).toHaveLength(0);
    expect(store().decks[0].cards.map((c) => c.card.name)).toEqual(['Duress']);
  });

  it('bulkMoveZone is a no-op for an unknown slot', () => {
    store().addCard(id, sfCard('Counterspell'));
    store().bulkMoveZone(id, ['missing-slot'], 'cards', 'sideboard');
    expect(store().decks[0].cards).toHaveLength(1);
    expect(store().decks[0].sideboard).toHaveLength(0);
  });
});

describe('useDecksStore — considering (E122)', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('addConsideringCard / removeConsideringCard manage the considering pile', () => {
    const slotId = store().addConsideringCard(id, sfCard('Rhystic Study'), 'copy-3');
    expect(store().decks[0].considering[0].allocatedCopyId).toBe('copy-3');
    store().removeConsideringCard(id, slotId);
    expect(store().decks[0].considering).toEqual([]);
  });

  // Zone moves go through bulkMoveZone (E180) — the old single-slot
  // moveToConsidering/moveFromConsidering primitives were retired once every
  // caller batched.
  it('bulkMoveZone moves a card from cards to considering', () => {
    const slotId = store().addCard(id, sfCard('Counterspell'));
    store().bulkMoveZone(id, [slotId], 'cards', 'considering');
    expect(store().decks[0].cards).toHaveLength(0);
    expect(store().decks[0].considering.map((c) => c.card.name)).toEqual(['Counterspell']);
  });

  it('bulkMoveZone moves a card from considering back to cards', () => {
    const slotId = store().addConsideringCard(id, sfCard('Duress'));
    store().bulkMoveZone(id, [slotId], 'considering', 'cards');
    expect(store().decks[0].considering).toHaveLength(0);
    expect(store().decks[0].cards.map((c) => c.card.name)).toEqual(['Duress']);
  });

  it('bulkMoveZone is a no-op for an unknown slot, both directions', () => {
    store().addCard(id, sfCard('Counterspell'));
    store().bulkMoveZone(id, ['missing-slot'], 'cards', 'considering');
    store().bulkMoveZone(id, ['missing-slot'], 'considering', 'cards');
    expect(store().decks[0].cards).toHaveLength(1);
    expect(store().decks[0].considering).toHaveLength(0);
  });

  it('considering is a distinct array — never leaks into cards or sideboard', () => {
    store().addConsideringCard(id, sfCard('Rhystic Study'));
    expect(store().decks[0].cards).toEqual([]);
    expect(store().decks[0].sideboard).toEqual([]);
  });
});

describe('useDecksStore — In the box (extras)', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('a new deck has no In the box until a card goes there', () => {
    expect(store().decks[0].extras).toBeUndefined();
    store().addExtraCard(id, sfCard('Zada, Hedron Grinder'), 'copy-etched');
    expect(store().decks[0].extras).toEqual([
      expect.objectContaining({ allocatedCopyId: 'copy-etched' }),
    ]);
    expect(store().decks[0].cards).toEqual([]);
  });

  it('createDeck keeps the extras it is given', () => {
    const withBox = store().createDeck({
      source: 'manual',
      commander: null,
      extras: [deckCard('Zada, Hedron Grinder')],
    });
    expect(store().decks.find((d) => d.id === withBox)?.extras).toHaveLength(1);
  });

  it('a duplicate copies the box without its copy claims', () => {
    store().addExtraCard(id, sfCard('Zada, Hedron Grinder'), 'copy-etched');
    const copyId = store().duplicateDeck(id)!;
    const original = store().decks.find((d) => d.id === id)!;
    const copy = store().decks.find((d) => d.id === copyId)!;
    expect(copy.extras).toHaveLength(1);
    expect(copy.extras![0].allocatedCopyId).toBeNull();
    expect(copy.extras![0].slotId).not.toBe(original.extras![0].slotId);
    expect(original.extras![0].allocatedCopyId).toBe('copy-etched');
  });

  it('bulk remove takes a card out of the box', () => {
    const slotId = store().addExtraCard(id, sfCard('Zada, Hedron Grinder'));
    store().bulkRemoveCards(id, 'extras', [slotId]);
    expect(store().decks[0].extras).toEqual([]);
  });
});

describe('useDecksStore — commander setters', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('setCommander assigns the commander and its allocation', () => {
    store().setCommander(id, sfCard('Atraxa'), 'copy-c');
    const d = store().decks[0];
    expect(d.commander?.name).toBe('Atraxa');
    expect(d.commanderAllocatedCopyId).toBe('copy-c');
  });

  it('setCommander can clear the commander', () => {
    store().setCommander(id, sfCard('Atraxa'), 'copy-c');
    store().setCommander(id, null);
    const d = store().decks[0];
    expect(d.commander).toBeNull();
    expect(d.commanderAllocatedCopyId).toBeNull();
  });

  it('setPartnerCommander assigns the partner slot', () => {
    store().setPartnerCommander(id, sfCard('Tymna'), 'copy-p');
    const d = store().decks[0];
    expect(d.partnerCommander?.name).toBe('Tymna');
    expect(d.partnerCommanderAllocatedCopyId).toBe('copy-p');
  });
});

// E465: a deck can start with no commander and get one later. It should then
// read the same as a deck created with that commander, which createDeck names
// after the commander's short name.
describe('useDecksStore — a commander chosen later names an untitled deck (E465)', () => {
  let id: string;
  beforeEach(() => {
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('renames "Untitled deck" to the commander short name, the same rule createDeck uses', () => {
    expect(store().decks[0].name).toBe(UNTITLED_DECK_NAME);
    store().setCommander(id, sfCard('Krenko, Tin Street Kingpin'), null);
    expect(store().decks[0].name).toBe('Krenko');
  });

  it('never touches a name the user typed', () => {
    store().renameDeck(id, 'Goblin pile');
    store().setCommander(id, sfCard('Krenko, Tin Street Kingpin'), null);
    expect(store().decks[0].name).toBe('Goblin pile');
  });

  it('only renames on a change of commander, not when the same card is re-seated', () => {
    // A deck the user named "Untitled deck" on purpose, commander already set.
    id = store().createDeck({
      source: 'manual',
      name: UNTITLED_DECK_NAME,
      commander: sfCard('Atraxa, Praetors’ Voice'),
    });
    // Releasing the commander's copy claim re-sets the same card.
    store().setCommander(id, sfCard('Atraxa, Praetors’ Voice'), null);
    expect(selectDeck(id)(store())?.name).toBe(UNTITLED_DECK_NAME);
  });

  it('does not rename when the commander is cleared', () => {
    store().setCommander(id, null);
    expect(store().decks[0].name).toBe(UNTITLED_DECK_NAME);
  });

  it('renames through chooseCommander too', () => {
    store().chooseCommander(id, sfCard('Korvold, Fae-Cursed King'), null);
    expect(store().decks[0].name).toBe('Korvold');
  });

  it('commanderShortName is the text before the first comma', () => {
    expect(commanderShortName(sfCard('Korvold, Fae-Cursed King'))).toBe('Korvold');
    expect(commanderShortName(sfCard('Sol Ring'))).toBe('Sol Ring');
  });
});

describe('useDecksStore — chooseCommander (E465)', () => {
  let id: string;
  beforeEach(() => {
    useDeckHistoryStore.getState().clear();
    id = store().createDeck({ source: 'manual', commander: null });
  });

  it('moves an in-deck card into the command zone with its copy claim, in ONE write, undoably', () => {
    const krenko = newDeckCard(sfCard('Krenko, Tin Street Kingpin', 'sf-k'), 'copy-k');
    const bolt = newDeckCard(sfCard('Lightning Bolt', 'sf-b'), 'copy-b');
    store().replaceDeck(id, { ...store().decks[0], cards: [krenko, bolt] });

    let writes = 0;
    const unsub = useDecksStore.subscribe((s, prev) => {
      if (s.decks !== prev.decks) writes++;
    });
    useDeckHistoryStore.getState().record(id, 'make Krenko commander', () =>
      store().chooseCommander(id, krenko.card, krenko.allocatedCopyId, {
        fromSlotId: krenko.slotId,
      })
    );
    unsub();

    const d = store().decks[0];
    expect(writes).toBe(1);
    expect(d.commander?.name).toBe('Krenko, Tin Street Kingpin');
    expect(d.commanderAllocatedCopyId).toBe('copy-k');
    expect(d.cards.map((c) => c.card.name)).toEqual(['Lightning Bolt']);
    expect(d.name).toBe('Krenko');

    // One undo restores all of it: the card back in the 99 with its claim,
    // the command zone empty, the placeholder name back.
    expect(useDeckHistoryStore.getState().undo(id)).toBe(true);
    const back = store().decks[0];
    expect(back.commander).toBeNull();
    expect(back.name).toBe(UNTITLED_DECK_NAME);
    expect(back.cards.find((c) => c.slotId === krenko.slotId)?.allocatedCopyId).toBe('copy-k');
  });

  it('moves a sideboard card the same way', () => {
    const krenko = newDeckCard(sfCard('Krenko, Tin Street Kingpin', 'sf-k'), 'copy-k');
    store().replaceDeck(id, { ...store().decks[0], sideboard: [krenko] });
    store().chooseCommander(id, krenko.card, 'copy-k', { fromSlotId: krenko.slotId });
    const d = store().decks[0];
    expect(d.sideboard).toEqual([]);
    expect(d.commanderAllocatedCopyId).toBe('copy-k');
  });

  it('seats a card that was not in the deck without touching the 99', () => {
    const bolt = newDeckCard(sfCard('Lightning Bolt', 'sf-b'));
    store().replaceDeck(id, { ...store().decks[0], cards: [bolt] });
    store().chooseCommander(id, sfCard('Krenko, Mob Boss', 'sf-m'), 'copy-m');
    const d = store().decks[0];
    expect(d.cards).toEqual([bolt]);
    expect(d.commander?.name).toBe('Krenko, Mob Boss');
    expect(d.commanderAllocatedCopyId).toBe('copy-m');
  });

  it('keepPrevious drops the outgoing commander into the 99 with its copy claim', () => {
    store().setCommander(id, sfCard('Muxus, Goblin Grandee', 'sf-x'), 'copy-x');
    store().chooseCommander(id, sfCard('Krenko, Mob Boss', 'sf-m'), null, { keepPrevious: true });
    const d = store().decks[0];
    expect(d.commander?.name).toBe('Krenko, Mob Boss');
    const kept = d.cards.find((c) => c.card.name === 'Muxus, Goblin Grandee');
    expect(kept?.allocatedCopyId).toBe('copy-x');
  });
});

describe('decks helpers', () => {
  it('newDeckCard builds a slot with a fresh id and timestamp', () => {
    const a = newDeckCard(sfCard('Sol Ring'));
    const b = newDeckCard(sfCard('Sol Ring'), 'copy-1');
    expect(a.slotId).not.toBe(b.slotId);
    expect(a.allocatedCopyId).toBeNull();
    expect(b.allocatedCopyId).toBe('copy-1');
    expect(a.addedAt).toBeGreaterThan(0);
  });

  it('selectDeck returns a selector that finds a deck by id', () => {
    const id = store().createDeck({ name: 'Pick me', source: 'manual', commander: null });
    expect(selectDeck(id)(useDecksStore.getState())?.name).toBe('Pick me');
    expect(selectDeck('missing')(useDecksStore.getState())).toBeNull();
    expect(selectDeck(undefined)(useDecksStore.getState())).toBeNull();
  });
});

describe('persist v4 → v5 migration', () => {
  // Exercises the zustand `migrate` function for the bracketLevel → targetBracket
  // rename. Calls it via the persist API so the test breaks if the migration is
  // accidentally removed or its version gate slips.
  const migrate = useDecksStore.persist.getOptions().migrate!;

  it('renames generationContext.bracketLevel to targetBracket, preserving the value', () => {
    const v4State = {
      decks: [
        {
          id: 'd1',
          generationContext: {
            selectedThemes: [],
            bracketLevel: 3,
            landCount: 37,
            collectionMode: false,
          },
        },
        {
          id: 'd2',
          generationContext: {
            selectedThemes: [],
            bracketLevel: 'all',
            landCount: 36,
            collectionMode: true,
          },
        },
      ],
    };
    const migrated = migrate(v4State, 4) as { decks: Array<Record<string, unknown>> };
    const gc1 = migrated.decks[0].generationContext as Record<string, unknown>;
    const gc2 = migrated.decks[1].generationContext as Record<string, unknown>;
    expect(gc1).not.toHaveProperty('bracketLevel');
    expect(gc1.targetBracket).toBe(3);
    expect(gc1.landCount).toBe(37);
    expect(gc2.targetBracket).toBe('all');
    expect(gc2.collectionMode).toBe(true);
  });

  it('leaves decks alone when generationContext is null', () => {
    const v4State = { decks: [{ id: 'd1', generationContext: null }] };
    const migrated = migrate(v4State, 4) as { decks: Array<Record<string, unknown>> };
    expect(migrated.decks[0].generationContext).toBeNull();
  });

  it('leaves decks alone when generationContext lacks bracketLevel', () => {
    const v4State = {
      decks: [
        {
          id: 'd1',
          generationContext: { selectedThemes: [], landCount: 37, collectionMode: false },
        },
      ],
    };
    const migrated = migrate(v4State, 4) as { decks: Array<Record<string, unknown>> };
    const gc = migrated.decks[0].generationContext as Record<string, unknown>;
    expect(gc).not.toHaveProperty('targetBracket');
    expect(gc.landCount).toBe(37);
  });

  it('is a no-op when the persisted version is already at v5', () => {
    const v5State = {
      decks: [
        {
          id: 'd1',
          generationContext: {
            selectedThemes: [],
            targetBracket: 4,
            landCount: 37,
            collectionMode: false,
          },
        },
      ],
    };
    const migrated = migrate(v5State, 5) as { decks: Array<Record<string, unknown>> };
    const gc = migrated.decks[0].generationContext as Record<string, unknown>;
    expect(gc.targetBracket).toBe(4);
    expect(gc).not.toHaveProperty('bracketLevel');
  });
});
