// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pending } from '@/test/pending';
import { BRACKET_SCHEME } from '@spellcontrol/deck-metrics';
import { renderHook, act } from '@testing-library/react';
import type { Deck } from '@/store/decks';
import type { ComboMatchResponse } from '@/types/combos';

vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', () => ({
  analyzeCommanderDeck: vi.fn(),
  detectCombosForAnalysis: vi.fn(async () => []),
}));

vi.mock('./deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(),
  writeCachedAnalysis: vi.fn(),
}));

import {
  analyzeCommanderDeck,
  detectCombosForAnalysis,
} from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { readCachedAnalysis, writeCachedAnalysis } from './deck-analysis-cache';
import { useCommanderBracketAnalysis } from './use-commander-bracket-analysis';

const RESULT = {
  deckGrade: { letter: 'B', headline: 'solid' },
  bracketEstimation: { bracket: 3 } as never,
  roleTargets: { ramp: 10, removal: 8, boardwipe: 3, cardDraw: 10 },
  gapAnalysis: [{ name: 'Rhystic Study', inclusion: 60, synergy: 0.2 } as never],
  cardInclusionMap: { 'Sol Ring': 90, 'Goblin Matron': 45 },
};

function makeDeck(over: Partial<Deck> = {}): Deck {
  return {
    id: 'd1',
    source: 'manual',
    commander: { name: 'Krenko, Mob Boss' },
    partnerCommander: null,
    cards: [{ card: { name: 'Sol Ring' } }, { card: { name: 'Goblin Matron' } }],
    ...over,
  } as unknown as Deck;
}

// Mirrors buildSignature() in the hook — keep the leading version token in sync
// with ANALYSIS_ENGINE_VERSION there.
function sig(
  deck: Deck,
  combo: ComboMatchResponse | null = null,
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null
): string {
  return [
    'v33-spellbook-brackets',
    deck.commander?.name ?? '',
    deck.partnerCommander?.name ?? '',
    deck.cards
      .map((c) => c.card.name)
      .sort()
      .join(','),
    // '?' = the combo match hadn't answered, which is not "no combos".
    combo
      ? combo.inDeck
          .map(({ combo: c }) => `${c.id}:${c.spellbookBracket ?? ''}:${c.bracketTag ?? ''}`)
          .sort()
          .join(',')
      : '?',
    String(bracketOverride ?? ''),
  ].join('|');
}

function args(over: Partial<Parameters<typeof useCommanderBracketAnalysis>[0]> = {}) {
  return {
    deck: makeDeck(),
    comboData: null,
    combosLoading: false,
    formatMainboardSize: 99,
    mainboardTarget: 99,
    hasCommander: true,
    colorIdentity: ['R'],
    updateDeck: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(readCachedAnalysis).mockReset().mockResolvedValue(null);
  vi.mocked(writeCachedAnalysis).mockReset();
  vi.mocked(analyzeCommanderDeck).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCommanderBracketAnalysis — disabled cases', () => {
  it.each([
    ['no commander', { deck: makeDeck({ commander: null }) }],
    ['format has no commander', { hasCommander: false }],
    ['no mainboard size', { formatMainboardSize: undefined }],
    ['null deck', { deck: null }],
  ])('does nothing for %s', async (_label, over) => {
    const a = args(over as never);
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
    expect(a.updateDeck).not.toHaveBeenCalled();
  });
});

