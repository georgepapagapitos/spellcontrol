/** What the upgrade plan sheet (UpgradePlanSheet.tsx) reads and remembers. */
import {
  type LandChange,
  type LeftOut,
  type PlannedMove,
  type UpgradeGoal,
  type UpgradePlan,
} from '@/lib/coach/upgrade-plan';
import { formatMoney } from '@/lib/collection/format-money';
import type { UpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import type { PlanJudge } from '@/lib/coach/plan-move-judge';
import type { Change } from '@/lib/coach/deck-change';

export const PRESETS = [25, 50, 100] as const;
export type BudgetChoice = (typeof PRESETS)[number] | 'custom';

/** Plan sections in the order upgrade guides use: the mana first, the payoffs last. */
export const ROLE_GROUPS: Array<[string, string]> = [
  ['ramp', 'Ramp'],
  ['cardDraw', 'Card advantage'],
  ['removal', 'Removal'],
  ['boardwipe', 'Board wipes'],
];
const ROLE_NAMES: Record<string, string> = Object.fromEntries(ROLE_GROUPS);
/** Every candidate a Coach feed carries, near-miss combos included. A cap
 *  under the list's length left the tail reading "no price" (E467). */
export const MAX_PRICED = 1000;
/** A price lookup that hasn't answered by now ends with what it has (E1231). */
export const PRICE_WAIT_MS = 15_000;
/** The longest the sheet loads before it says it couldn't. Past every source's
 *  own limit (combos 30 s, the analysis 20 s, prices and card facts above). */
export const PLAN_WAIT_MS = 60_000;

/** Everything a plan is computed from that can arrive late. */
export interface PlanInputs {
  moves: Change[];
  cuts: Change[];
  tools: UpgradePlanTools;
  judge?: PlanJudge;
  tierOf?: (c: Change) => 1 | 2 | 3;
  roleCounts: Record<string, number>;
  roleTargets: Record<string, number>;
  openSlots: number;
  prices: Map<string, number>;
  /** The price lookup ended without every answer. */
  unpriced: boolean;
  deckKey: string;
}

/** What stands in before the first plan is made. */
export const NO_PLAN: UpgradePlan = {
  picks: [],
  spent: 0,
  fromCollection: 0,
  leftOut: [],
  nextOverBudget: null,
  notUpgrades: 0,
  rolesAfter: {},
  estimateAfter: null,
};

export const picksKey = (picks: readonly PlannedMove[]) =>
  picks
    .map((p) => `${p.change.name}>${p.cutName ?? ''}:${p.cost}`)
    .sort()
    .join('|');

export interface Saved {
  budgetChoice: BudgetChoice;
  customAmount: string;
  goal: UpgradeGoal;
  ownedFree: boolean;
}

/** Settings remembered per deck on this device. A convenience only: a missing
 *  or unreadable entry falls back to the defaults. */
export function readSaved(key: string): Partial<Saved> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Saved> | null;
    if (!raw || typeof raw !== 'object') return {};
    const out: Partial<Saved> = {};
    if (raw.budgetChoice === 'custom' || PRESETS.includes(raw.budgetChoice as 25)) {
      out.budgetChoice = raw.budgetChoice;
    }
    if (typeof raw.customAmount === 'string') out.customAmount = raw.customAmount;
    if (raw.goal === 'hold' || raw.goal === 'up' || raw.goal === 'any') out.goal = raw.goal;
    if (typeof raw.ownedFree === 'boolean') out.ownedFree = raw.ownedFree;
    return out;
  } catch {
    return {};
  }
}

export function groupOf(p: PlannedMove, tools: UpgradePlanTools): string {
  const c = p.change;
  if (tools.isGameChanger(c.name) || c.isGameChanger) return 'Game Changers';
  if (c.role === 'land' || /\bLand\b/.test(c.typeLine ?? '')) return 'Mana base';
  if (c.role && ROLE_NAMES[c.role]) return ROLE_NAMES[c.role];
  if (c.lane === 'combos') return 'Combos';
  return 'Strategy';
}
export const GROUP_ORDER = [
  'Game Changers',
  'Mana base',
  ...ROLE_GROUPS.map((g) => g[1]),
  'Combos',
  'Strategy',
];

/** "A", "A and B", "A, B and 2 more". */
export function nameList(names: string[]): string {
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** Why a declined land was left out, against the land or cut that beat it. */
export function declinedLandWhy({ against, better }: LeftOut): string {
  const cost = against?.cost;
  // Only an owned card costs the plan nothing.
  const price = cost == null ? '' : cost === 0 ? ', which you own' : `, ${formatMoney(cost)}`;
  return `${better ? 'Little better' : 'No better'} here than ${against?.name}${price}.`;
}

/** The unticked cards' rows, in the order they were unticked. A cheaper land the
 *  plan offered rides on another row, and can be unticked like any other. */
export function droppedRows(moves: readonly Change[], excluded: ReadonlySet<string>): Change[] {
  const all = moves.flatMap((c: LandChange) => [c, ...(c.landOptions ?? [])]);
  return [...excluded].flatMap((name) => all.find((c) => c.name === name) ?? []);
}

/** The last untick or keep, so the note can name what took its place. */
export type PlanEvent =
  | { kind: 'drop'; names: string[]; before: Set<string> }
  | { kind: 'keep'; name: string; freed: string | null };

/** What keeping a card did. While the next plan is `pending`, where the freed
 *  card goes isn't known, and the old plan would name the wrong one. */
export function keptText(
  event: Extract<PlanEvent, { kind: 'keep' }>,
  plan: UpgradePlan,
  pending: boolean
): string {
  const kept = `Kept ${event.name}.`;
  if (pending || !event.freed) return kept;
  const moved = plan.picks.find((p) => p.change.name === event.freed);
  return moved?.cutName
    ? `${kept} ${moved.change.name} replaces ${moved.cutName} instead.`
    : `${kept} ${event.freed} has no other slot.`;
}
