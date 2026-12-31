import { describe, it, expect } from 'vitest';
import type { EDHRECCombo, ScryfallCard } from '@/deck-builder/types';
import { detectCombosPhase, finalComboList, refreshComboCompleteness } from './phaseDetectCombos';
import type { GenerationState } from './state';

function scryfallCard(name: string): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: 'Instant',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
  } as unknown as ScryfallCard;
}

function makeState(cards: ScryfallCard[]): GenerationState {
  return {
    context: {
      commander: scryfallCard('Test Commander'),
      partnerCommander: null,
      colorIdentity: [],
      customization: {} as GenerationState['context']['customization'],
    },
    bannedCards: new Set<string>(),
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: cards,
      utility: [],
    },
    combos: [
      {
        comboId: 'doomsday-thassa',
        cards: [
          { name: 'Doomsday', id: 'a' },
          { name: "Thassa's Oracle", id: 'b' },
        ],
        results: ['Win the game'],
        deckCount: 13598,
        rank: 50,
        bracket: null,
        bracketTag: null,
        prereqCount: 0,
        cardCount: 2,
        href: null,
      },
    ],
  } as unknown as GenerationState;
}

describe('refreshComboCompleteness', () => {
  it('is an exact no-op (returns the same undefined) when there is nothing to refresh', () => {
    const state = makeState([scryfallCard('Doomsday'), scryfallCard("Thassa's Oracle")]);
    expect(refreshComboCompleteness(undefined, state)).toBeUndefined();
  });

  it('marks a combo not-complete once a reconcile/trim cut removes one of its pieces', () => {
    const state = makeState([scryfallCard('Doomsday'), scryfallCard("Thassa's Oracle")]);
    const detected = detectCombosPhase(state);
    expect(detected?.find((dc) => dc.comboId === 'doomsday-thassa')?.isComplete).toBe(true);

    // Simulate a later cut (reconcile/Smart Trim/coherence repair) removing
    // Doomsday from the final deck without ever refreshing detectedCombos —
    // the exact staleness class this recompute closes.
    state.categories.synergy = state.categories.synergy.filter((c) => c.name !== 'Doomsday');

    const refreshed = refreshComboCompleteness(detected, state);
    const combo = refreshed?.find((dc) => dc.comboId === 'doomsday-thassa');
    expect(combo?.isComplete).toBe(false);
    expect(combo?.missingCards).toEqual(['Doomsday']);
  });
});

// E1135: the list the grade and the report read holds every page combo the final
// deck holds whole, whichever passes ran.
describe('finalComboList', () => {
  const combo = (comboId: string, names: string[], deckCount = 100): EDHRECCombo =>
    ({
      ...{ comboId, cards: names.map((name) => ({ name, id: name })), results: ['Win'] },
      ...{ deckCount, rank: 1, bracket: 3, bracketTag: null, prereqCount: 0 },
      ...{ cardCount: names.length, href: null },
    }) as EDHRECCombo;
  const deckOf = (names: string[], combos: EDHRECCombo[]) => {
    const state = makeState(names.map(scryfallCard));
    state.combos = combos;
    return state;
  };
  const ids = (list: ReturnType<typeof finalComboList>) => (list ?? []).map((d) => d.comboId);

  it('joins a page combo the deck holds whole that the list lacks, as detection lists it', () => {
    // Three pieces short at detection, so no refresh kept it; later picks completed it.
    const state = deckOf(['A', 'B', 'C'], [combo('abc', ['A', 'B', 'C'])]);
    const list = finalComboList(undefined, state);
    expect(list).toEqual([
      {
        comboId: 'abc',
        cards: ['A', 'B', 'C'],
        results: ['Win'],
        isComplete: true,
        missingCards: [],
        deckCount: 100,
        bracket: 3,
        bracketTag: null,
        spellbookBracket: null,
        cardCount: 3,
      },
    ]);
  });

  it('reads the same for the same deck, whatever list it is handed', () => {
    const combos = [combo('ab', ['A', 'B']), combo('cd', ['C', 'D'])];
    const state = deckOf(['A', 'B', 'C', 'D'], combos);
    const detected = detectCombosPhase(state);
    expect(ids(finalComboList(detected, state)).sort()).toEqual(['ab', 'cd']);
    expect(ids(finalComboList(undefined, state)).sort()).toEqual(['ab', 'cd']);
    expect(ids(finalComboList(detected?.slice(0, 1), state)).sort()).toEqual(['ab', 'cd']);
  });

  it('lists a card set once: the listing already there, else the most-played', () => {
    const state = deckOf(
      ['A', 'B'],
      [
        combo('ab-10', ['A', 'B'], 10),
        combo('ab-90', ['B', 'A'], 90),
        combo('ab-50', ['A', 'B'], 50),
      ]
    );
    expect(ids(finalComboList(undefined, state))).toEqual(['ab-90']);
    const listed = detectCombosPhase(deckOf(['A', 'B'], [combo('ab-10', ['A', 'B'], 10)]));
    expect(ids(finalComboList(listed, state))).toEqual(['ab-10']);
  });

  it('never joins a combo with a banned piece, one the deck does not hold whole, or a near-miss twice', () => {
    const state = deckOf(
      ['A', 'B', 'C'],
      [combo('ab', ['A', 'B']), combo('cx', ['C', 'X']), combo('ay', ['A', 'Y'])]
    );
    state.bannedCards.add('B');
    const nearMiss = detectCombosPhase(deckOf(['A'], [combo('ay', ['A', 'Y'])]));
    expect(ids(finalComboList(nearMiss, state))).toEqual(['ay']);
    expect(finalComboList(nearMiss, state)?.[0].isComplete).toBe(false);
  });

  it('refreshes the list first: a cut piece reads missing', () => {
    const state = deckOf(['A', 'B'], [combo('ab', ['A', 'B'])]);
    const detected = detectCombosPhase(state);
    state.categories.synergy = state.categories.synergy.filter((c) => c.name !== 'B');
    expect(finalComboList(detected, state)?.[0]).toMatchObject({
      comboId: 'ab',
      isComplete: false,
      missingCards: ['B'],
    });
  });
});
