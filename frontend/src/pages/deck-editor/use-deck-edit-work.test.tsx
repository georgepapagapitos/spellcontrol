// @vitest-environment happy-dom
// E1209: changing a card in a deck ran the cross-deck scan inside the edit's own
// render (the allocation map changed) and again in the deferred one, and ranked
// the owned substitutes in the edit's render too. Each runs at most once per
// edit now, and never before the edit has painted.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GapAnalysisCard, ScryfallCard } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import type { AllocationInfo } from '@/lib/collection/allocations';
import type { EnrichedCard } from '@spellcontrol/binder-routing';

const scans = vi.hoisted(() => vi.fn());
const rankings = vi.hoisted(() => vi.fn());

vi.mock('@/lib/coach/cross-deck-moves', async (orig) => {
  const real = await orig<typeof import('@/lib/coach/cross-deck-moves')>();
  scans.mockImplementation((_decks, _collection, _allocations, opts) => [
    { cardName: 'Idle', toDeckId: opts.toDeckId },
  ]);
  return { ...real, findCrossDeckMoves: scans };
});
vi.mock('@/deck-builder/services/deckBuilder/substituteFinder', async (orig) => {
  const real = await orig<typeof import('@/deck-builder/services/deckBuilder/substituteFinder')>();
  rankings.mockImplementation((missing: GapAnalysisCard[]) => ({
    rows: missing.map((m) => ({ wantedName: m.name, usedName: `Own ${m.name}` })),
    unmatched: [],
  }));
  return { ...real, buildSubstitutionOptions: rankings };
});
vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/deckBuilder/commanderDeckAnalysis')>()),
  analyzeCommanderDeck: vi.fn(async () => null),
  detectCombosForAnalysis: vi.fn(async () => []),
}));
vi.mock('@/lib/deck-analysis/deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(async () => null),
  writeCachedAnalysis: vi.fn(),
}));
vi.mock('@/lib/search/use-search-cards', () => ({ useSearchCards: () => ({ results: [] }) }));
vi.mock('@/components/deck/useSubstituteRanking', () => ({ useSubstituteRanking: () => false }));

import { useDecksStore } from '@/store/decks';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { useDeckAnalysisData } from './use-deck-analysis-data';
import { useDeckRefineData } from './use-deck-refine-data';

const slot = (name: string, slotId: string) => ({
  slotId,
  card: { id: name, name, color_identity: [], type_line: 'Artifact' } as unknown as ScryfallCard,
  allocatedCopyId: null,
});

const gap = [
  { name: 'Wanted Rock', role: 'ramp', price: null, inclusion: 50, synergy: 0, typeLine: '' },
] as unknown as GapAnalysisCard[];

const deck = (id: string): Deck =>
  ({
    id,
    name: id,
    format: 'commander',
    commander: null,
    partnerCommander: null,
    cards: [slot('Island', `${id}-1`), slot('Sol Ring', `${id}-2`)],
    sideboard: [],
    color: '#000',
    gapAnalysis: gap,
  }) as unknown as Deck;

const collection = [{ copyId: 'c1', name: 'Spare Rock' }] as unknown as EnrichedCard[];
const ownedNames = new Set(['Spare Rock']);
const identity: string[] = [];
const ownershipFor = () => 'unowned' as never;
const none = new Set<string>();

// An edit leaves every other deck the same object.
const other = deck('other');

type Props = { deck: Deck; allocations: Map<string, AllocationInfo> };

/** How many scans and rankings had run by the end of each render. */
const renders: Array<{
  scans: number;
  rankings: number;
  deckId: string;
  moveTargets: string[];
}> = [];