describe('useCommanderBracketAnalysis — active', () => {
  it('runs for generated decks too (no longer manual-only)', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args({ deck: makeDeck({ source: 'generated' }) });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(a.deck as Deck) }),
      true // silent: derived analysis must not bump updatedAt
    );
  });

  it('grades against the format size and reads "full" against the mainboard target', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args({ formatMainboardSize: 99, mainboardTarget: 98 });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledWith(
      expect.objectContaining({ deckSize: 99, mainboardTarget: 98 })
    );
  });

  it('debounces, analyzes, and persists grade/bracket with a signature', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args();
    renderHook(() => useCommanderBracketAnalysis(a));

    expect(analyzeCommanderDeck).not.toHaveBeenCalled(); // debounced
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({
        deckGrade: RESULT.deckGrade,
        // Persisted with the scheme it was computed under (E1153).
        bracketEstimation: { ...(RESULT.bracketEstimation as object), scheme: BRACKET_SCHEME },
        roleTargets: RESULT.roleTargets,
        gapAnalysis: RESULT.gapAnalysis,
        cardInclusionMap: RESULT.cardInclusionMap,
        // bracketFit defaults to null when the analysis didn't produce a plan
        // (no target set); recovered alongside win-condition detection.
        bracketFit: null,
        gradeBracketSignature: sig(a.deck as Deck),
      }),
      true // silent: derived analysis must not bump updatedAt
    );
  });

  it.each([
    ['the built-for bracket when there is no override', { targetBracket: 2 }, undefined, 2],
    // E1153: 3, not 4: an unstamped (legacy) stated 4 reads 5 since the flip,
    // which bracket-scheme.test.ts covers; this case is about precedence.
    ['the override over the built-for bracket', { targetBracket: 2 }, 3, 3],
    ['no target when built for "all"', { targetBracket: 'all' }, undefined, undefined],
  ])('aims the plan at %s', async (_label, gc, override, expected) => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const deck = makeDeck({ source: 'generated', generationContext: gc as never });
    const a = args({ deck, bracketOverride: override as never });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledWith(
      expect.objectContaining({ targetBracket: expected })
    );
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck, null, expected as never) }),
      true
    );
  });

  it('skips when the signature already matches what was persisted', async () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = sig(deck);
    const a = args({ deck });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
  });

  // A partner deck saved before its mainboard target was 98 kept deckFull=false
  // and the optimizer's extra add. It re-analyzes once; a single-commander deck
  // (target == format size) keeps its exact signature, so nothing else does.
  it('re-analyzes a saved partner deck once under its 98 target, single decks never', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const single = makeDeck();
    single.gradeBracketSignature = sig(single);
    const { unmount } = renderHook(() =>
      useCommanderBracketAnalysis(
        args({ deck: single, formatMainboardSize: 99, mainboardTarget: 99 })
      )
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
    unmount();

    const saved = makeDeck({ partnerCommander: { name: 'Tymna the Weaver' } as never });
    saved.gradeBracketSignature = sig(saved);
    const a = args({ deck: saved, formatMainboardSize: 99, mainboardTarget: 98 });
    const { rerender } = renderHook((p) => useCommanderBracketAnalysis(p), { initialProps: a });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    const next = sig(saved).replace(/^v33-spellbook-brackets\|/, 'v33-spellbook-brackets~98|');
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: next }),
      true
    );

    rerender({ ...a, deck: { ...saved, gradeBracketSignature: next } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
  });

  // The ingest re-rates combos under the same ids: a saved estimate must follow.
  it.each([
    ['its number', { spellbookBracket: 4 }],
    ['its tag', { bracketTag: 'E' }],
  ])('recomputes a saved estimate when a combo changes %s', async (_label, rating) => {
    const rated = (extra: object) =>
      ({
        inDeck: [{ combo: { id: 'cx', ...extra } }],
        oneAway: [],
        almostInCollection: [],
      }) as never;
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = sig(deck, rated({}));
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args({ deck, comboData: rated(rating) });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck, rated(rating)) }),
      true
    );
  });

  it('includes partner + combo ids in the signature and still runs', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const combo = {
      inDeck: [{ combo: { id: 'cx' } }],
      oneAway: [],
      almostInCollection: [],
    } as unknown as ComboMatchResponse;
    const deck = makeDeck({ partnerCommander: { name: 'Tymna' } as never });
    const a = args({ deck, comboData: combo });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck, combo) }),
      true // silent: derived analysis must not bump updatedAt
    );
  });

  it('resolves combo templates against the commanders as well as the 99', async () => {
    // A template the commander meets is met: the Combos panel counts the
    // command zone, so the bracket has to as well.
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const combo = {
      inDeck: [{ combo: { id: 'cx' } }],
      oneAway: [],
      almostInCollection: [],
    } as unknown as ComboMatchResponse;
    const deck = makeDeck({ partnerCommander: { name: 'Tymna' } as never });
    renderHook(() => useCommanderBracketAnalysis(args({ deck, comboData: combo })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    const names = vi.mocked(detectCombosForAnalysis).mock.calls[0][1].map((c) => c.name);
    expect(names).toEqual(['Krenko, Mob Boss', 'Tymna', 'Sol Ring', 'Goblin Matron']);
  });

  it('does not persist (and will not retry on its own) when analysis returns null', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(null);
    const a = args();
    const { rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).not.toHaveBeenCalled();

    // Same signature again → guarded by the failed-signature state.
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).not.toHaveBeenCalled();
  });

  it('swallows analysis errors without persisting', async () => {
    vi.mocked(analyzeCommanderDeck).mockRejectedValue(new Error('edhrec down'));
    const a = args();
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).not.toHaveBeenCalled();
  });
});

