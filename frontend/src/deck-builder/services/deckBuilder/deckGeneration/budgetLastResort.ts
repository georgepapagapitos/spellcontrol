// E1044: the budget last resort. applyBudgetConvergence runs its same-role
// stages before the whole-deck search; this runs its last-resort stages (the
// value cut, then lands) once every pass that can move the total has run, so
// it touches only a deck that is still over budget.
import type { CoherenceRepair, DetectedCombo } from '@/deck-builder/types';
import type { GenerationState } from './state';
import {
  applyBudgetConvergence,
  type BudgetConvergeContext,
  type BudgetConvergeResult,
} from './phaseBudgetConverge';
import { refreshComboCompleteness } from './phaseDetectCombos';
import * as wholeDeckSearch from './wholeDeckSearchStep';
import { isTake } from './takeBudgetOrder';
import { exceedsBudget } from '../deckFilters';

export interface BudgetTally {
  detectedCombos: DetectedCombo[] | undefined;
  budgetRepairs: CoherenceRepair[];
  budgetConvergedSwaps: number;
  budgetResidualReason: string | undefined;
  /** Swaps the last resort made, at the end of budgetRepairs. */
  lastResortSwaps: number;
}

type TakePass = { held: boolean; fresh: boolean };
/** E1116: a take's budget passes, each a full convergence call, until the deck
 *  fits. Its new picks give way before a card it keeps (`held`), and a swap
 *  brings in a card new to the chain before one of the last build's (`fresh`):
 *  a pick of the last build comes back only once no new card fits the slot.
 *  The first call holds the kept cards (TAKE_HELD); the last resort runs every
 *  pass with every stage, so a kept card goes only once no new pick can, by a
 *  swap, a value cut or a land (Krenko $100's third take cut 22 kept cards in
 *  the first call while its new picks still had cuts to give). */
const TAKE_PASSES: TakePass[] = [
  { held: true, fresh: true },
  { held: true, fresh: false },
  { held: false, fresh: true },
  { held: false, fresh: false },
];
const TAKE_HELD: TakePass[] = TAKE_PASSES.filter((p) => p.held);

async function takePasses(
  state: GenerationState,
  ctx: BudgetConvergeContext,
  passes: TakePass[]
): Promise<BudgetConvergeResult> {
  let out: BudgetConvergeResult | undefined;
  for (const { held, fresh } of passes) {
    if (out && !exceedsBudget(out.finalTotal, ctx.deckBudget)) break;
    state.takeKeptHeld = held;
    state.takeFreshOnly = fresh;
    // The search keeps the staples only when the call that ran last kept them.
    state.budgetKeepsStaples = undefined;
    const r = await applyBudgetConvergence(state, ctx).finally(() => {
      state.takeKeptHeld = state.takeFreshOnly = undefined;
    });
    out = out
      ? { ...r, applied: out.applied + r.applied, repairs: [...out.repairs, ...r.repairs] }
      : r;
  }
  return out!;
}

/** The first budget call: one convergence for a plain build, a take's passes
 *  for a take (TAKE_PASSES). */
export async function convergeBudget(
  state: GenerationState,
  ctx: BudgetConvergeContext
): Promise<BudgetConvergeResult> {
  if (!isTake(state)) return applyBudgetConvergence(state, ctx);
  state.budgetCutHere = new Set(); // across every pass and the last resort
  state.budgetSpent = { swaps: 0, value: 0, lands: 0 }; // likewise
  return takePasses(state, ctx, TAKE_HELD);
}

/** A take's passes may each merge the budget page: fetch it once per build,
 *  when a pass first asks, the last resort's passes included. A plain build's
 *  context is returned as it is. */
export function fetchBudgetPageOnce(
  state: GenerationState,
  ctx: BudgetConvergeContext
): BudgetConvergeContext {
  const fetch = ctx.fetchBudgetPool;
  if (!fetch || !isTake(state)) return ctx;
  let pool: ReturnType<typeof fetch> | undefined;
  return { ...ctx, fetchBudgetPool: () => (pool ??= fetch()) };
}

export async function runBudgetLastResort(
  state: GenerationState,
  ctx: BudgetConvergeContext | null,
  tally: BudgetTally
): Promise<BudgetTally> {
  if (!ctx) return tally; // no budget asked
  const lastCtx = { ...ctx, detectedCombos: tally.detectedCombos, lastResort: true };
  const last = isTake(state)
    ? await takePasses(state, lastCtx, TAKE_PASSES)
    : await applyBudgetConvergence(state, lastCtx);
  // Within budget now (the search can bring it there): no reason from the first call stands.
  if (last.applied === 0 && !last.residualReason)
    return { ...tally, budgetResidualReason: undefined };
  // A deck still over says why as of now, not as of the first call.
  if (last.applied === 0) return { ...tally, budgetResidualReason: last.residualReason };
  return {
    detectedCombos: refreshComboCompleteness(tally.detectedCombos, state),
    budgetRepairs: [...tally.budgetRepairs, ...last.repairs],
    budgetConvergedSwaps: tally.budgetConvergedSwaps + last.applied,
    budgetResidualReason: last.residualReason,
    lastResortSwaps: last.applied,
  };
}

/** The substitutions still standing for the budget note. The search can
 *  reverse a same-role swap made before it, never a last-resort one made after. */
export function standingBudgetSwaps(state: GenerationState, tally: BudgetTally): number {
  const { budgetRepairs, budgetConvergedSwaps, lastResortSwaps } = tally;
  return (
    wholeDeckSearch.standing(
      state,
      budgetRepairs.slice(0, budgetRepairs.length - lastResortSwaps),
      budgetConvergedSwaps - lastResortSwaps
    ) + lastResortSwaps
  );
}
