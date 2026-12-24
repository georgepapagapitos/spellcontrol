// @vitest-environment happy-dom
//
// The Cuts lane's pairing hook (E540 S6): its states, and that a deck the
// objective cannot score falls back to today's rows instead of a blank lane.
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deck } from '@/store/decks';
import type { Change } from './deck-change';
import type { CutOutcome } from './coach-cut-swaps';
import { useCutSwaps, type CutSwapEnv, type CutSwapSources } from './use-cut-swaps';

const facts = vi.hoisted(() => ({ hang: false }));
vi.mock('@/deck-builder/services/cardFacts', async (importOriginal) => {
  const { pending } = await import('@/test/pending');
  return {
    ...(await importOriginal<typeof import('@/deck-builder/services/cardFacts')>()),
    loadCardFacts: () => (facts.hang ? pending(false) : Promise.resolve(false)),
  };
});
const loadCoachObjective = vi.fn();
vi.mock('./coach-objective', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./coach-objective')>()),
  loadCoachObjective: (...a: unknown[]) => loadCoachObjective(...a),
}));
const pairCuts = vi.fn();
vi.mock('./coach-cut-swaps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./coach-cut-swaps')>()),
  pairCuts: (...a: unknown[]) => pairCuts(...a),
}));
const getCardsByNames = vi.fn(async (_names: string[]) => new Map<string, unknown>());
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCachedCard: () => undefined,
  getCardsByNames: (n: string[]) => getCardsByNames(n),
  getGameChangerNames: async () => new Set<string>(),
  getGameChangerNamesNow: () => new Set<string>(),
}));

const cut = (name: string): Change => ({
  id: `upgrade:cut:${name}`,
  type: 'cut',
  lane: 'upgrade',
  name,
});
const deck = (names: string[]) =>
  ({
    format: 'commander',
    commander: { name: 'Meren of Clan Nel Toth' },
    partnerCommander: null,
    cards: names.map((n, i) => ({ slotId: String(i), card: { name: n } })),
    roleTargets: { ramp: 10 },
    bracketOverride: null,
  }) as unknown as Deck;
const sources = (names: string[]): CutSwapSources => ({
  deck: deck(names),
  combos: null,
  owned: [],
});
const env: CutSwapEnv = { resolveOwnership: () => undefined };

beforeEach(() => {
  loadCoachObjective.mockReset();
  pairCuts.mockReset();
  getCardsByNames.mockReset();
  getCardsByNames.mockImplementation(async () => new Map<string, unknown>());
});

