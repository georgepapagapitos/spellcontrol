// Stage 5 of budget convergence (E1044), moved out of phaseBudgetConverge.ts
// as it stood. Still over once every spell swap is spent. E561 holds up to a
// fifth of the budget for nonbasic lands, so a $25 deck can end $1-2 over while
// carrying $2-5 of them. As a last resort a land that only fixes mana leaves for
// a basic of the color the deck's spells need most per source, priciest first.
// A land doing the deck's plan (Strip Mine in Zo-Zu), a utility land, a staple
// land (40%+, Command Tower, the typed duals), a wide fixer in a 3+ color deck
// and an owned land the budget ignores stay. In one color no nonbasic fixes
// anything, so only a fetch for a basic goes there. During a take (E1116) a land
// it keeps may go too, after the lands new to it and the last build's others.
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import type { GenerationState } from './state';
import type { BudgetConvergeContext } from './phaseBudgetConverge';
import { takeCutOrder } from './takeBudgetOrder';
import { isUtilityLand as isTaggedUtilityLand } from '@/deck-builder/services/tagger/client';
import { exceedsBudget } from '../deckFilters';
import { parsePrice } from '../costAnalyzer';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { isBasicLandName } from '@/lib/collection/allocations';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { isUtilityLand } from '../landUpgrades';
import { planJobServed, readDeckLandPlan } from '../landPlan';

/** At most this many nonbasics leave for basics (E1044): the last resort is
 *  a few lands, never the whole manabase. */
export const MAX_LAND_CUTS = 8;

const BASIC_BY_COLOR: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

export async function runLandStage(
  state: GenerationState,
  ctx: BudgetConvergeContext,
  stage: {
    total: number;
    minSavings: number;
    /** How many lands this call may still cut (a take's passes share MAX_LAND_CUTS). */
    maxCuts?: number;
    commanders: ScryfallCard[];
    isBudgetExempt: (card: ScryfallCard) => boolean;
  }
): Promise<{ saved: number; repairs: CoherenceRepair[] }> {
  const repairs: CoherenceRepair[] = [];
  let total = stage.total;
  if (!ctx.getBasicLand) return { saved: 0, repairs };
  const { rank, tiers } = takeCutOrder(state);
  const nonLands = (): ScryfallCard[] =>
    Object.entries(state.categories)
      .filter(([cat]) => cat !== 'lands')
      .flatMap(([, cards]) => cards);
  const identity = new Set(state.context.colorIdentity);
  const plan = readDeckLandPlan(nonLands(), stage.commanders);
  const pipsOf = (color: string) =>
    nonLands().reduce(
      (n, c) => n + ((c.mana_cost ?? '').match(new RegExp(`\\{${color}\\}`, 'g'))?.length ?? 0),
      0
    );
  const sourcesOf = (color: string) =>
    state.categories.lands.filter((l) => producedManaColors(l, identity).includes(color)).length;
  const basicFor = (land: ScryfallCard): string => {
    if (identity.size === 0) return 'Wastes';
    const made = producedManaColors(land, identity).filter((c) => identity.has(c));
    const colors = made.length > 0 ? made : [...identity];
    // The color whose spells have the fewest sources per pip.
    return BASIC_BY_COLOR[
      colors.reduce((best, c) =>
        pipsOf(c) / Math.max(1, sourcesOf(c)) > pipsOf(best) / Math.max(1, sourcesOf(best))
          ? c
          : best
      )
    ];
  };
  // In three colors or more, the lands that reach most of them are the
  // manabase: Atraxa 25 traded Command Tower, Exotic Orchard, Path of
  // Ancestry and Evolving Wilds for basics in this stage's first run.
  const isWideFixer = (l: ScryfallCard): boolean =>
    identity.size >= 3 &&
    (producedManaColors(l, identity).filter((c) => identity.has(c)).length >= 3 ||
      /\bsearch your library for\b/i.test(l.oracle_text ?? ''));
  const landInclusion = new Map(
    (state.edhrecData?.cardlists.lands ?? []).map((c) => [c.name, c.inclusion])
  );
  // A land that only makes the deck's colors (two or more of them), or a
  // fetch for a basic. Anything else it does (cycling, a Scion, a card, the
  // monarch) makes it a utility land: the first gate found Spawning Bed,
  // Cryptic Caves and Forgotten Cave swapped under an "only fixes mana" label.
  const onlyFixes = (l: ScryfallCard): boolean => {
    if (isTaggedUtilityLand(l.name) || isUtilityLand(l)) return false;
    const text = (l.oracle_text ?? '').toLowerCase();
    if (/\bsearch your library for a basic land\b/.test(text)) return true;
    if (/cycling|\bsacrifice\b|\bdraw\b|\bcreate\b/.test(text)) return false;
    return producedManaColors(l, identity).filter((c) => identity.has(c)).length >= 2;
  };
  const cuttableLands = state.categories.lands
    .filter(
      (l) =>
        onlyFixes(l) &&
        (landInclusion.get(l.name) ?? 0) < STAPLE_INCLUSION_BAR &&
        !isWideFixer(l) &&
        !isBasicLandName(l.name) &&
        !planJobServed(l, plan) &&
        !stage.isBudgetExempt(l) &&
        (!l.isMustInclude || rank(l) === 2) &&
        rank(l) < tiers.length && // a take's kept land only once its kept cards may go
        !ctx.mustIncludeNames.has(l.name.toLowerCase())
    )
    .map((l) => ({ land: l, price: parsePrice(getCardPrice(l, ctx.currency)) ?? 0 }))
    .sort((a, b) => rank(a.land) - rank(b.land) || b.price - a.price);
  let landCuts = 0;
  for (const { land, price } of cuttableLands) {
    if (!exceedsBudget(total, ctx.deckBudget) || landCuts >= (stage.maxCuts ?? MAX_LAND_CUTS))
      break;
    const basicName = basicFor(land);
    const basic = await ctx.getBasicLand(basicName);
    if (!basic) continue;
    const savings = price - (parsePrice(getCardPrice(basic, ctx.currency)) ?? 0);
    if (savings < stage.minSavings && tiers.length === 1) break; // sorted: none later saves more
    if (savings < stage.minSavings) continue; // a take's: a later tier's land may
    const idx = state.categories.lands.indexOf(land);
    state.categories.lands[idx] = { ...basic };
    state.usedNames.delete(land.name);
    state.usedNames.add(basic.name);
    total -= savings;
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget += savings;
    landCuts++;
    const sym = ctx.currency === 'EUR' ? '€' : '$';
    repairs.push({
      cut: land.name,
      added: basicName,
      reason: `Saves ${sym}${savings.toFixed(2)}: a basic for a land that only fixes mana, to fit your budget.`,
    });
  }
  return { saved: stage.total - total, repairs };
}