// ── E162: root cause + status/retry surface ─────────────────────────────────
//
// Root cause of the "permanent skeleton": `analyzeCommanderDeck` resolves to
// `null` (EDHREC unreachable, commander not found/indexed) rather than
// throwing — its own try/catch swallows every failure. Before E162 the hook
// only tracked that in a ref with no reactive signal, so `gradeBracketSignature`
// never got set AND nothing ever told the UI the attempt had failed: the caller
// had no way to distinguish "still working" from "gave up", so every consumer
// deriving its render off `!deck.gradeBracketSignature` skeletoned forever.
describe('useCommanderBracketAnalysis — status/retry (E162)', () => {
  it('reports pending while enabled with no persisted signature and no failure yet', () => {
    const a = args();
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    expect(result.current.status).toBe('pending');
  });

  it('reports ready when the format/deck has no commander analysis to run', () => {
    const a = args({ hasCommander: false });
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    expect(result.current.status).toBe('ready');
  });

  it('reports ready once a signature has ever persisted, even off-signature', () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = sig(deck);
    const a = args({ deck });
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    expect(result.current.status).toBe('ready');
  });

  it('flips to error status when analysis resolves null (the reproduced root cause)', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(null);
    const a = args();
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    expect(result.current.status).toBe('pending');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.status).toBe('error');
    expect(a.updateDeck).not.toHaveBeenCalled();
  });

  it('flips to error status when analysis rejects', async () => {
    vi.mocked(analyzeCommanderDeck).mockRejectedValue(new Error('edhrec down'));
    const a = args();
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.status).toBe('error');
  });

  it('flips to error status when the analysis stalls past the timeout ceiling', async () => {
    // A promise that never settles — simulates a hung fetch (no
    // AbortController/timeout on the EDHREC client's own fetch call).
    vi.mocked(analyzeCommanderDeck).mockReturnValue(pending(null));
    const a = args();
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      // 500ms debounce + 20s stall ceiling.
      await vi.advanceTimersByTimeAsync(500 + 20_000);
    });
    expect(result.current.status).toBe('error');
    expect(a.updateDeck).not.toHaveBeenCalled();
  });

  it('retry() clears the failure and re-runs the analysis for the same signature', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(null);
    const a = args();
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.status).toBe('error');
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);

    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(RESULT as never);
    act(() => {
      result.current.retry();
    });
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(2);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(a.deck as Deck) }),
      true
    );
    // updateDeck is a mock here (no real store behind it), so the hook's own
    // `persistedSignature` input never moves — mirror what the real store
    // subscription would do (stamp the signature back onto the deck record)
    // to exercise the 'ready' transition the same way a live consumer sees it.
    (a.deck as Deck).gradeBracketSignature = sig(a.deck as Deck);
    rerender();
    expect(result.current.status).toBe('ready');
  });
});

