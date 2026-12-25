/** The upgrade plan sheet's plan, made in slices so a tap answers at once (E1230). */
import { useCallback, useMemo } from 'react';
import { planUpgrades, type UpgradeGoal, type UpgradePlan } from '@/lib/coach/upgrade-plan';
import { useStepped } from '@/lib/coach/use-stepped';
import type { UpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import type { Currency } from '@/lib/collection/currency';
import { NO_PLAN, type PlanInputs } from './upgrade-plan-sheet-data';

/** The settings a plan answers. */
export interface PlanAsked {
  budget: number;
  goal: UpgradeGoal;
  ownedFree: boolean;
  excluded: Set<string>;
  kept: Set<string>;
}

interface Args {
  inputs: PlanInputs;
  /** False while the inputs are still coming in: nothing is planned. */
  wanted: boolean;
  /** Newer inputs than the list on screen, to plan beside it. */
  refreshFrom: PlanInputs | null;
  tools: UpgradePlanTools;
  currency: Currency;
  asked: PlanAsked;
}

export interface UpgradePlanRun {
  /** The last finished plan. */
  plan: UpgradePlan;
  /** The settings `plan` answers: behind `asked` while `pending`. */
  shown: PlanAsked;
  pending: boolean;
  /** Pending with no plan yet to leave on screen. */
  first: boolean;
  /** The plan over `refreshFrom`, once made. */
  fresh: UpgradePlan | null;
  /** `fresh` is still being made. */
  refreshing: boolean;
}

export function useUpgradePlan({
  inputs,
  wanted,
  refreshFrom,
  tools,
  currency,
  asked: { budget, goal, ownedFree, excluded, kept },
}: Args): UpgradePlanRun {
  const job = useCallback(
    (i: PlanInputs) => {
      const asked: PlanAsked = { budget, goal, ownedFree, excluded, kept };
      const upTarget = tools.current + 1;
      return function* () {
        const plan = yield* planUpgrades(
          {
            moves: i.moves,
            cuts: i.cuts,
            protects: i.tools.protects,
            roleCounts: i.roleCounts,
            roleTargets: i.roleTargets,
            openSlots: i.openSlots,
            currency,
            priceOf: (n) => i.prices.get(n.toLowerCase()) ?? null,
            // From Bracket 4 up, Game Changers and tutors are allowed, so holding
            // needs no pre-filter: the re-estimate still stops a move to 5.
            raisesBracket:
              goal === 'hold' && i.tools.current >= 4 ? () => false : i.tools.raisesBracket,
            isGameChanger: (c) => c.isGameChanger === true || i.tools.isGameChanger(c.name),
            gameChangerRoom: upTarget >= 4 ? Infinity : Math.max(0, 3 - i.tools.gameChangersInDeck),
            ceiling: goal === 'up' ? upTarget : tools.current,
            estimate: i.tools.estimateAfter,
            tierOf: i.tierOf,
            basics: i.tools.basics,
            fetchers: i.tools.fetchers,
            judge: i.judge,
            landWorth: i.tools.landWorth,
          },
          asked,
          'stepped'
        );
        return { plan, asked };
      };
    },
    [currency, tools, budget, goal, ownedFree, excluded, kept]
  );

  const start = useMemo(() => (wanted ? job(inputs) : null), [wanted, job, inputs]);
  const main = useStepped(start);
  const freshStart = useMemo(() => (refreshFrom ? job(refreshFrom) : null), [refreshFrom, job]);
  const fresh = useStepped(freshStart);

  return {
    plan: main.value?.plan ?? NO_PLAN,
    shown: main.value?.asked ?? { budget, goal, ownedFree, excluded, kept },
    pending: main.pending,
    first: main.pending && !main.value,
    fresh: fresh.pending ? null : (fresh.value?.plan ?? null),
    refreshing: fresh.pending,
  };
}
