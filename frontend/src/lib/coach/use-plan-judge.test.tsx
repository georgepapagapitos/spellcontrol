// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deck } from '@/store/decks';
import type { CutSwapSources } from './objective-for-deck';

const loadSourcesObjective = vi.fn();
vi.mock('./objective-for-deck', () => ({
  loadSourcesObjective: (...args: unknown[]) => loadSourcesObjective(...args),
}));
vi.mock('@/deck-builder/services/scryfall/client', () => ({ getCachedCard: () => undefined }));
// The judge the full rules give: it refuses the sidegrade.
vi.mock('./plan-move-judge', () => ({
  createPlanJudge: (objective: { ok: boolean }) =>
    objective.ok
      ? {
          verdict: (add: { name: string }) =>
            add.name === 'Sidegrade'
              ? { status: 'refused', delta: 0, reason: 'gains nothing' }
              : { status: 'ok', delta: 1 },
        }
      : null,
}));

const { usePlanJudge } = await import('./use-plan-judge');
const { planUpgrades } = await import('./upgrade-plan');

const sources = (): CutSwapSources => ({
  deck: { id: 'd1', cards: [], bracketOverride: null } as unknown as Deck,
  combos: null,
  owned: [],
});

describe('usePlanJudge', () => {
  beforeEach(() => {
    loadSourcesObjective.mockReset();
  });

  it('builds nothing while the plan is closed', () => {
    const { result } = renderHook(() => usePlanJudge(sources(), false));
    expect(result.current).toEqual({ status: 'idle' });
    expect(loadSourcesObjective).not.toHaveBeenCalled();
  });

  it('falls back to the plan own rules when the deck has no sources', () => {
    const { result } = renderHook(() => usePlanJudge(undefined, true));
    expect(result.current).toMatchObject({ status: 'fallback' });
  });

  it('loads, then falls back with the reason when the deck cannot be scored', async () => {
    loadSourcesObjective.mockResolvedValue({ ok: false, reason: 'thin-page' });
    const { result } = renderHook(() => usePlanJudge(sources(), true));
    expect(result.current).toEqual({ status: 'loading' });
    await waitFor(() =>
      expect(result.current).toEqual({ status: 'fallback', reason: 'thin-page' })
    );
  });

  it('falls back when building the objective throws', async () => {
    loadSourcesObjective.mockImplementation(async () => {
      throw new Error('boom');
    });
    const { result } = renderHook(() => usePlanJudge(sources(), true));
    await waitFor(() => expect(result.current).toEqual({ status: 'fallback', reason: 'error' }));
  });

  it('waits while the deck combos are still loading', () => {
    const { result } = renderHook(() => usePlanJudge(sources(), true, true));
    expect(result.current).toEqual({ status: 'loading' });
    expect(loadSourcesObjective).not.toHaveBeenCalled();
  });
});

// The judge was built before the analysis landed, fell back to the plan's own
// looser rules, and was never built again: a first open of the plan offered
// more swaps than every later open of the same deck.
describe('usePlanJudge and the analysis it reads', () => {
  const bare = { id: 'd1', cards: [], bracketOverride: null };
  const analyzed = { ...bare, roleTargets: { ramp: 10 }, gradeBracketSignature: 'v|Boss' };
  const from = (deck: object): CutSwapSources => ({
    deck: deck as unknown as Deck,
    combos: null,
    owned: [],
  });

  beforeEach(() => {
    loadSourcesObjective.mockReset();
    loadSourcesObjective.mockImplementation(async (src: CutSwapSources) =>
      src.deck.roleTargets ? { ok: true } : { ok: false, reason: 'no-role-targets' }
    );
  });

  const swaps = (judge: ReturnType<typeof usePlanJudge>) =>
    planUpgrades(
      {
        moves: ['Upgrade', 'Sidegrade'].map((name) => ({
          id: name,
          type: 'add' as const,
          lane: 'fill-gaps' as const,
          name,
        })),
        cuts: [],
        roleCounts: {},
        roleTargets: {},
        openSlots: 2,
        priceOf: () => 1,
        raisesBracket: () => false,
        isGameChanger: () => false,
        gameChangerRoom: Infinity,
        ceiling: 5,
        judge: judge.status === 'ready' ? judge.judge : undefined,
      },
      { budget: 50, goal: 'any', ownedFree: true }
    ).picks.map((p) => p.change.name);

  it('gives the same plan on a cold open as on a warm one', async () => {
    const cold = renderHook(({ deck }) => usePlanJudge(from(deck), true), {
      initialProps: { deck: bare as object },
    });
    await waitFor(() => expect(cold.result.current.status).toBe('fallback'));
    cold.rerender({ deck: analyzed });
    await waitFor(() => expect(cold.result.current.status).toBe('ready'));
    const warm = renderHook(() => usePlanJudge(from(analyzed), true));
    await waitFor(() => expect(warm.result.current.status).toBe('ready'));
    expect(swaps(cold.result.current)).toEqual(['Upgrade']);
    expect(swaps(cold.result.current)).toEqual(swaps(warm.result.current));
  });

  it('builds again when a partial analysis completes', async () => {
    const partial = { ...analyzed, gradeBracketSignature: 'v|Boss#partial' };
    const { rerender } = renderHook(({ deck }) => usePlanJudge(from(deck), true), {
      initialProps: { deck: partial as object },
    });
    await waitFor(() => expect(loadSourcesObjective).toHaveBeenCalledTimes(1));
    rerender({ deck: analyzed });
    await waitFor(() => expect(loadSourcesObjective).toHaveBeenCalledTimes(2));
  });

  it('does not build twice when a hold comes and goes over the same analysis', async () => {
    const { result, rerender } = renderHook(
      ({ hold }) => usePlanJudge(from(analyzed), true, hold),
      { initialProps: { hold: false } }
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    rerender({ hold: true });
    rerender({ hold: false });
    expect(result.current.status).toBe('ready');
    expect(loadSourcesObjective).toHaveBeenCalledTimes(1);
  });
});
