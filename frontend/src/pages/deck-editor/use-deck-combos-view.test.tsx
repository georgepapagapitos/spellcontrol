// @vitest-environment happy-dom
// E1218: checking the unnamed card a combo needs ran for every one-away combo
// on every deck view and every edit (238 of them on a real deck), and pulled the
// 3.3 MB oracle-tag snapshot with it. It runs only while a surface states which
// combos the deck can run, once per card list and combo.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import type { ComboMatch } from '@/types/combos';
import { useDeckCombosView } from './use-deck-combos-view';

const resolved = vi.hoisted(() => vi.fn());
vi.mock('@spellcontrol/deck-metrics', async (orig) => {
  const real = await orig<typeof import('@spellcontrol/deck-metrics')>();
  resolved.mockImplementation(real.resolveComboTemplates);
  return { ...real, resolveComboTemplates: resolved };
});

const data = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/deck-analysis/use-deck-combos', () => ({
  useDeckCombos: () => data.current,
}));

const card = (name: string, type_line: string) =>
  ({
    name,
    type_line,
    oracle_id: name,
    oracle_text: '',
    cmc: 2,
    color_identity: [],
  }) as unknown as ScryfallCard;

const match = (i: number, missing: string[]): ComboMatch =>
  ({
    combo: {
      id: `1-${i}--7`,
      cards: ['Altar', ...missing].map((c) => ({ cardName: c, oracleId: c, quantity: 1 })),
      produces: ['Infinite damage'],
      templates: ['A creature you can sacrifice'],
      templateQueries: ['t:creature otag:sacrifice-outlet'],
    },
    presentOracleIds: ['Altar'],
    missingOracleIds: missing,
  }) as unknown as ComboMatch;

const ONE_AWAY = Array.from({ length: 30 }, (_, i) => match(i, [`Piece ${i}`]));
const COMBOS = { inDeck: [match(99, [])], oneAway: ONE_AWAY, almostInCollection: [] };

const slot = (c: ScryfallCard, i: number) => ({ slotId: `s${i}`, card: c });
const deckOf = (cards: ScryfallCard[]) =>
  ({ id: 'd', format: 'commander', commander: null, cards: cards.map(slot) }) as unknown as Deck;

const altar = card('Altar', 'Artifact');
const IDS = new Set(['Altar']);

const tags = vi.fn(async () => new Response(JSON.stringify({ tags: [], cards: {} })));
beforeAll(() => vi.stubGlobal('fetch', tags));
beforeEach(() => {
  data.current = { data: COMBOS, loading: false, error: null, refetch: () => {} };
});
afterEach(() => vi.clearAllMocks());

const view = (deck: Deck, wanted: boolean) =>
  renderHook(
    (p: { deck: Deck; wanted: boolean }) =>
      useDeckCombosView({
        deckOracleIds: ['Altar'],
        ownedOracleIds: [],
        deck: p.deck,
        comboColorIdentity: [],
        mainboardOracleIds: IDS,
        ownedOracleIdSet: new Set(),
        combosRef: { current: null },
        wanted: p.wanted,
      }),
    { initialProps: { deck, wanted } }
  );

describe('combo template checks on the deck page', () => {
  it('asks nothing and loads no tags until combos are shown, then asks once per combo', async () => {
    const deck = deckOf([altar, card('Forest', 'Basic Land — Forest')]);
    const { result, rerender } = view(deck, false);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(resolved).not.toHaveBeenCalled();
    expect(tags).not.toHaveBeenCalled();
    // Unknown is not zero: nothing is counted as one card away, and it says so.
    expect(result.current.combosPending).toBe(true);
    expect(result.current.comboOneAwayCount).toBe(0);
    // The row badges name pieces only, so they need no answer.
    expect(result.current.combosByOracle.get('Altar')).toHaveLength(31);

    rerender({ deck, wanted: true });
    await waitFor(() => expect(result.current.combosPending).toBe(false));
    expect(resolved).toHaveBeenCalledTimes(31);
    expect(tags).toHaveBeenCalledTimes(1);

    // One more copy of a card the deck has: the same list, so nothing to ask.
    resolved.mockClear();
    const more = deckOf([altar, card('Forest', 'Basic Land — Forest'), card('Forest', 'Basic')]);
    rerender({ deck: more, wanted: true });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(result.current.combosPending).toBe(false);
    expect(resolved).not.toHaveBeenCalled();
  });
});

describe('what the head may say about combos', () => {
  const podCombos = async (answer: unknown) => {
    data.current = { data: answer, loading: false, error: null, refetch: () => {} };
    const { result } = view(deckOf([altar]), true);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    return result.current.podCombos;
  };
  const none = { inDeck: [], oneAway: [], almostInCollection: [] };

  it('says "none" only from a whole answer', async () => {
    expect(await podCombos({ ...none, source: 'local' })).toEqual([]);
    expect(await podCombos({ ...none, source: 'server', truncated: false })).toEqual([]);
    expect(await podCombos({ ...none, source: 'server', truncated: true })).toBeUndefined();
    expect(await podCombos(null)).toBeUndefined();
  });
});
