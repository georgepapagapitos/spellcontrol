// Stage 5 of budget convergence (E1044), moved out of phaseBudgetConverge.ts
// as it stood. Still over once every spell swap is spent. E561 holds up to a
// fifth of the budget for nonbasic lands, so a $25 deck can end $1-2 over while
// carrying $2-5 of them. As a last resort a nonbasic land leaves for a cheaper
// one: an unpicked fixing land that makes its colors (the land pass's spares),
// else a basic of the color the deck's spells need most per source. The lands
// go in value order, least play per dollar first, like the spell value cut.
// A land that only fixes mana goes first, for the value cut's small saving. A
// land doing the deck's plan (Strip Mine in Zo-Zu), a utility land, a staple
// land (40%+, Command Tower, the typed duals), a wide fixer in a 3+ color deck
// and any nonbasic in one color go after, and only for the same-role stages'
// full saving: E1147's Atraxa $100 kept a $52 Urborg and a $43 Nykthos over
// budget because this stage could never reach them. A must-include and an
// owned land the budget ignores never go. During a take (E1116) a land it
// keeps may go too, after the lands new to it and the last build's others.
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import type { GenerationState } from './state';
import type { BudgetConvergeContext } from './phaseBudgetConverge';
import { takeCutOrder } from './takeBudgetOrder';
import { isUtilityLand as isTaggedUtilityLand } from '@/deck-builder/services/tagger/client';
import { exceedsBudget, isOwnedBudgetExempt } from '../deckFilters';
import { parsePrice } from '../costAnalyzer';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { isBasicLandName } from '@/lib/collection/allocations';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { isUtilityLand } from '../landUpgrades';
import { planJobServed, readDeckLandPlan } from '../landPlan';
import { tappedKind } from '../landPower';

/** At most this many nonbasics leave for cheaper lands (E1044): the last
 *  resort is a few lands, never the whole manabase. */
export const MAX_LAND_CUTS = 8;

const BASIC_BY_COLOR: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

const TEMPO_RANK = { untapped: 0, conditional: 0, tapped: 1 } as const;

export interface LandStageResult {
  saved: number;
  repairs: CoherenceRepair[];
  /** Lands still seated that a cheaper land could have replaced for the
   *  stage's saving (the cut cap stopped it, or it was asked not to cut),
   *  value order: what a residual note may name instead of "no cheaper
   *  alternative". */
  left: Array<{ name: string; price: number }>;
  /** E1147: the most a land swap the floors refused would have saved, for a
   *  land that only fixes mana and for any other land (0 when none was). */
  refused: { plain: number; guarded: number };
}

