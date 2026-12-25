// @vitest-environment node
//
// A budget tap re-plans, and the plan asks the judge about the same moves
// again: the sheet took 4 to 8 s a tap on a slow phone because every ask
// scored the deck twice (E1230). Counted in deck scores, never in time.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASELINE,
  FIX,
  MEREN,
  card,
} from '@/deck-builder/services/deckBuilder/deckObjective/__fixtures__/objectiveFixture';
import { buildCoachObjective } from './coach-objective';
import { createPlanJudge } from './plan-move-judge';

const scored = vi.hoisted(() => vi.fn());
vi.mock('@/deck-builder/services/deckBuilder/deckObjective/index', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('@/deck-builder/services/deckBuilder/deckObjective/index')
    >();
  return {
    ...real,
    scoreDeck: (...a: Parameters<typeof real.scoreDeck>) => {
      scored();
      return real.scoreDeck(...a);
    },
  };
});

const objective = buildCoachObjective({
  deck: {
    format: 'commander',
    commander: MEREN,
    partnerCommander: null,
    cards: BASELINE.cards.map((c, i) => ({ slotId: String(i), card: c, allocatedCopyId: null })),
    generationContext: {
      selectedThemes: [],
      targetBracket: 'all',
      landCount: 37,
      collectionMode: false,
      customization: { deckFormat: 99, currency: 'USD' },
    },
    bracketOverride: null,
  },
  rows: new Map(Object.entries(FIX.merenPage)),
  roleTargets: FIX.meren.roleTargets,
  combos: FIX.meren.combos,
  pacing: FIX.meren.pacing,
  liftPools: new Map(Object.entries(FIX.lift)),
  manaSim: { games: 300 },
});

// A new copy on every read, as the app's card cache hands them out.
const resolve = (name: string) => {
  try {
    return { ...card(name) };
  } catch {
    return undefined;
  }
};

const CUT = 'Strionic Resonator';
const prior = [{ add: 'Grave Pact', cut: CUT }];
const MOVES = [
  ['Grave Pact', CUT, []],
  ['Counterspell', CUT, []],
  ['Cultivate', 'Vampiric Tutor', []],
  ['Cultivate', null, prior],
] as const;

describe('createPlanJudge: what a re-plan costs', { timeout: 300_000 }, () => {
  beforeEach(() => scored.mockClear());

  const ask = (judge: NonNullable<ReturnType<typeof createPlanJudge>>) =>
    MOVES.map(([name, cut, before]) => judge.verdict({ name }, cut, before));

  it('scores nothing for a move it has judged, and each standing deck once', () => {
    const judge = createPlanJudge(objective, resolve)!;
    const first = ask(judge);
    // Three swaps on one deck (that deck once, each after once) and one add on another.
    expect(scored).toHaveBeenCalledTimes(1 + 3 + 2);
    scored.mockClear();
    // Another budget, the same moves, and an earlier pick list come back to.
    expect(ask(judge)).toEqual(first);
    expect(scored).not.toHaveBeenCalled();
  });

  it('answers as a judge that has seen nothing would', () => {
    const judge = createPlanJudge(objective, resolve)!;
    ask(judge);
    const cold = MOVES.map(([name, cut, before]) =>
      createPlanJudge(objective, resolve)!.verdict({ name }, cut, before)
    );
    expect(ask(judge)).toEqual(cold);
  });

  it('judges another printing of a card carried by the move on its own', () => {
    const judge = createPlanJudge(objective, resolve)!;
    judge.verdict({ name: 'Grave Pact', card: resolve('Grave Pact') }, CUT, []);
    scored.mockClear();
    judge.verdict({ name: 'Grave Pact', card: resolve('Grave Pact') }, CUT, []);
    expect(scored).toHaveBeenCalledTimes(1);
  });
});
