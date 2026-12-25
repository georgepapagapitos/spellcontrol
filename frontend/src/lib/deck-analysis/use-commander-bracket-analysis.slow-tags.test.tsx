// @vitest-environment happy-dom
// E1218: the combo check waited on the oracle-tag snapshot with no limit. With
// that one request never answering, a deck with a bracket target read "Couldn't
// analyze this deck": no build health, nothing saved.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import type { Deck } from '@/store/decks';
import type { ComboMatch, ComboMatchResponse } from '@/types/combos';
import { pending } from '@/test/pending';

vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/deckBuilder/commanderDeckAnalysis')>()),
  analyzeCommanderDeck: vi.fn(async () => ({ bracketEstimation: { bracket: 3 } })),
}));
vi.mock('./deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(async () => null),
  writeCachedAnalysis: vi.fn(),
}));

import { analyzeCommanderDeck } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { useCommanderBracketAnalysis } from './use-commander-bracket-analysis';
import { signatureMissesCombos } from './bracket-signature';
import { retryCardTags } from '@/lib/cards/card-tags';

let arrive = () => {};
const snapshot = () =>
  new Response(
    JSON.stringify({
      tags: [{ s: 'sacrifice-outlet', l: 'Sacrifice outlet', d: '' }],
      cards: { Altar2: [0] },
    })
  );
beforeAll(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', () => {
    void pending(); // released after the test, so nothing outlives the file
    return new Promise<Response>((resolve) => (arrive = () => resolve(snapshot())));
  });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const combo = (id: string, query: string | null): ComboMatch =>
  ({
    combo: {
      id,
      cards: [{ cardName: 'Altar', oracleId: 'Altar', quantity: 1 }],
      produces: ['Infinite damage'],
      templates: query ? ['A sacrifice outlet'] : null,
      templateQueries: query ? [query] : null,
    },
    presentOracleIds: ['Altar'],
    missingOracleIds: [],
  }) as unknown as ComboMatch;

const COMBOS = {
  inDeck: [combo('1-2', null), combo('3-4--7', 'otag:sacrifice-outlet')],
  oneAway: [combo('5-6--7', 'otag:sacrifice-outlet')],
} as unknown as ComboMatchResponse;

const deck = {
  id: 'd1',
  source: 'manual',
  commander: { name: 'Boss' },
  partnerCommander: null,
  cards: [{ card: { name: 'Altar', type_line: 'Artifact' } }, { card: { name: 'Altar2' } }],
  bracketOverride: 3,
} as unknown as Deck;

async function wait(ms: number) {
  for (let t = 0; t < ms; t += 500) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
  }
}

describe('analysis with a tag snapshot that does not answer', () => {
  it('saves what it knows, says combos are unchecked, and runs again when it arrives', async () => {
    const { result } = renderHook(() => {
      const [d, setDeck] = useState(deck);
      const hook = useCommanderBracketAnalysis({
        deck: d,
        comboData: COMBOS,
        combosLoading: false,
        formatMainboardSize: 99,
        mainboardTarget: 99,
        hasCommander: true,
        colorIdentity: ['B'],
        bracketOverride: 3,
        updateDeck: (_id, updates) => setDeck((x) => ({ ...x, ...updates })),
      });
      return { deck: d, hook };
    });

    await wait(8_000); // past the bound, inside the 20 s analysis limit
    expect(result.current.hook.status).toBe('ready');
    expect(result.current.deck.gradeBracketSignature).toMatch(/#combos-unchecked$/);
    expect(signatureMissesCombos(result.current.deck.gradeBracketSignature)).toBe(true);
    expect(result.current.hook.missesCombos).toBe(true);
    const first = vi.mocked(analyzeCommanderDeck).mock.calls[0][0];
    // The combo that needs no tag counts; the others are left out.
    expect(first.detectedCombos?.map((c) => c.templatesSatisfied)).toEqual([true, false]);
    expect(first.oneAwayCombos).toEqual([]);

    await wait(60_000); // no loop while it is still out
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);

    // The Combos panel's Retry: the first request is still out and never answers,
    // so the retry must send its own and the analysis must follow that one.
    const hung = arrive;
    await act(async () => {
      void retryCardTags();
    });
    // A second request went out; without it, only the hung one could answer.
    expect(arrive).not.toBe(hung);
    arrive();
    await wait(3_000);
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(2);
    const second = vi.mocked(analyzeCommanderDeck).mock.calls[1][0];
    expect(second.detectedCombos?.map((c) => c.templatesSatisfied)).toEqual([true, true]);
    expect(result.current.deck.gradeBracketSignature).not.toMatch(/#/);
    expect(result.current.hook.missesCombos).toBe(false);
  });
});
