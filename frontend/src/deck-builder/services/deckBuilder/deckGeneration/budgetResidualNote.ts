// Why a budget build is still over once budget convergence is done: the
// residual reason the over-budget note ends on (deckGenerator.buildOverBudgetNote
// capitalizes it, and the build report's target miss reads its first clause).
// E1147: it said "no cheaper alternative for the remaining cards" whenever a
// cheaper card saved less than a floor or broke a rule, which was false. Each
// sentence here names at most two things, short enough for a phone row.
import { MAX_LAND_CUTS, type LandHeld } from './budgetLandStage';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';

export interface ResidualFacts {
  currency: 'USD' | 'EUR';
  /** The saving a swap needed in this call. */
  floor: number;
  /** Lands a cheaper land could still replace, past the land swap limit. */
  landsLeft: ReadonlyArray<{ name: string; price: number }>;
  /** The limit for each kind of swap this call reached, e.g. "20 value cuts". */
  limitsReached: readonly string[];
  /** Every priced card left is protected, and no land had a cheaper one. */
  allProtected: boolean;
  /** Some card left had a cheaper card on the page, or a cheaper land. */
  sawCheaper: boolean;
  /** The priciest land the land stage's rules kept. */
  held?: LandHeld;
  /** How far over the budget the deck ends. */
  overage: number;
}

// Each says only what the class is: a utility land here is any land other than
// a plain fixing one (Twilight Mire filters, Unclaimed Territory restricts).
const LAND_CUT_ONLY_OVER: Record<'staple' | 'fixer' | 'utility', string> = {
  staple: `a land in at least ${STAPLE_INCLUSION_BAR}% of this commander's decks`,
  fixer: 'a land that fixes three or more colors',
  utility: 'a land other than a plain dual or a fetch for a basic',
};

/** The sentence naming the land the rules kept, without its full stop. */
function heldSentence(held: LandHeld, money: (n: number) => string): string {
  if (held.why === 'plan') return `${held.name} stays: the deck's plan uses it`;
  if (held.why === 'noBasic') return `${held.name} stays: every basic it could go for is excluded`;
  return `${held.name} stays: ${LAND_CUT_ONLY_OVER[held.why]} is cut only when it costs over ${money(held.cap)}`;
}

export function budgetResidualReason(f: ResidualFacts): string {
  const sym = f.currency === 'EUR' ? '€' : '$';
  const money = (n: number) => `${sym}${n.toFixed(2)}`;
  const first = f.landsLeft[0];
  const n = f.landsLeft.length;
  const reason = first
    ? `${first.name} (${money(first.price)})${n > 1 ? ` and ${n - 1} more ${n === 2 ? 'land' : 'lands'}` : ''} could still go for a cheaper land, past the limit of ${MAX_LAND_CUTS} land swaps`
    : f.limitsReached.length > 0
      ? f.limitsReached.length > 2
        ? 'the swaps stopped at every swap limit'
        : `the swaps stopped at the limit of ${f.limitsReached.join(' and ')}`
      : f.allProtected
        ? 'every remaining card is protected or has no cheaper equivalent'
        : !f.sawCheaper
          ? 'no cheaper card was found for the cards left'
          : `every cheaper card left saves under ${money(f.floor)} or breaks one of the deck's build rules`;
  // The kept land is named only when cutting it would close a real share of the
  // gap: a tenth of the overage, or the floor if that is more.
  const named = f.held && f.held.saving >= Math.max(f.floor, f.overage / 10);
  return named ? `${reason}. ${heldSentence(f.held!, money)}` : reason;
}