export async function runLandStage(
  state: GenerationState,
  ctx: BudgetConvergeContext,
  stage: {
    total: number;
    /** The saving a land that only fixes mana leaves for (the value cut's floor). */
    minSavings: number;
    /** The saving any other land leaves for (the same-role stages' floor). */
    guardedMinSavings: number;
    /** How many lands this call may still cut (a take's passes share MAX_LAND_CUTS). */
    maxCuts?: number;
    commanders: ScryfallCard[];
    isBudgetExempt: (card: ScryfallCard) => boolean;
  }
): Promise<LandStageResult> {
  const repairs: CoherenceRepair[] = [];
  let total = stage.total;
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
  const madeColors = (l: ScryfallCard) =>
    producedManaColors(l, identity).filter((c) => identity.has(c));
  const basicFor = (land: ScryfallCard): string => {
    if (identity.size === 0) return 'Wastes';
    const made = madeColors(land);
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
    (madeColors(l).length >= 3 || /\bsearch your library for\b/i.test(l.oracle_text ?? ''));
  const landInclusion = new Map(
    (state.edhrecData?.cardlists.lands ?? []).map((c) => [c.name, c.inclusion])
  );
  const inclusionOf = (l: ScryfallCard) => landInclusion.get(l.name) ?? 0;
  // A land that only makes the deck's colors (two or more of them), or a
  // fetch for a basic. Anything else it does (cycling, a Scion, a card, the
  // monarch) makes it a utility land: the first gate found Spawning Bed,
  // Cryptic Caves and Forgotten Cave swapped under an "only fixes mana" label.
  const onlyFixes = (l: ScryfallCard): boolean => {
    if (isTaggedUtilityLand(l.name) || isUtilityLand(l)) return false;
    const text = (l.oracle_text ?? '').toLowerCase();
    if (/\bsearch your library for a basic land\b/.test(text)) return true;
    if (/cycling|\bsacrifice\b|\bdraw\b|\bcreate\b/.test(text)) return false;
    return madeColors(l).length >= 2;
  };
  // The lands the deck plays for more than their colors: they leave only for a
  // real saving, never for pennies.
  const isGuarded = (l: ScryfallCard): boolean =>
    !onlyFixes(l) ||
    inclusionOf(l) >= STAPLE_INCLUSION_BAR ||
    isWideFixer(l) ||
    !!planJobServed(l, plan);
  const priceOf = (c: ScryfallCard): number | null =>
    isOwnedBudgetExempt(c.name, state.context.collectionNames, ctx.ignoreOwnedBudget)
      ? 0
      : parsePrice(getCardPrice(c, ctx.currency));
  const floorOf = (l: ScryfallCard) => (isGuarded(l) ? stage.guardedMinSavings : stage.minSavings);
  const seated = () =>
    new Set(
      Object.values(state.categories)
        .flat()
        .map((c) => c.name)
    );

  // A cheaper land in its place: an unpicked fixing land that makes a color the
  // cut one made (any of the deck's colors for one that made none), not slower
  // when one like that exists, or the basic the spells need most. E1147: while
  // the deck is over budget the saving decides. The fixing land wins only when
  // the deck reaches the budget with it, or it saves what the basic does within
  // a cent; a $25 deck took duals for duals and ended further over than with
  // basics. `under` is the best saving the floor refused.
  const replacementFor = async (
    land: ScryfallCard,
    price: number,
    total: number
  ): Promise<{
    swap: { card: ScryfallCard; savings: number; basic: boolean } | null;
    under: number;
  }> => {
    const floor = floorOf(land);
    const made = madeColors(land);
    const inDeck = seated();
    const fits = (s: ScryfallCard) => {
      const p = priceOf(s);
      return (
        p != null &&
        p < price &&
        !inDeck.has(s.name) &&
        !state.usedNames.has(s.name) &&
        !state.gameChangerNames.has(s.name) &&
        !ctx.isSaltBlocked?.(s.name) &&
        (made.length === 0 || madeColors(s).some((c) => made.includes(c)))
      );
    };
    const savingOf = (s: ScryfallCard) => price - (priceOf(s) ?? price);
    const spares = (ctx.landSpares ?? []).filter(fits);
    const enough = spares.filter((s) => savingOf(s) >= floor);
    const spare =
      enough.find((s) => TEMPO_RANK[tappedKind(s)] <= TEMPO_RANK[tappedKind(land)]) ?? enough[0];
    const basicCard = await ctx.getBasicLand?.(basicFor(land));
    const basicSavings = basicCard
      ? price - (parsePrice(getCardPrice(basicCard, ctx.currency)) ?? 0)
      : -Infinity;
    const under = Math.max(
      0,
      ...spares.map(savingOf).filter((v) => v < floor),
      basicSavings < floor ? basicSavings : 0
    );
    const fromSpare = spare && { card: spare, savings: savingOf(spare), basic: false };
    const fromBasic =
      basicCard && basicSavings >= floor
        ? { card: basicCard, savings: basicSavings, basic: true }
        : null;
    if (fromSpare && fromBasic) {
      const reaches = !exceedsBudget(total - fromSpare.savings, ctx.deckBudget);
      const asMuch = fromSpare.savings >= fromBasic.savings - 0.01;
      return { swap: reaches || asMuch ? fromSpare : fromBasic, under };
    }
    return { swap: fromSpare ?? fromBasic, under };
  };

  const cuttableLands = state.categories.lands
    .filter(
      (l) =>
        !isBasicLandName(l.name) &&
        !stage.isBudgetExempt(l) &&
        (!l.isMustInclude || rank(l) === 2) &&
        rank(l) < tiers.length && // a take's kept land only once its kept cards may go
        !ctx.mustIncludeNames.has(l.name.toLowerCase())
    )
    .map((l) => ({ land: l, price: parsePrice(getCardPrice(l, ctx.currency)) ?? 0 }))
    .filter((c) => c.price > 0)
    // Least play per dollar first, like the spell value cut; the lands that
    // only fix mana before the ones the deck plays for more.
    .sort(
      (a, b) =>
        rank(a.land) - rank(b.land) ||
        Number(isGuarded(a.land)) - Number(isGuarded(b.land)) ||
        inclusionOf(a.land) / a.price - inclusionOf(b.land) / b.price ||
        b.price - a.price
    );
  const maxCuts = stage.maxCuts ?? MAX_LAND_CUTS;
  const sym = ctx.currency === 'EUR' ? '€' : '$';
  let landCuts = 0;
  const left: LandStageResult['left'] = [];
  const refused = { plain: 0, guarded: 0 };
  for (const { land, price } of cuttableLands) {
    if (!exceedsBudget(total, ctx.deckBudget)) break;
    const { swap, under } = await replacementFor(land, price, total);
    if (!swap) {
      const kind = isGuarded(land) ? 'guarded' : 'plain';
      refused[kind] = Math.max(refused[kind], under);
      continue;
    }
    if (landCuts >= maxCuts) {
      left.push({ name: land.name, price });
      continue;
    }
    const idx = state.categories.lands.indexOf(land);
    state.categories.lands[idx] = swap.basic ? { ...swap.card } : swap.card;
    state.usedNames.delete(land.name);
    state.usedNames.add(swap.card.name);
    total -= swap.savings;
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget += swap.savings;
    landCuts++;
    const saves = `Saves ${sym}${swap.savings.toFixed(2)}`;
    repairs.push({
      cut: land.name,
      added: swap.card.name,
      reason: !swap.basic
        ? `${saves}: a cheaper fixing land, to fit your budget.`
        : onlyFixes(land)
          ? `${saves}: a basic for a land that only fixes mana, to fit your budget.`
          : `${saves}: a basic in place of a pricier land, to fit your budget.`,
    });
  }
  return { saved: stage.total - total, repairs, left, refused };
}
