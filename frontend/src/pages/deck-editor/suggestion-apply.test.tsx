// @vitest-environment happy-dom
// A suggestion is applied to the deck as it is at that moment. Four taps of
// Next best move's Add put four Sol Rings in a deck, and the Replace prompt and
// Fit & cut added a second copy when the deck changed while they were open.
// A card a person chose by hand keeps today's freedom.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck, DeckCard } from '@/store/decks';
import type { Change } from '@/lib/coach/deck-change';

vi.mock('@/lib/sync', () => ({
  persistDecksState: vi.fn().mockResolvedValue(undefined),
  persistCubesState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/deck/use-ban-list', () => ({ useBanList: () => null }));
vi.mock('@/deck-builder/services/scryfall/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCardByName: async (name: string) => card(name),
  getCardsByNames: async (names: string[]) => new Map(names.map((n) => [n, card(n)])),
}));

import { useDecksStore } from '@/store/decks';
import { useRefusedStore } from '@/lib/coach/refused-suggestions';
import { useToastsStore } from '@/store/toasts';
import { useDeckHistoryStore } from '@/store/deck-history';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { useDeckAddFlow } from './use-deck-add-flow';
import { useDeckCoachApply } from './use-deck-coach-apply';

function card(name: string): ScryfallCard {
  return {
    id: `sf-${name}`,
    name,
    type_line: 'Artifact',
    color_identity: name === 'Counterspell' ? ['U'] : [],
    legalities: { commander: name === 'Mana Crypt' ? 'banned' : 'legal' },
    prices: {},
  } as unknown as ScryfallCard;
}
const slot = (name: string, slotId = name): DeckCard => ({
  slotId,
  card: card(name),
  allocatedCopyId: null,
});
const deck = (cards: DeckCard[], over: Partial<Deck> = {}): Deck =>
  ({
    id: 'd1',
    name: 'Test',
    format: 'commander',
    commander: { ...card('Green Legend'), color_identity: ['G'] },
    partnerCommander: null,
    cards,
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    ...over,
  }) as unknown as Deck;

const current = () => useDecksStore.getState().decks[0];
const count = (name: string) => current().cards.filter((c) => c.card.name === name).length;
const toasts = () => useToastsStore.getState().toasts.map((t) => t.message);
/** A change from another tab: the store moves under the page. Returns nothing,
 *  so `act` stays synchronous (the store's setState hands back a promise). */
const elsewhere = (name: string): void => {
  useDecksStore.setState({
    decks: [{ ...current(), cards: [...current().cards, slot(name, 'elsewhere')] }],
  });
};

function hooks(first: Deck, full = false) {
  useDecksStore.setState({ decks: [first], hydrated: true });
  return renderHook(
    () => {
      const d = useDecksStore((s) => s.decks[0]);
      const flow = useDeckAddFlow({
        deckIsFull: full,
        addZone: 'main',
        setShowAddPanel: () => {},
        buildTimeNudge: { nudge: null, notifyMainboardAdd: () => {}, dismiss: () => {} },
        deck: d,
        commanderNames: ['Green Legend'],
        formatConfig: DECK_FORMAT_CONFIGS.commander,
        mainboardLimit: 99,
        commanderColorIdentity: ['G'],
        collectionCards: [],
        isCommander: true,
        replaceCuts: { cutsFor: () => [] } as never,
        mainboardComboData: null,
        ownershipFor: () => 'unowned',
        executeReallocation: () => {},
      });
      const apply = useDeckCoachApply({
        deck: d,
        collectionCards: [],
        crossDeckMoves: [],
        deckIsFull: full,
        setPendingMove: flow.setPendingMove,
        setPendingAdd: flow.setPendingAdd,
        setPendingAddPrinting: flow.setPendingAddPrinting,
        setPendingAddGroup: flow.setPendingAddGroup,
        commitCrossDeckMove: flow.commitCrossDeckMove,
        handleAddEngineCard: flow.handleAddEngineCard,
        handleCutEngineCard: flow.handleCutEngineCard,
        setPlanOpen: () => {},
      });
      return { flow, apply };
    },
    { wrapper: MemoryRouter }
  ).result;
}

/** The prompt's pick starts an apply it doesn't hand back: let it finish. */
const choose = async (option: { onPick: () => void }) => {
  option.onPick();
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  useToastsStore.setState({ toasts: [] });
  useRefusedStore.setState({ refused: {} });
});
afterEach(cleanup);