describe('useCutSwaps', () => {
  it('is idle with no cuts or no deck to read', () => {
    const none = renderHook(() => useCutSwaps([], sources(['A']), env));
    expect(none.result.current.state).toEqual({ status: 'idle' });
    const noDeck = renderHook(() => useCutSwaps([cut('A')], undefined, env));
    expect(noDeck.result.current.state).toEqual({ status: 'idle' });
    expect(loadCoachObjective).not.toHaveBeenCalled();
  });

  it('waits for the deck’s combos instead of pairing twice', async () => {
    loadCoachObjective.mockResolvedValue({ ok: false, reason: 'no-page' });
    const { result, rerender } = renderHook(
      ({ hold }) => useCutSwaps([cut('A')], sources(['A']), env, hold),
      { initialProps: { hold: true } }
    );
    // Still loading (the lane shows its skeleton), and nothing has run yet.
    expect(result.current.state).toEqual({ status: 'loading' });
    expect(loadCoachObjective).not.toHaveBeenCalled();
    rerender({ hold: false });
    await waitFor(() => expect(result.current.state.status).toBe('fallback'));
    expect(loadCoachObjective).toHaveBeenCalledTimes(1);
  });

  it('gives up on slow combos at the budget and keeps today’s rows', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useCutSwaps([cut('A')], sources(['A']), env, true));
      expect(result.current.state).toEqual({ status: 'loading' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4001);
      });
      expect(result.current.state).toEqual({ status: 'fallback', reason: 'combos-slow' });
      expect(loadCoachObjective).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pairs the cuts on retry once the combos that missed the budget have landed (E628)', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ hold }) => useCutSwaps([cut('A')], sources(['A']), env, hold),
        { initialProps: { hold: true } }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4001);
      });
      expect(result.current.state).toEqual({ status: 'fallback', reason: 'combos-slow' });
      // The combos land late: the settled lane is not re-paired under the user.
      rerender({ hold: false });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(result.current.state).toEqual({ status: 'fallback', reason: 'combos-slow' });
      expect(loadCoachObjective).not.toHaveBeenCalled();
      // Retry shows the skeleton, then pairs.
      loadCoachObjective.mockResolvedValue({
        ok: true,
        ctx: { edhrec: new Map() },
        deck: { commanders: [], cards: [] },
        pageRows: 300,
      });
      const verdicts = new Map<string, CutOutcome>([
        ['upgrade:cut:A', { status: 'none', reason: 'x' }],
      ]);
      pairCuts.mockResolvedValue(verdicts);
      act(() => result.current.retry());
      expect(result.current.state).toEqual({ status: 'loading' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(result.current.state).toEqual({ status: 'ready', outcomes: verdicts });
    } finally {
      vi.useRealTimers();
    }
  });

  // E1039: on a cold load the candidate fetch waited behind the Scryfall limiter
  // (a minute under a 429) and the lane showed its skeleton the whole time.
  it('keeps today’s rows when the candidate cards miss the budget, and pairs on retry', async () => {
    vi.useFakeTimers();
    try {
      loadCoachObjective.mockResolvedValue({
        ok: true,
        ctx: { edhrec: new Map() },
        deck: { commanders: [], cards: [] },
        pageRows: 300,
      });
      const verdicts = new Map<string, CutOutcome>([
        ['upgrade:cut:A', { status: 'none', reason: 'x' }],
      ]);
      pairCuts.mockResolvedValue(verdicts);
      getCardsByNames.mockImplementationOnce(
        () => new Promise((done) => setTimeout(() => done(new Map()), 60_000))
      );
      const src = sources(['A']);
      src.deck.gapAnalysis = [{ name: 'Grave Pact' }] as unknown as typeof src.deck.gapAnalysis;
      const { result } = renderHook(() => useCutSwaps([cut('A')], src, env));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4001);
      });
      expect(result.current.state).toEqual({ status: 'fallback', reason: 'cards-slow' });
      expect(pairCuts).not.toHaveBeenCalled();
      act(() => result.current.retry());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(result.current.state).toEqual({ status: 'ready', outcomes: verdicts });
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads, then reports the verdicts per cut', async () => {
    loadCoachObjective.mockResolvedValue({
      ok: true,
      ctx: { edhrec: new Map() },
      deck: { commanders: [], cards: [] },
      pageRows: 300,
    });
    const verdicts = new Map<string, CutOutcome>([
      ['upgrade:cut:A', { status: 'none', reason: 'x' }],
    ]);
    pairCuts.mockResolvedValue(verdicts);
    const { result } = renderHook(() => useCutSwaps([cut('A')], sources(['A']), env));
    expect(result.current.state).toEqual({ status: 'loading' });
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    expect(result.current.state).toEqual({ status: 'ready', outcomes: verdicts });
    // The pairing runs under the app's 4 s budget.
    expect(pairCuts.mock.calls[0][1].budgetMs).toBeLessThanOrEqual(4000);
  });

  it.each(['no-page', 'thin-page'] as const)(
    'falls back to today’s rows for a deck with a %s',
    async (reason) => {
      loadCoachObjective.mockResolvedValue({ ok: false, reason });
      const { result } = renderHook(() => useCutSwaps([cut('A')], sources(['A']), env));
      await waitFor(() => expect(result.current.state.status).toBe('fallback'));
      expect(result.current.state).toEqual({ status: 'fallback', reason });
      expect(pairCuts).not.toHaveBeenCalled();
    }
  );

  it('reports an error when the pairing throws, and retries on request', async () => {
    loadCoachObjective.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useCutSwaps([cut('A')], sources(['A']), env));
    await waitFor(() => expect(result.current.state.status).toBe('error'));
    loadCoachObjective.mockResolvedValue({ ok: false, reason: 'no-page' });
    result.current.retry();
    await waitFor(() => expect(result.current.state.status).toBe('fallback'));
  });

  it('keeps the last verdicts on screen while a changed deck is re-paired', async () => {
    loadCoachObjective.mockResolvedValue({
      ok: true,
      ctx: { edhrec: new Map() },
      deck: { commanders: [], cards: [] },
      pageRows: 300,
    });
    const first = new Map<string, CutOutcome>([['upgrade:cut:A', { status: 'none', reason: 'x' }]]);
    pairCuts.mockResolvedValueOnce(first);
    let release: (m: Map<string, CutOutcome>) => void = () => {};
    pairCuts.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const { result, rerender } = renderHook(
      ({ names }) => useCutSwaps([cut('A'), cut('B')], sources(names), env),
      { initialProps: { names: ['A', 'B'] } }
    );
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    rerender({ names: ['A', 'B', 'C'] });
    // The deck changed (an apply): the old verdicts stay, no skeleton flashes.
    expect(result.current.state).toEqual({ status: 'ready', outcomes: first });
    await waitFor(() => expect(pairCuts).toHaveBeenCalledTimes(2));
    release(new Map());
    await waitFor(() => expect(result.current.state).toEqual({ status: 'ready', outcomes: first }));
  });

  it('looks for buys among the cards the player does not own, after the owned pairing', async () => {
    loadCoachObjective.mockResolvedValue({
      ok: true,
      ctx: { edhrec: new Map(), colorIdentity: [] },
      deck: { commanders: [], cards: [] },
      pageRows: 300,
    });
    getCardsByNames.mockImplementation(
      async (names: string[]) => new Map(names.map((n) => [n, { name: n }]))
    );
    const swap = (inName: string): CutOutcome => ({
      status: 'swap',
      delta: 4,
      onPage: true,
      terms: [],
      change: {
        id: 'upgrade:cut:A',
        type: 'swap',
        lane: 'upgrade',
        name: inName,
        inName: 'A',
        pairedCut: true,
      },
    });
    pairCuts
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map([['upgrade:cut:A', swap('Cultivate')]]));
    const src = sources(['A']);
    src.deck.gapAnalysis = [
      { name: 'Cultivate' },
      { name: 'Sol Ring' },
    ] as unknown as typeof src.deck.gapAnalysis;
    const owned = (n: string) => (n === 'Sol Ring' ? ('owned' as const) : ('unowned' as const));
    const { result } = renderHook(() => useCutSwaps([cut('A')], src, { resolveOwnership: owned }));
    await waitFor(() => expect(result.current.buys.status).toBe('ready'));
    // The second pass is offered only the card nobody owns.
    expect(pairCuts.mock.calls[1][1].candidates.map((c: { name: string }) => c.name)).toEqual([
      'Cultivate',
    ]);
    expect(result.current.buys).toEqual({
      status: 'ready',
      buys: [{ cutName: 'A', delta: 4, change: expect.objectContaining({ name: 'Cultivate' }) }],
    });
  });

  it('reports no buys when every candidate is owned', async () => {
    loadCoachObjective.mockResolvedValue({
      ok: true,
      ctx: { edhrec: new Map(), colorIdentity: [] },
      deck: { commanders: [], cards: [] },
      pageRows: 300,
    });
    getCardsByNames.mockImplementation(
      async (names: string[]) => new Map(names.map((n) => [n, { name: n }]))
    );
    pairCuts.mockResolvedValue(new Map());
    const src = sources(['A']);
    src.deck.gapAnalysis = [{ name: 'Sol Ring' }] as unknown as typeof src.deck.gapAnalysis;
    const { result } = renderHook(() =>
      useCutSwaps([cut('A')], src, { resolveOwnership: () => 'owned' })
    );
    await waitFor(() => expect(result.current.buys).toEqual({ status: 'ready', buys: [] }));
    expect(pairCuts).toHaveBeenCalledTimes(1);
  });
});