// The Power tab read Bracket 3, then jumped to 4 once combos loaded. `comboData`
// is null both while the match is in flight and when nothing matched, so the
// analysis ran on "no combos", persisted the lower bracket over a correct one,
// and recomputed when combos landed. It now waits for the match to settle.
describe('useCommanderBracketAnalysis — waits for the combo match', () => {
  const combo = {
    inDeck: [{ combo: { id: 'cx' } }],
    oneAway: [],
    almostInCollection: [],
  } as unknown as ComboMatchResponse;

  it('does not analyze or persist while combos are loading, then runs once with them', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const deck = makeDeck();
    let a = args({ deck, combosLoading: true });
    const { rerender, result } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
    expect(a.updateDeck).not.toHaveBeenCalled();
    expect(result.current.status).toBe('pending');

    a = { ...a, comboData: combo, combosLoading: false };
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck, combo) }),
      true
    );
  });

  it('a persisted estimate survives a revisit: no combo-less recompute while loading', async () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = sig(deck, combo);
    let a = args({ deck, combosLoading: true });
    const { rerender, result } = renderHook(() => useCommanderBracketAnalysis(a));
    // Well past the wait cap: an existing estimate is never traded for a floor.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(result.current.missesCombos).toBe(false);
    a = { ...a, comboData: combo, combosLoading: false };
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
    expect(a.updateDeck).not.toHaveBeenCalled();
  });

  it('a failed match settles and the analysis runs without combos', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args({ comboData: null, combosLoading: false });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
  });
});

describe('useCommanderBracketAnalysis — a slow combo match on a first estimate', () => {
  it('stops waiting after the cap and marks the estimate as missing combos', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const deck = makeDeck();
    const a = args({ deck, combosLoading: true });
    const { rerender, result } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000); // the cap
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500); // the debounce
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck, null) }),
      true
    );

    // The store stamps the signature back; the hook reads the estimate as a floor.
    (deck as Deck).gradeBracketSignature = sig(deck, null);
    rerender();
    expect(result.current.missesCombos).toBe(true);
  });

  it('an estimate that saw the combo match is not a floor, even with no combos', () => {
    const deck = makeDeck();
    const none = {
      inDeck: [],
      oneAway: [],
      almostInCollection: [],
    } as unknown as ComboMatchResponse;
    (deck as Deck).gradeBracketSignature = sig(deck, none);
    const { result } = renderHook(() =>
      useCommanderBracketAnalysis(args({ deck, comboData: none }))
    );
    expect(result.current.missesCombos).toBe(false);
  });
});

// ── Defect 2: EDHREC unreachable no longer blanks the analysis ─────────────
//
// `analyzeCommanderDeck` now resolves to a real (partial) result — with
// `edhrecMissing: true` — instead of null when only EDHREC couldn't be
// reached. The hook must: persist it (so the Power tab shows a real bracket,
// `status` stays 'ready'), mark it distinguishably so a later FULL result for
// the exact same deck isn't mistaken for "already done", and retry EDHREC on
// the next mount without looping within the current one.
const EDHREC_MISSING_SUFFIX = '#edhrec-missing';
const PARTIAL_RESULT = {
  bracketEstimation: { bracket: 3 } as never,
  winConditions: { primary: null, secondary: [], noClearWinCondition: true } as never,
  bracketFit: null,
  edhrecMissing: 'unreachable',
};