describe('applying a suggestion', () => {
  it('four taps add one copy, and one Undo takes it back exactly', async () => {
    const h = hooks(deck([slot('Forest')]));
    const before = current().cards;
    await act(async () => {
      await Promise.all([1, 2, 3, 4].map(() => h.current.flow.handleAddEngineCard('Sol Ring')));
    });
    expect(count('Sol Ring')).toBe(1);
    expect(toasts()).toContain('Sol Ring is already in the deck.');
    act(() => void useDeckHistoryStore.getState().undo('d1'));
    expect(current().cards).toEqual(before);
  });

  it.each([
    ['Green Legend', 'Green Legend is already your commander.'],
    ['Mana Crypt', 'Mana Crypt is banned in Commander.'],
    ['Counterspell', "Counterspell is outside your commander's color identity."],
  ])('refuses %s and says why', async (name, why) => {
    const h = hooks(deck([slot('Forest')]));
    await act(async () => void (await h.current.flow.handleAddEngineCard(name)));
    expect(count(name)).toBe(0);
    expect(toasts()).toContain(why);
  });

  it('does not open the full-deck prompt for a card already in the deck', async () => {
    const h = hooks(deck([slot('Sol Ring')]), true);
    await act(async () => h.current.flow.handleAddEngineCard('Sol Ring'));
    expect(h.current.flow.pendingAdd).toBeNull();
    expect(toasts()).toContain('Sol Ring is already in the deck.');
  });

  it.each(['replace', 'add anyway'] as const)(
    'Replace prompt, %s: the card arrived while it was open',
    async (way) => {
      const h = hooks(deck([slot('Forest'), slot('Shock')]), true);
      await act(async () => h.current.flow.handleAddEngineCard('Sol Ring'));
      act(() => elsewhere('Sol Ring'));
      await act(async () => {
        if (way === 'replace') await choose(h.current.flow.replaceOptions!.all[0]);
        else await h.current.flow.addAnywayAndClose();
      });
      expect(count('Sol Ring')).toBe(1);
      expect(toasts()).toContain('Sol Ring is already in the deck.');
    }
  );

  it('Replace prompt: the card to cut has gone', async () => {
    const h = hooks(deck([slot('Forest'), slot('Shock')]), true);
    await act(async () => h.current.flow.handleAddEngineCard('Sol Ring'));
    const pick = h.current.flow.replaceOptions!.all.find((o) => o.name === 'Shock')!;
    act(() => void useDecksStore.setState({ decks: [{ ...current(), cards: [slot('Forest')] }] }));
    await act(async () => choose(pick));
    expect(count('Sol Ring')).toBe(0);
    expect(toasts()).toContain('Shock is no longer in the deck.');
  });

  it('Fit & cut: the card arrived while the panel was open', async () => {
    const h = hooks(deck([slot('Forest')]));
    act(() => h.current.flow.setAuditionCard(card('Sol Ring')));
    act(() => elsewhere('Sol Ring'));
    await act(async () => h.current.flow.handleAuditionAdd('Sol Ring'));
    await act(async () =>
      h.current.apply.handleSwapInDeck('Forest', 'Forest', 'Sol Ring', () => {}, {
        openCopies: h.current.flow.auditionOpenCopies(),
      })
    );
    expect(count('Sol Ring')).toBe(1);
    expect(count('Forest')).toBe(1);
  });

  it('Fit & cut keeps a deliberate duplicate a person chose', async () => {
    const h = hooks(deck([slot('Sol Ring')]));
    act(() => h.current.flow.setAuditionCard(card('Sol Ring')));
    await act(async () => h.current.flow.handleAuditionAdd('Sol Ring'));
    expect(count('Sol Ring')).toBe(2);
  });

  it('a hand add of an off-color card into a full deck still replaces', async () => {
    const h = hooks(deck([slot('Forest')]), true);
    act(() => void h.current.flow.addChosenCard(card('Counterspell'), false, true));
    await act(async () => await choose(h.current.flow.replaceOptions!.all[0]));
    expect(count('Counterspell')).toBe(1);
  });

  it('a swap refuses a card the deck gained since, and keeps the cut', async () => {
    const h = hooks(deck([slot('Forest')]));
    act(() => elsewhere('Sol Ring'));
    await act(async () =>
      h.current.apply.handleSwapInDeck('Forest', 'Forest', 'Sol Ring', () => {})
    );
    expect([count('Forest'), count('Sol Ring')]).toEqual([1, 1]);
  });

  it('"Apply all drop-ins" adds one replacement once', async () => {
    const h = hooks(deck([slot('Shock'), slot('Opt')]));
    await act(async () =>
      h.current.apply.handleApplyCostSwaps([
        { removeName: 'Shock', addName: 'Sol Ring' },
        { removeName: 'Opt', addName: 'Sol Ring' },
      ])
    );
    expect([count('Sol Ring'), count('Opt')]).toEqual([1, 1]);
    expect(toasts()).toContain('Applied 1 budget swap. Skipped: Sol Ring is already in the deck.');
  });

  it('the upgrade plan neither offers nor applies a cut of a kept card', async () => {
    const locked = {
      generationContext: {
        customization: { lockedCards: ['Shock'], mustIncludeCards: ['Opt'] },
      },
    } as unknown as Partial<Deck>;
    const h = hooks(deck([slot('Shock'), slot('Opt'), slot('Forest')], locked));
    let done = -1;
    await act(async () => {
      done = await h.current.apply.handleApplyPlan(
        [
          { addName: 'Sol Ring', cutName: 'Shock' },
          { addName: 'Mana Vault', cutName: 'Opt' },
          { addName: 'Arcane Signet', cutName: 'Forest' },
        ],
        false,
        new AbortController().signal
      );
    });
    expect(done).toBe(1);
    expect([count('Shock'), count('Opt'), count('Arcane Signet')]).toEqual([1, 1, 1]);
    expect(toasts()).toContain('Applied 1 swap. Skipped 2: Shock is locked in this deck.');
  });

  it('a refused card is remembered, so the next one can show', async () => {
    const h = hooks(deck([slot('Forest')]));
    await act(async () => void (await h.current.flow.handleAddEngineCard('Mana Crypt')));
    const refused = Object.values(useRefusedStore.getState().refused).flat();
    expect(refused).toEqual(['mana crypt']);
    let landed: unknown;
    await act(async () => {
      landed = await h.current.apply.handleApplyCoachMove({
        id: 'y',
        type: 'add',
        lane: 'fill-gaps',
        name: 'Mana Crypt',
      } as Change);
    });
    expect(landed).toBe(false);
  });

  it('never cuts a locked card from a suggestion', async () => {
    const h = hooks(
      deck([slot('Sol Ring')], {
        generationContext: { customization: { lockedCards: ['Sol Ring'] } },
      } as unknown as Partial<Deck>)
    );
    await act(async () =>
      h.current.apply.handleApplyCoachMove({
        id: 'x',
        type: 'cut',
        lane: 'fill-gaps',
        name: 'Sol Ring',
      } as Change)
    );
    expect(count('Sol Ring')).toBe(1);
    expect(toasts()).toContain('Sol Ring is locked in this deck.');
  });
});
