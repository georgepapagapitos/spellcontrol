// E1116: how another take gives way to its budget. A take keeps the last
// build's staples, combos and nonbasic lands and swaps its flexible picks; under
// a budget the swaps still have to fit, and the deck should still change. Budget
// convergence (phaseBudgetConverge.ts) reads two orders from here: which cards a
// stage cuts first (takeCutOrder) and which cards a swap may bring in
// (takeCandidate). budgetLastResort.ts walks both, a pass at a time.
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { parsePrice } from '../costAnalyzer';
import { exceedsBudget, isOwnedBudgetExempt } from '../deckFilters';
import type { GenerationState } from './state';

type TakeState = Pick<GenerationState, 'context'> &
  Partial<Pick<GenerationState, 'takeKeptHeld' | 'takeFreshOnly'>>;

/** The build is another take: it has a last build's picks to work from. */
export function isTake(state: Pick<GenerationState, 'context'>): boolean {
  return !!state.context?.customization.tempDemotedCards?.length;
}

/**
 * The order a take's cards give way to the budget in. `rank` is 0 for a card
 * new to this take, 1 for another pick of the last build, 2 for a card the take
 * keeps; `tiers` are nested predicates, so a budget stage cuts among the new
 * picks first and reaches a kept card only once no new pick it could cut is
 * left. With no take every card ranks 0 and there is one tier: a plain build runs
 * each stage as before. While `state.takeKeptHeld` is set the kept cards are in
 * no tier (the first passes of convergeBudget).
 */
export function takeCutOrder(state: TakeState): {
  rank: (card: ScryfallCard) => number;
  tiers: Array<(card: ScryfallCard) => boolean>;
} {
  const take = isTake(state);
  const cz = state.context?.customization;
  const built = new Set(
    [...(cz?.tempDemotedCards ?? []), ...(cz?.tempTakeLands ?? [])].map(frontFaceName)
  );
  const rank = (c: ScryfallCard) =>
    !take
      ? 0
      : c.mustIncludeSource === 'take'
        ? 2
        : built.has(c.name) || built.has(frontFaceName(c.name))
          ? 1
          : 0;
  const tiers = (!take ? [0] : state.takeKeptHeld ? [0, 1] : [0, 1, 2]).map(
    (t) => (c: ScryfallCard) => rank(c) <= t
  );
  return { rank, tiers };
}

/**
 * Whether a take may make these combo swaps: with a deck budget, only when the
 * deck still fits it after all of them, so a combo comes in whole or not at all.
 * Swaps that lower the total always may. Always true for a plain build. Krenko $100's third take swapped in a $56
 * Phyrexian Altar for three combos, the budget then cut its partners and 22 of
 * the kept cards, and the Altar stayed with no combo left to finish (E1116).
 */
export function takeComboFits(
  state: Pick<GenerationState, 'context' | 'cfg' | 'categories'>,
  swaps: Array<{ cut: ScryfallCard; add: ScryfallCard }>
): boolean {
  const { deckBudget, currency, ignoreOwnedBudget } = state.cfg;
  if (!isTake(state) || deckBudget == null) return true;
  const owned = state.context.collectionNames;
  const price = (c: ScryfallCard) =>
    isOwnedBudgetExempt(c.name, owned, ignoreOwnedBudget)
      ? 0
      : (parsePrice(getCardPrice(c, currency)) ?? 0);
  let total = 0;
  for (const c of Object.values(state.categories).flat()) total += price(c);
  let delta = 0;
  for (const { cut, add } of swaps) delta += price(add) - price(cut);
  return delta <= 0 || !exceedsBudget(total + delta, deckBudget);
}

/**
 * Which cards a budget swap may bring in. While `state.takeFreshOnly` is set,
 * only a card new to the chain: not one of the last build's cards and not one an
 * earlier take's build held. Otherwise any card the swap's gates allow. A take's
 * budget passes run fresh-only first, so a pick of the last build comes back for
 * the budget only once no new card fits the slot (the take's note counts those).
 */
export function takeCandidate(state: TakeState): (name: string) => boolean {
  if (!state.takeFreshOnly || !isTake(state)) return () => true;
  const cz = state.context.customization;
  const seen = new Set(
    [
      ...(cz.tempDemotedCards ?? []),
      ...(cz.tempTakeLands ?? []),
      ...(cz.tempEarlierTakes?.takes.flat() ?? []),
    ].map(frontFaceName)
  );
  return (name) => !seen.has(name) && !seen.has(frontFaceName(name));
}

/**
 * The rows a budget swap draws from. Once a pass may bring back the last build's
 * picks (`state.takeFreshOnly` false), those the page lacks join it, so a pick of
 * the last build is a candidate like any other and passes the same gates: a pick
 * can come from a theme page or the budget page, and the swap reads only `pool`.
 */
export function takeCandidatePool(
  state: TakeState,
  pool: EDHRECCard[],
  cards: ReadonlyMap<string, ScryfallCard>
): EDHRECCard[] {
  if (state.takeFreshOnly !== false || !isTake(state)) return pool;
  const listed = new Set(pool.map((c) => c.name));
  const back = (state.context.customization.tempDemotedCards ?? [])
    .filter((n) => !listed.has(n) && cards.has(n))
    .map((name) => ({ name, sanitized: '', primary_type: '', inclusion: 0, num_decks: 0 }));
  return back.length > 0 ? [...pool, ...back] : pool;
}