describe('useCommanderBracketAnalysis — EDHREC-missing (partial) results', () => {
  it('persists a suffixed signature and exposes edhrecMissing, with status ready', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(PARTIAL_RESULT as never);
    const deck = makeDeck();
    const a = args({ deck });
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({
        // Persisted with the scheme it was computed under (E1153).
        bracketEstimation: {
          ...(PARTIAL_RESULT.bracketEstimation as object),
          scheme: BRACKET_SCHEME,
        },
        gradeBracketSignature: `${sig(deck)}${EDHREC_MISSING_SUFFIX}`,
      }),
      true
    );

    // Mirror what the real store does: stamp the signature back onto the deck.
    (deck as Deck).gradeBracketSignature = `${sig(deck)}${EDHREC_MISSING_SUFFIX}`;
    rerender();
    expect(result.current.status).toBe('ready');
    expect(result.current.edhrecMissing).toBe('unreachable');
  });

  it('does not refetch again within the same mount once a partial result has landed', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(PARTIAL_RESULT as never);
    const deck = makeDeck();
    let a = args({ deck });
    const { rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    (deck as Deck).gradeBracketSignature = `${sig(deck)}${EDHREC_MISSING_SUFFIX}`;

    // An unrelated dependency changing (e.g. the combo match settling) must
    // not re-fire EDHREC — the plain `signature` still doesn't equal the
    // suffixed persisted one, so only the local "attempted this mount" guard
    // stops a refetch loop.
    a = { ...a, combosLoading: false };
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
  });

  it('retry() re-attempts EDHREC within the same mount', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(PARTIAL_RESULT as never);
    const deck = makeDeck();
    const a = args({ deck });
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    (deck as Deck).gradeBracketSignature = `${sig(deck)}${EDHREC_MISSING_SUFFIX}`;
    rerender();

    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(RESULT as never);
    act(() => result.current.retry());
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(2);
    // The retry succeeded fully this time — no suffix, no longer edhrecMissing.
    expect(a.updateDeck).toHaveBeenLastCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck) }),
      true
    );
  });

  it('a fresh mount retries EDHREC even though the persisted signature already reflects a partial result', async () => {
    const deck = makeDeck();
    // Simulate a partial result persisted in an EARLIER session/mount.
    (deck as Deck).gradeBracketSignature = `${sig(deck)}${EDHREC_MISSING_SUFFIX}`;
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);

    const a = args({ deck });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // A brand-new mount's `edhrecMissingAttempted` starts null, so the guard
    // that blocked further attempts within the PREVIOUS mount doesn't apply
    // here — EDHREC gets a genuine retry, and this time it succeeds.
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: sig(deck) }),
      true
    );
  });
});

