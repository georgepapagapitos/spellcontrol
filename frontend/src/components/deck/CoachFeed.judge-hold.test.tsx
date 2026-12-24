// @vitest-environment happy-dom
// The plan's judge and the Cuts pairing read the deck's analysis: started while
// it was still loading, they ran on looser rules than a later open of the deck.
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CoachFeed, type CoachFeedProps } from './CoachFeed';

const held = vi.hoisted(() => ({ plan: [] as boolean[], cuts: [] as boolean[] }));
vi.mock('@/lib/coach/use-plan-judge', () => ({
  usePlanJudge: (_s: unknown, _e: boolean, hold: boolean) => {
    held.plan.push(hold);
    return { status: 'idle' };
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