// The same cuts, paired before the deck's analysis landed, kept the unscored
// rows for good.
describe('useCutSwaps and the analysis it reads', () => {
  const verdicts = new Map<string, CutOutcome>([
    ['upgrade:cut:A', { status: 'none', reason: 'x' }],
  ]);
  const from = (analyzed: boolean): CutSwapSources => ({
    deck: {
      ...deck(['A']),
      roleTargets: analyzed ? { ramp: 10 } : undefined,
      gradeBracketSignature: analyzed ? 'v|Meren' : undefined,
    } as Deck,
    combos: null,
    owned: [],
  });
  beforeEach(() => {
    loadCoachObjective.mockImplementation(async (_d: Deck, e: { roleTargets?: object }) =>
      e.roleTargets
        ? { ok: true, ctx: { edhrec: new Map() }, deck: { commanders: [], cards: [] } }
        : { ok: false, reason: 'no-role-targets' }
    );
    pairCuts.mockResolvedValue(verdicts);
  });

  it('pairs the same on a cold open as on a warm one', async () => {
    const cold = renderHook(({ done }) => useCutSwaps([cut('A')], from(done), env), {
      initialProps: { done: false },
    });
    await waitFor(() => expect(cold.result.current.state.status).toBe('fallback'));
    cold.rerender({ done: true });
    await waitFor(() => expect(cold.result.current.state.status).toBe('ready'));
    const warm = renderHook(() => useCutSwaps([cut('A')], from(true), env));
    await waitFor(() => expect(warm.result.current.state.status).toBe('ready'));
    expect(cold.result.current.state).toEqual(warm.result.current.state);
  });

  it('does not pair twice when a hold comes and goes over the same analysis', async () => {
    const { result, rerender } = renderHook(
      ({ hold }) => useCutSwaps([cut('A')], from(true), env, hold),
      { initialProps: { hold: false } }
    );
    await waitFor(() => expect(result.current.buys.status).toBe('ready'));
    rerender({ hold: true });
    rerender({ hold: false });
    await act(async () => {});
    expect(loadCoachObjective).toHaveBeenCalledTimes(1);
  });
});

// A card facts file that never answered left the lane on "Analyzing your
// deck…" for good; waited for inside the pairing's own budget, it then turned
// paired cuts into "cards still loading".
describe('useCutSwaps with a card facts file that never answers', () => {
  it('pairs after a short wait, with the whole budget still to pair in', async () => {
    vi.useFakeTimers();
    facts.hang = true;
    loadCoachObjective.mockResolvedValue({
      ok: true,
      ctx: { edhrec: new Map() },
      deck: { commanders: [], cards: [] },
    });
    pairCuts.mockResolvedValue(new Map([['upgrade:cut:A', { status: 'none', reason: 'x' }]]));
    getCardsByNames.mockImplementationOnce(
      () => new Promise((done) => setTimeout(() => done(new Map()), 3_900))
    );
    const src = sources(['A']);
    src.deck.gapAnalysis = [{ name: 'Grave Pact' }] as unknown as typeof src.deck.gapAnalysis;
    const { result } = renderHook(() => useCutSwaps([cut('A')], src, env));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_300);
    });
    expect(result.current.state.status).toBe('ready');
    facts.hang = false;
    vi.useRealTimers();
  });
});