// Sync never stores analysis on the device, so every page load read
// "Estimating bracket…" for the combo match + analysis (~3 s warm, measured on
// production). The last result now lives in a device-local cache.
describe('useCommanderBracketAnalysis — device cache of the last result', () => {
  const combo = {
    inDeck: [{ combo: { id: 'cx' } }],
    oneAway: [],
    almostInCollection: [],
  } as unknown as ComboMatchResponse;

  it('caches exactly what it persisted', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const a = args({ comboData: combo });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    const persisted = vi.mocked(a.updateDeck).mock.calls.at(-1)![1];
    expect(writeCachedAnalysis).toHaveBeenCalledWith('d1', persisted);
    expect(persisted).toEqual(
      expect.objectContaining({ gradeBracketSignature: sig(a.deck as Deck, combo) })
    );
  });

  it('restores the cached result when the deck opens with none in memory', async () => {
    const deck = makeDeck();
    const cached = { bracketEstimation: { bracket: 4 }, gradeBracketSignature: sig(deck, combo) };
    vi.mocked(readCachedAnalysis).mockResolvedValue(cached as never);
    const a = args({ deck, combosLoading: true });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(readCachedAnalysis).toHaveBeenCalledWith('d1');
    expect(a.updateDeck).toHaveBeenCalledWith('d1', cached, true);
  });

  it('does not recompute when the restored result already matches the deck', async () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = sig(deck, combo); // what the restore stamps
    const a = args({ deck, comboData: combo });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(readCachedAnalysis).not.toHaveBeenCalled(); // already has one in memory
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
  });

  it('never lets a slow cache read overwrite a fresher analysis', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    let resolveRead!: (v: unknown) => void;
    vi.mocked(readCachedAnalysis).mockReturnValue(
      new Promise((r) => {
        resolveRead = r;
      }) as never
    );
    const deck = makeDeck();
    let a = args({ deck, comboData: combo });
    const { rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).toHaveBeenCalledTimes(1); // the fresh analysis
    // The store stamps it back onto the deck before the stale read resolves.
    a = { ...a, deck: { ...deck, gradeBracketSignature: sig(deck, combo) } as Deck };
    rerender();
    await act(async () => {
      resolveRead({ bracketEstimation: { bracket: 2 }, gradeBracketSignature: 'old' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(a.updateDeck).toHaveBeenCalledTimes(1);
  });
});

// E465: a deck's format can change after it's made. The analysis sizes the
// deck from its format, and the switch clears the persisted result, so the
// signature and an in-flight result must both respect the format.
describe('useCommanderBracketAnalysis — after a format switch', () => {
  it('recomputes a Brawl deck whose result was analyzed as Commander', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(RESULT as never);
    const commanderDeck = makeDeck({ format: 'commander' });
    // What the device cache restores after a switch made on another device:
    // the Commander-era result, stamped with the Commander-era signature.
    const deck = makeDeck({ format: 'brawl', gradeBracketSignature: sig(commanderDeck) });
    const a = args({ deck, formatMainboardSize: 59, mainboardTarget: 59 });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledWith(expect.objectContaining({ deckSize: 59 }));
    const persisted = vi.mocked(a.updateDeck).mock.calls.at(-1)![1];
    expect(persisted.gradeBracketSignature).not.toBe(sig(commanderDeck));
  });

  it('keeps a Commander deck on the signature it already has', async () => {
    const deck = makeDeck({ format: 'commander' });
    (deck as Deck).gradeBracketSignature = sig(deck);
    const a = args({ deck });
    renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
  });

  it('drops a result that lands after the deck moved to a format without a commander', async () => {
    let finish!: (v: unknown) => void;
    vi.mocked(analyzeCommanderDeck).mockReturnValue(
      new Promise((r) => {
        finish = r;
      }) as never
    );
    let a = args();
    const { rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    // Switched to Modern while the analysis was still running.
    a = { ...a, hasCommander: false, deck: makeDeck({ format: 'modern', commander: null }) };
    rerender();
    await act(async () => {
      finish(RESULT);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(a.updateDeck).not.toHaveBeenCalled();
  });
});

// E1174: the reason rides on the persisted signature, and a re-fetch of a
// missing page reads `loading`, never the stale reason.
describe('useCommanderBracketAnalysis — why EDHREC is missing (E1174)', () => {
  const partial = (edhrecMissing: string) => ({ ...PARTIAL_RESULT, edhrecMissing });

  it.each([
    ['no-page', '#edhrec-no-page'],
    ['offline', '#edhrec-offline'],
    ['unreachable', '#edhrec-missing'],
  ])('persists a %s result under its own suffix and reads it back', async (reason, suffix) => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(partial(reason) as never);
    const deck = makeDeck();
    const a = args({ deck });
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(a));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a.updateDeck).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ gradeBracketSignature: `${sig(deck)}${suffix}` }),
      true
    );
    (deck as Deck).gradeBracketSignature = `${sig(deck)}${suffix}`;
    rerender();
    expect(result.current.edhrecMissing).toBe(reason);
  });

  it('reads loading, not the saved reason, while a visit re-fetches a missing page', async () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = `${sig(deck)}#edhrec-no-page`;
    vi.mocked(analyzeCommanderDeck).mockReturnValue(pending());
    const { result } = renderHook(() => useCommanderBracketAnalysis(args({ deck })));
    // Before the debounce and while the fetch is in flight.
    expect(result.current.edhrecMissing).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(result.current.edhrecMissing).toBe('loading');
  });

  it('reads the saved reason again once the re-fetch fails outright', async () => {
    const deck = makeDeck();
    (deck as Deck).gradeBracketSignature = `${sig(deck)}#edhrec-missing`;
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(null);
    const { result } = renderHook(() => useCommanderBracketAnalysis(args({ deck })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    // A deck saved before the reasons were told apart reads as unreachable.
    expect(result.current.edhrecMissing).toBe('unreachable');
  });

  it('reads loading while retry() runs, then the new answer', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(partial('unreachable') as never);
    const deck = makeDeck();
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(args({ deck })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    (deck as Deck).gradeBracketSignature = `${sig(deck)}#edhrec-missing`;
    rerender();
    expect(result.current.edhrecMissing).toBe('unreachable');

    let settle!: (v: unknown) => void;
    vi.mocked(analyzeCommanderDeck).mockReturnValueOnce(
      new Promise((r) => {
        settle = r;
      }) as never
    );
    act(() => result.current.retry());
    expect(result.current.edhrecMissing).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.edhrecMissing).toBe('loading');
    await act(async () => {
      settle(partial('no-page'));
      await vi.advanceTimersByTimeAsync(0);
    });
    (deck as Deck).gradeBracketSignature = `${sig(deck)}#edhrec-no-page`;
    rerender();
    expect(result.current.edhrecMissing).toBe('no-page');
  });

  it('fetches again when the browser comes back online after an offline result', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(partial('offline') as never);
    const deck = makeDeck();
    const { result, rerender } = renderHook(() => useCommanderBracketAnalysis(args({ deck })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    (deck as Deck).gradeBracketSignature = `${sig(deck)}#edhrec-offline`;
    rerender();
    expect(result.current.edhrecMissing).toBe('offline');

    vi.mocked(analyzeCommanderDeck).mockResolvedValueOnce(RESULT as never);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.edhrecMissing).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(2);
  });
});

