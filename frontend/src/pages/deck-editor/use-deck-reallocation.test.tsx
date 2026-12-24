// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import { useDecksStore, type Deck, type DeckCard } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import { useToastsStore } from '@/store/toasts';
import { setApplyingServer } from '@/lib/sync/applying-server';
import { useDeckReallocation } from './use-deck-reallocation';

// The stores' sync subscribers dynamically import this; nothing here asserts a push.
vi.mock('@/lib/sync', () => ({
  persistDecksState: vi.fn().mockResolvedValue(undefined),
  persistCubesState: vi.fn().mockResolvedValue(undefined),
}));

// "Release copy" and "Use my copy" are offered on sideboard rows too, but both
// handlers used to search the mainboard only, so on a sideboard card they did
// nothing at all.

const card = { name: 'Sol Ring', id: 'sf-ring' } as ScryfallCard;
const ring = { copyId: 'c1', name: card.name, scryfallId: 'sf-ring' } as EnrichedCard;
const slot = (slotId: string, allocatedCopyId: string | null): DeckCard => ({
  slotId,
  card,
  allocatedCopyId,
});

const makeDeck = (over: Partial<Deck>): Deck => ({
  id: 'd1',
  name: 'Test',
  source: 'manual',
  format: 'commander',
  commander: null,
  partnerCommander: null,
  commanderAllocatedCopyId: null,
  partnerCommanderAllocatedCopyId: null,
  cards: [],
  sideboard: [],
  considering: [],
  generationContext: null,
  color: '#7a8a70',
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const current = () => useDecksStore.getState().decks[0];
const hook = () =>
  renderHook(() => useDeckReallocation({ deck: current(), collectionCards: [ring] })).result;

beforeEach(() => {
  setApplyingServer(false);
  useCubeStore.setState({ saved: [] });
  useToastsStore.setState({ toasts: [] });
});

describe('release and take back a sideboard copy', () => {
  it('Release copy frees the sideboard slot and marks it released', () => {
    useDecksStore.setState({ decks: [makeDeck({ sideboard: [slot('sb', 'c1')] })] });
    const result = hook();
    act(() => result.current.setReleaseCard(card));
    act(() => result.current.handleReleaseConfirm());
    expect(current().sideboard[0]).toMatchObject({ allocatedCopyId: null, released: true });
  });

  it('Use my copy binds the free copy back and clears the marker', () => {
    useDecksStore.setState({
      decks: [makeDeck({ sideboard: [{ ...slot('sb', null), released: true }] })],
    });
    const result = hook();
    act(() => result.current.handleUseOwnCopy(card));
    expect(current().sideboard[0].allocatedCopyId).toBe('c1');
    expect(current().sideboard[0].released).toBeUndefined();
  });

  it('Use my copy on a released commander seat binds the seat', () => {
    useDecksStore.setState({ decks: [makeDeck({ commander: card, commanderReleased: true })] });
    const result = hook();
    act(() => result.current.handleUseOwnCopy(card));
    expect(current().commanderAllocatedCopyId).toBe('c1');
    expect(current().commanderReleased).toBeUndefined();
  });

  it('says so when there is no free copy to use', () => {
    useDecksStore.setState({
      decks: [
        makeDeck({
          cards: [slot('m', 'c1')],
          sideboard: [{ ...slot('sb', null), released: true }],
        }),
      ],
    });
    const result = hook();
    act(() => result.current.handleUseOwnCopy(card));
    expect(current().sideboard[0].allocatedCopyId).toBeNull();
    expect(useToastsStore.getState().toasts.at(-1)?.message).toBe(
      'No free copy of Sol Ring to use.'
    );
  });
});

describe('Use my copy on an In the box card', () => {
  // Odds & Ends: the box holds display Yennett #1019; a free #2121 is another card.
  const display = { name: 'Yennett, Cryptic Sovereign', id: 'sf-1019' } as ScryfallCard;
  const copyOf = (copyId: string, scryfallId: string) =>
    ({ copyId, name: display.name, scryfallId }) as EnrichedCard;
  const boxDeck = () =>
    makeDeck({ extras: [{ slotId: 'box', card: display, allocatedCopyId: null }] });
  const boxHook = (collectionCards: EnrichedCard[]) =>
    renderHook(() => useDeckReallocation({ deck: current(), collectionCards })).result;

  it('takes only a copy of its own printing', () => {
    useDecksStore.setState({ decks: [boxDeck()] });
    const result = boxHook([copyOf('c2121', 'sf-2121')]);
    act(() => result.current.handleUseOwnCopy(display));
    expect(current().extras![0].allocatedCopyId).toBeNull();
    expect(useToastsStore.getState().toasts.at(-1)?.message).toBe(
      'No free copy of Yennett, Cryptic Sovereign in this printing to use.'
    );
  });

  it('binds the copy of its printing when one is free', () => {
    useDecksStore.setState({ decks: [boxDeck()] });
    const result = boxHook([copyOf('c2121', 'sf-2121'), copyOf('c1019', 'sf-1019')]);
    act(() => result.current.handleUseOwnCopy(display));
    expect(current().extras![0].allocatedCopyId).toBe('c1019');
  });
});

// E1159: Undo used to write both decks' pre-move snapshots back, which under
// last-write-wins sync wiped whatever had changed in either deck since.
describe('Undo of a cross-deck move', () => {
  const spare = { name: 'Arcane Signet', id: 'sf-signet' } as ScryfallCard;
  const byId = (id: string) => useDecksStore.getState().decks.find((d) => d.id === id)!;
  const two = (donor: Partial<Deck> = {}) => [
    makeDeck({ id: 'd1', cards: [slot('mine', null)] }),
    makeDeck({ id: 'd2', name: 'Donor', cards: [slot('theirs', 'c1')], ...donor }),
  ];
  const move = () => {
    const view = hook();
    act(() => view.current.handleMoveSharedCopy('mine'));
    return () => act(() => useToastsStore.getState().toasts.at(-1)!.onAction!());
  };
  const lastMessage = () => useToastsStore.getState().toasts.at(-1)?.message;
  const refusal = "Couldn't undo. The card has changed since the move.";

  it('gives the copy back and keeps edits made to either deck since', () => {
    useDecksStore.setState({ decks: two() });
    const undo = move();
    expect(byId('d1').cards[0].allocatedCopyId).toBe('c1');
    expect(byId('d2').cards[0].allocatedCopyId).toBeNull();
    act(() => {
      useDecksStore.getState().addCard('d2', spare, null);
      useDecksStore.getState().addCard('d1', spare, null);
      useDecksStore.getState().renameDeck('d2', 'Renamed elsewhere');
    });
    undo();
    expect(byId('d2').name).toBe('Renamed elsewhere');
    expect(byId('d2').cards.map((c) => [c.card.name, c.allocatedCopyId])).toEqual([
      ['Sol Ring', 'c1'],
      ['Arcane Signet', null],
    ]);
    expect(byId('d1').cards.map((c) => [c.card.name, c.allocatedCopyId])).toEqual([
      ['Sol Ring', null],
      ['Arcane Signet', null],
    ]);
  });

  it('refuses, changing nothing, when the donor slot changed meanwhile', () => {
    useDecksStore.setState({ decks: two() });
    const undo = move();
    act(() => {
      useDecksStore.getState().removeCard('d2', 'theirs');
    });
    const before = useDecksStore.getState().decks;
    undo();
    expect(useDecksStore.getState().decks).toBe(before);
    expect(lastMessage()).toBe(refusal);
  });

  it('refuses when the moved slot holds another copy now', () => {
    useDecksStore.setState({ decks: two() });
    const undo = move();
    act(() => {
      useDecksStore.getState().setCardAllocation('d1', 'mine', 'c9');
    });
    undo();
    expect(byId('d1').cards[0].allocatedCopyId).toBe('c9');
    expect(byId('d2').cards[0].allocatedCopyId).toBeNull();
    expect(lastMessage()).toBe(refusal);
  });

  it('gives a commander seat its copy back', () => {
    useDecksStore.setState({
      decks: two({ cards: [], commander: card, commanderAllocatedCopyId: 'c1' }),
    });
    const undo = move();
    expect(byId('d2').commanderAllocatedCopyId).toBeNull();
    undo();
    expect(byId('d2').commanderAllocatedCopyId).toBe('c1');
    expect(byId('d1').cards[0].allocatedCopyId).toBeNull();
  });

  it('puts a re-seated sideboard slot back', () => {
    useDecksStore.setState({ decks: two({ cards: [], sideboard: [slot('sb', 'c1')] }) });
    const undo = move();
    undo();
    expect(byId('d2').sideboard).toMatchObject([{ slotId: 'sb', allocatedCopyId: 'c1' }]);
    expect(byId('d2').sideboard).toHaveLength(1);
  });

  type Cube = ReturnType<typeof useCubeStore.getState>['saved'][number];
  const cubeCard = (name: string) => ({
    name,
    oracleId: `o-${name}`,
    colors: [],
    cmc: 1,
    typeLine: 'Artifact',
    role: null,
  });
  /** A physical cube of these cards; only the Sol Ring holds a copy. */
  const seedCube = (names: string[]) => {
    const picks = names.map((n) => ({ card: cubeCard(n), bucket: 'C', reason: '' }));
    useCubeStore.setState({
      saved: [
        {
          id: 'q',
          name: 'Cube',
          isPhysical: true,
          size: 360,
          cube: { picks, byBucket: { C: picks.length }, size: 360 },
          picks: names.map((n, i) => ({
            slotId: `${i}`,
            card: cubeCard(n),
            allocatedCopyId: n === card.name ? 'c1' : null,
            printingFinishKey: null,
          })),
        } as unknown as Cube,
      ],
    });
    useDecksStore.setState({ decks: [two()[0]] });
  };
  const bound = () =>
    useCubeStore
      .getState()
      .saved[0].picks.filter((p) => p.allocatedCopyId)
      .map((p) => [p.card.name, p.allocatedCopyId]);
  const cubeStore = () => useCubeStore.getState();
  const refused = () => {
    expect(bound()).toEqual([]);
    expect(byId('d1').cards[0].allocatedCopyId).toBe('c1');
    expect(lastMessage()).toBe(refusal);
  };

  it('gives a cube pick its copy back', () => {
    seedCube(['Mox', card.name]);
    const undo = move();
    expect(bound()).toEqual([]);
    undo();
    expect(bound()).toEqual([[card.name, 'c1']]);
    expect(byId('d1').cards[0].allocatedCopyId).toBeNull();
  });

  // A pick's slotId is its position: these edits renumber the picks.
  it('follows the pick after a removal above it', () => {
    seedCube(['Ancestral', card.name, 'Mox']);
    const undo = move();
    act(() => {
      cubeStore().removePick('q', 0);
    });
    undo();
    expect(bound()).toEqual([[card.name, 'c1']]);
  });

  it('refuses when the released pick was swapped for another card', () => {
    seedCube([card.name, 'Mox']);
    const undo = move();
    act(() => {
      cubeStore().swapPick('q', 0, cubeCard('Counterspell'), [], []);
    });
    undo();
    refused();
  });

  it('refuses when the released card was banned', () => {
    seedCube([card.name, 'Mox']);
    const undo = move();
    act(() => {
      cubeStore().banCard('q', `o-${card.name}`);
    });
    undo();
    refused();
  });

  it('gives the copy to an empty pick of the same card when there are two', () => {
    seedCube(['Mox', card.name, card.name]);
    useCubeStore.setState({
      saved: cubeStore().saved.map((c) => ({
        ...c,
        picks: c.picks.map((p, i) => (i === 2 ? { ...p, allocatedCopyId: null } : p)),
      })),
    });
    const undo = move();
    // The released pick goes, and the other one of the card changes places.
    act(() => {
      useCubeStore.setState({
        saved: cubeStore().saved.map((c) => ({
          ...c,
          picks: [
            { ...c.picks[2], slotId: '0' },
            { ...c.picks[0], slotId: '1' },
          ],
        })),
      });
    });
    undo();
    expect(bound()).toEqual([[card.name, 'c1']]);
  });

  it('follows a cube reordered on another device', () => {
    seedCube([card.name, 'Mox']);
    const undo = move();
    act(() => {
      useCubeStore.setState({
        saved: cubeStore().saved.map((c) => ({
          ...c,
          picks: [...c.picks].reverse().map((p, i) => ({ ...p, slotId: `${i}` })),
        })),
      });
    });
    undo();
    expect(bound()).toEqual([[card.name, 'c1']]);
  });

  const removeThenAddBack = (name: string, donor: Partial<Deck> = {}) => {
    const moved = { ...card, name };
    useDecksStore.setState({
      decks: two({ cards: [{ slotId: 'theirs', card: moved, allocatedCopyId: 'c1' }], ...donor }),
    });
    const view = hook();
    act(() => {
      view.current.executeReallocation({
        donorDeckId: 'd2',
        recipientDeckId: 'd1',
        recipientApply: () => useDecksStore.getState().setCardAllocation('d1', 'mine', 'c1'),
        donorApply: () => useDecksStore.getState().removeCard('d2', 'theirs'),
        label: 'Moved',
      });
    });
    const undo = useToastsStore.getState().toasts.at(-1)!.onAction!;
    act(() => {
      useDecksStore.getState().addCard('d2', moved, null);
    });
    act(() => {
      undo();
    });
  };

  it('refuses rather than give a singleton deck a second copy', () => {
    removeThenAddBack('Sol Ring');
    expect(byId('d2').cards).toHaveLength(1);
    expect(byId('d1').cards[0].allocatedCopyId).toBe('c1');
    expect(lastMessage()).toBe(refusal);
  });

  it('still undoes when the format allows the extra copy', () => {
    removeThenAddBack('Island');
    expect(byId('d2').cards).toHaveLength(2);
    expect(byId('d1').cards[0].allocatedCopyId).toBeNull();
  });

  it('refuses when a removed donor slot is back in another zone', () => {
    useDecksStore.setState({ decks: two() });
    const view = hook();
    act(() => {
      view.current.executeReallocation({
        donorDeckId: 'd2',
        recipientDeckId: 'd1',
        recipientApply: () => useDecksStore.getState().setCardAllocation('d1', 'mine', 'c1'),
        donorApply: () => useDecksStore.getState().removeCard('d2', 'theirs'),
        label: 'Moved',
      });
    });
    const undo = () => useToastsStore.getState().toasts.at(-1)!.onAction!();
    act(() => {
      useDecksStore.setState({
        decks: useDecksStore
          .getState()
          .decks.map((d) => (d.id === 'd2' ? { ...d, sideboard: [slot('theirs', null)] } : d)),
      });
    });
    act(() => {
      undo();
    });
    expect(byId('d2').cards).toEqual([]);
    expect(lastMessage()).toBe(refusal);
  });
});