function setup(first: Deck) {
  useDecksStore.setState({ decks: [first, other] });
  const hook = renderHook(
    ({ deck, allocations }: Props) => {
      const analysis = useDeckAnalysisData({
        deck,
        zoneComboData: null,
        mainboardComboData: null,
        comboData: { loading: false } as never,
        commanderColorIdentity: identity,
        collectionCards: collection,
        printingAllocationMap: allocations,
        formatConfig: DECK_FORMAT_CONFIGS[deck.format],
        planOpen: false,
        ownedNames,
        mainboardLimit: 99,
        ownershipFor,
        ownedOnly: false,
      });
      const refine = useDeckRefineData({
        collectionCards: collection,
        view: 'tune' as never,
        deck,
        ownedNames,
        liveRoleCounts: analysis.liveRoleCounts,
        commanderColorIdentity: identity,
        deckCards: [],
        deckCardNames: none,
      });
      renders.push({
        scans: scans.mock.calls.length,
        rankings: rankings.mock.calls.length,
        deckId: deck.id,
        moveTargets: analysis.crossDeckMoves.map((m) => m.toDeckId),
      });
      return { moves: analysis.crossDeckMoves, plan: refine.substitutionPlan };
    },
    { initialProps: { deck: first, allocations: new Map<string, AllocationInfo>() } }
  );
  return hook;
}

/** Make `next` the stored deck and re-render, as a store write does. */
function write(hook: ReturnType<typeof setup>, ...next: Deck[]) {
  renders.length = 0;
  act(() => {
    for (const d of next) {
      useDecksStore.setState({ decks: [d, other] });
      hook.rerender({ deck: d, allocations: new Map() });
    }
  });
}

const ran = () => ({ scans: scans.mock.calls.length, rankings: rankings.mock.calls.length });

afterEach(() => {
  scans.mockClear();
  rankings.mockClear();
  renders.length = 0;
});

describe('deck edit work (E1209)', () => {
  const a = deck('a');
  const added = { ...a, cards: [...a.cards, slot('Arcane Signet', 'a-3')] };
  const oneMore = { ...a, cards: [...a.cards, slot('Island', 'a-4')] };
  const removed = { ...a, cards: a.cards.slice(0, 1) };

  it('runs neither in the first render', () => {
    const hook = setup(a);
    expect(renders[0]).toMatchObject({ scans: 0, rankings: 0 });
    expect(ran()).toEqual({ scans: 1, rankings: 1 });
    expect(hook.result.current.moves).toHaveLength(1);
    expect(hook.result.current.plan?.rows).toHaveLength(1);
  });

  it.each([
    ['adding a card', added, 1],
    ['removing a card', removed, 1],
    // The same names in the list: nothing a substitute ranking reads changed.
    ['one more of a card', oneMore, 0],
  ])('runs each at most once for %s, after the edit renders', (_, next, ranked) => {
    const hook = setup(a);
    scans.mockClear();
    rankings.mockClear();
    write(hook, next);
    expect(renders[0]).toMatchObject({ scans: 0, rankings: 0 });
    expect(ran()).toEqual({ scans: 1, rankings: ranked });
  });

  it('ranks and scans once for several taps made before React catches up', () => {
    const hook = setup(a);
    scans.mockClear();
    rankings.mockClear();
    write(hook, oneMore, added, { ...added, cards: added.cards.slice(1) });
    expect(ran()).toEqual({ scans: 1, rankings: 1 });
  });

  it('runs neither when the analysis writes back onto the deck', () => {
    const hook = setup(a);
    const before = hook.result.current;
    scans.mockClear();
    rankings.mockClear();
    write(hook, { ...a, gradeBracketSignature: 'x', gapAnalysis: [...gap] } as Deck);
    expect(ran()).toEqual({ scans: 0, rankings: 0 });
    expect(hook.result.current.moves).toBe(before.moves);
    expect(hook.result.current.plan).toBe(before.plan);
  });

  it('follows an undo back to the list it had', () => {
    const hook = setup(a);
    write(hook, added);
    write(hook, a);
    expect(scans.mock.calls.at(-1)?.[0][0].cards).toBe(a.cards);
  });

  it("never shows the last deck's answers after switching decks", () => {
    const hook = setup(a);
    const b = deck('b');
    renders.length = 0;
    useDecksStore.setState({ decks: [a, b] });
    act(() => {
      hook.rerender({ deck: b, allocations: new Map() });
    });
    expect(hook.result.current.moves).toEqual([{ cardName: 'Idle', toDeckId: 'b' }]);
    for (const r of renders) expect(r.moveTargets.filter((t) => t !== r.deckId)).toEqual([]);
  });
});