// E1229: a cap or budget set, changed or removed recomputes the list with no card changing.
describe('useCommanderBracketAnalysis — money settings', () => {
  const withMoney = (customization: Record<string, unknown>) =>
    makeDeck({
      gradeBracketSignature: sig(makeDeck()),
      generationContext: { customization } as never,
    });

  it.each<[string, { currency?: string; maxCardPrice?: number; deckBudget?: number }]>([
    ['a price cap', { maxCardPrice: 5 }],
    ['a budget', { deckBudget: 100 }],
    ['a euro deck', { currency: 'EUR' }],
  ])('runs again for %s', async (_, customization) => {
    vi.mocked(analyzeCommanderDeck).mockReturnValue(pending());
    renderHook(() => useCommanderBracketAnalysis(args({ deck: withMoney(customization) })));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(analyzeCommanderDeck).toHaveBeenCalledTimes(1);
    expect(vi.mocked(analyzeCommanderDeck).mock.calls[0]![0].currency).toBe(
      customization.currency ?? 'USD'
    );
  });

  it('leaves a dollar deck with neither as it was', async () => {
    renderHook(() => useCommanderBracketAnalysis(args({ deck: withMoney({ currency: 'USD' }) })));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(analyzeCommanderDeck).not.toHaveBeenCalled();
  });
});

describe('a saved result and newer combo data', () => {
  const answer = (...ids: string[]) =>
    ({
      inDeck: ids.map((id) => ({ combo: { id, cards: [] } })),
      oneAway: [],
      almostInCollection: [],
    }) as unknown as ComboMatchResponse;

  it('is not passed off as current while the re-run is out, or after it fails', async () => {
    vi.mocked(analyzeCommanderDeck).mockResolvedValue(null as never);
    const saved = makeDeck({
      gradeBracketSignature: sig(makeDeck(), answer('removed-since')),
    });
    const a = args({ deck: saved, comboData: answer() });
    const { result } = renderHook(() => useCommanderBracketAnalysis(a));
    expect(result.current.combosStale).toBe(true);
    expect(result.current.status).toBe('pending');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(result.current.combosStale).toBe(true);
    expect(result.current.status).toBe('error');
  });
});
