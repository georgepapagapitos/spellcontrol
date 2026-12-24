// @vitest-environment happy-dom
// The plan's judge and the Cuts pairing read the deck's analysis: started while
// it was still loading, they ran on looser rules than a later open of the deck.
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CoachFeed, type CoachFeedProps } from './CoachFeed';

const held = vi.hoisted(() => ({
  plan: [] as boolean[],
  cuts: [] as boolean[],
  judge: 'idle',
}));
// The sheet shows its loading state, with no Apply, while `analysisState` is pending.
vi.mock('./UpgradePlanSheet', () => ({
  UpgradePlanSheet: (p: { analysisState?: string }) => (
    <div role="dialog" aria-label="Upgrade plan" data-state={p.analysisState} />
  ),
}));
vi.mock('@/lib/coach/use-plan-judge', () => ({
  usePlanJudge: (_s: unknown, _e: boolean, hold: boolean) => {
    held.plan.push(hold);
    return { status: held.judge };
  },
}));
vi.mock('@/lib/coach/use-cut-swaps', () => ({
  useCutSwaps: (_c: unknown, _s: unknown, _e: unknown, hold: boolean) => {
    held.cuts.push(hold);
    return { state: { status: 'idle' }, buys: { status: 'idle' }, retry: () => {} };
  },
}));
vi.mock('./useCardCarousel', () => ({
  useCardCarousel: () => ({ open: () => {}, preview: null }),
}));

const props = {
  gaps: [],
  synergy: [],
  substitutes: [],
  oneAwayCombos: [],
  roleCounts: {},
  roleTargets: {},
  deckNames: new Set<string>(),
  deckSize: 99,
  deckTarget: 99,
  ownedOnly: false,
  onOwnedOnlyChange: () => {},
  resolveOwnership: () => 'unowned',
  ownedNames: new Set<string>(),
  onApplyMove: () => {},
} as unknown as CoachFeedProps;

describe('CoachFeed while the deck analysis is loading', () => {
  it.each([
    ['pending', true],
    ['ready', false],
    ['error', false],
  ] as const)('holds the judge and the pairing: %s -> %s', (analysisState, hold) => {
    render(<CoachFeed {...props} analysisState={analysisState} />);
    expect(held.plan.at(-1)).toBe(hold);
    expect(held.cuts.at(-1)).toBe(hold);
  });
});

describe('CoachFeed: when the upgrade plan may be applied', () => {
  const plan = (inputsLoading: boolean) => ({
    deckId: 'd1',
    tools: {} as never,
    open: true,
    inputsLoading,
    onOpenChange: () => {},
    onApply: async () => 0,
  });
  const state = () => screen.getByRole('dialog').getAttribute('data-state');

  // The judge's loading state hid a failed analysis: loading for good.
  it('shows the failed analysis over everything still loading', () => {
    held.judge = 'loading';
    render(<CoachFeed {...props} analysisState="error" combosLoading upgradePlan={plan(true)} />);
    expect(state()).toBe('error');
    held.judge = 'idle';
  });

  // Apply was on, then another swap joined once the fetched lands arrived.
  it('waits for the fetched lands, but not for ever', () => {
    vi.useFakeTimers();
    const view = render(<CoachFeed {...props} upgradePlan={plan(true)} />);
    expect(state()).toBe('pending');
    act(() => void vi.advanceTimersByTime(5_000));
    expect(state()).toBe('ready');
    view.rerender(<CoachFeed {...props} upgradePlan={plan(false)} />);
    expect(state()).toBe('ready');
    vi.useRealTimers();
  });
});
