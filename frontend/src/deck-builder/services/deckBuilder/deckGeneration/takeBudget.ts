// E1116: the budget always wins over another take. Budget convergence cuts a
// take's new picks first and its kept cards last (evictionKeeper's takeCutOrder),
// but every stage needs a cheaper card to trade in, and the live run left takes
// over a budget their last build met with "no cheaper alternative" (Meren $100,
// $0.36 over). The last build met the budget with its own picks, so those are
// the cheaper cards: a take still over trades its new picks back for the last
// build's, the biggest saving first, until it fits.
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import { frontFaceName } from '@/lib/cards/card-text';
import { formatMoney } from '@/lib/collection/format-money';
import { parsePrice } from '../costAnalyzer';
import { exceedsBudget, isOwnedBudgetExempt, violatesUserCaps } from '../deckFilters';
import { primaryTypeOf } from '@/lib/coach/card-matching';
import type { BudgetConvergeContext } from './phaseBudgetConverge';
import { takeCutOrder } from './evictionKeeper';
import type { GenerationState } from './state';

/** The swaps that bring a take back within the budget; `fits` once it is. */
export function takeBackToBudget(
  state: GenerationState,
  ctx: Pick<
    BudgetConvergeContext,
    | 'deckBudget'
    | 'currency'
    | 'ignoreOwnedBudget'
    | 'scryfallCardMap'
    | 'bracketGuard'
    | 'budgetTracker'
  >
): { repairs: CoherenceRepair[]; fits: boolean } {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  const { categories, context, usedNames } = state;
  const priceOf = (c: ScryfallCard) =>
    isOwnedBudgetExempt(c.name, context.collectionNames, ctx.ignoreOwnedBudget)
      ? 0
      : (parsePrice(getCardPrice(c, ctx.currency)) ?? 0);
  let total = Object.values(categories)
    .flat()
    .reduce((sum, c) => sum + priceOf(c), 0);
  const repairs: CoherenceRepair[] = [];
  if (lastBuild.length === 0 || !exceedsBudget(total, ctx.deckBudget)) {
    return { repairs, fits: !exceedsBudget(total, ctx.deckBudget) };
  }
  const { rank } = takeCutOrder(state);
  // The last build's picks the deck no longer holds, that this build may still seat.
  const back = lastBuild
    .filter((n) => !usedNames.has(n) && !usedNames.has(frontFaceName(n)))
    .map((n) => ctx.scryfallCardMap.get(n))
    .filter(
      (c): c is ScryfallCard =>
        !!c &&
        !state.bannedCards.has(c.name) &&
        !violatesUserCaps(c, state.cfg, context.collectionNames) &&
        !ctx.bracketGuard?.exceedsCeiling(c.name)
    );
  const fresh = (Object.keys(categories) as (keyof typeof categories)[])
    .filter((cat) => cat !== 'lands')
    .flatMap((cat) => categories[cat].map((card) => ({ cat, card })))
    .filter(({ card }) => rank(card) === 0 && !card.isMustInclude)
    .sort((a, b) => priceOf(b.card) - priceOf(a.card));
  for (const { cat, card } of fresh) {
    if (!exceedsBudget(total, ctx.deckBudget)) break;
    // The same role first, then the same card type, then any: the slot keeps its job.
    const cheaper = back.filter((c) => priceOf(c) < priceOf(card));
    const role = getCardRole(card.name);
    const pick =
      cheaper.find((c) => role && getCardRole(c.name) === role) ??
      cheaper.find((c) => primaryTypeOf(c) === primaryTypeOf(card)) ??
      cheaper[0];
    if (!pick) continue;
    const saved = priceOf(card) - priceOf(pick);
    const list = categories[cat];
    list[list.indexOf(card)] = pick;
    usedNames.delete(card.name);
    usedNames.add(pick.name);
    back.splice(back.indexOf(pick), 1);
    total -= saved;
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget += saved;
    const money = formatMoney(saved, { currency: ctx.currency });
    repairs.push({
      cut: card.name,
      added: pick.name,
      reason: `Saves ${money}: a pick from your last build, to fit your budget.`,
    });
  }
  return { repairs, fits: !exceedsBudget(total, ctx.deckBudget) };
}
