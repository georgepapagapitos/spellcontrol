// Stage 5 of budget convergence (E1044), moved out of phaseBudgetConverge.ts.
// Still over once every spell swap is spent, a nonbasic land leaves for a
// cheaper one: an unpicked land from the land pass's spares that makes a color
// it made, or else a basic of the color the deck's spells need most per source.
// E561 holds up to a fifth of the budget for nonbasic lands, so a $25 deck can
// end $1-2 over while carrying $2-5 of them, and E1147's Atraxa $100 kept a $52
// Urborg and a $43 Nykthos over budget because this stage could not reach them.
//
// Which lands may go (E1147), mirroring the spell side, where a kept, protection
// or combo spell never goes in a plain build:
// - A land that only fixes mana goes first, for the value cut's small saving.
// - A land the deck's plan uses (landPlan.ts: Strip Mine in Zo-Zu, a fetch under
//   a landfall commander) or one the commander's page plays it for (EDHREC
//   synergy, Nykthos under a devotion commander) never goes in a plain build.
// - Any other land (a staple, a utility land, a wide fixer in 3+ colors) goes
//   only when it costs more than the budget's per-card share, the cap a pick
//   prices against at that budget (cardShareCap): Urborg at $100, never a $0.30
//   Command Tower.
// A must-include and an owned land the budget ignores never go. During a take
// (E1116) a land it keeps may go too, after the lands new to it and the last
// build's others, and a plan land only then.
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import type { GenerationState } from './state';
import type { BudgetConvergeContext } from './phaseBudgetConverge';
import { isTake, takeCutOrder } from './takeBudgetOrder';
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
import { cardShareCap } from '../budgetTracker';

/** At most this many nonbasics leave for cheaper lands (E1044): the last
 *  resort is a few lands, never the whole manabase. */
export const MAX_LAND_CUTS = 8;

/** EDHREC synergy at which the commander's page reads a land as part of its
 *  strategy (the bar deckAnalyzer's protection uses for a spell). */
export const COMMANDER_LAND_SYNERGY = 0.25;

/** Slots a per-card share counts when no budget tracker gives the real number. */
const DEFAULT_SHARE_SLOTS = 99;

const BASIC_BY_COLOR: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

const TEMPO_RANK = { untapped: 0, conditional: 0, tapped: 1 } as const;

/** Why a land stays: the deck's plan uses it, it is a staple, wide fixer or
 *  utility land under the per-card share, or every basic it could go for is
 *  excluded. */
export type LandHeldWhy = 'plan' | 'staple' | 'fixer' | 'utility' | 'noBasic';

export interface LandHeld {
  name: string;
  price: number;
  /** What a basic in its place would save. */
  saving: number;
  why: LandHeldWhy;
  /** The per-card share a staple, fixer or utility land must cost more than. */
  cap: number;
}

export interface LandStageResult {
  saved: number;
  repairs: CoherenceRepair[];
  /** Lands still seated that a cheaper land could have replaced (the cut cap
   *  stopped it), value order: what a residual note may name. */
  left: Array<{ name: string; price: number }>;
  /** The priciest land the rules above kept, for the residual note. */
  held?: LandHeld;
  /** Some cheaper land (a spare or a basic) was there for a land it reached. */
  sawCheaper: boolean;
}

export async function runLandStage(
  state: GenerationState,
  ctx: BudgetConvergeContext,
  stage: {
    total: number;
    /** The saving a land leaves for (the value cut's floor). */
    minSavings: number;
    /** How many lands this call may still cut (a take's passes share MAX_LAND_CUTS). */
    maxCuts?: number;
    commanders: ScryfallCard[];
    isBudgetExempt: (card: ScryfallCard) => boolean;
  }
): Promise<LandStageResult> {
  const repairs: CoherenceRepair[] = [];
  let total = stage.total;
  const { rank, tiers } = takeCutOrder(state);
  const take = isTake(state);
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
  const needOf = (color: string) => pipsOf(color) / Math.max(1, sourcesOf(color));
  const madeColors = (l: ScryfallCard) =>
    producedManaColors(l, identity).filter((c) => identity.has(c));
  // The basics a land could go for, the color its spells need most first: its
  // own colors, then the deck's others. None the player excluded or banned.
  const basicsFor = (land: ScryfallCard): string[] => {
    if (identity.size === 0) return state.bannedCards.has('Wastes') ? [] : ['Wastes'];
    const byNeed = (colors: string[]) => [...colors].sort((a, b) => needOf(b) - needOf(a));
    const names = [...byNeed(madeColors(land)), ...byNeed([...identity])].map(
      (c) => BASIC_BY_COLOR[c]
    );
    return [...new Set(names)].filter((n) => n && !state.bannedCards.has(n));
  };
  // In three colors or more, the lands that reach most of them are the
  // manabase: Atraxa 25 traded Command Tower, Exotic Orchard, Path of
  // Ancestry and Evolving Wilds for basics in this stage's first run.
  const isWideFixer = (l: ScryfallCard): boolean =>
    identity.size >= 3 &&
    (madeColors(l).length >= 3 || /\bsearch your library for\b/i.test(l.oracle_text ?? ''));
  const landPage = new Map((state.edhrecData?.cardlists.lands ?? []).map((c) => [c.name, c]));
  const inclusionOf = (l: ScryfallCard) => landPage.get(l.name)?.inclusion ?? 0;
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
  const kindOf = (l: ScryfallCard): LandHeldWhy | 'fix' => {
    if (planJobServed(l, plan) || (landPage.get(l.name)?.synergy ?? 0) >= COMMANDER_LAND_SYNERGY)
      return 'plan';
    if (inclusionOf(l) >= STAPLE_INCLUSION_BAR) return 'staple';
    if (isWideFixer(l)) return 'fixer';
    return onlyFixes(l) ? 'fix' : 'utility';
  };
  const shareCap = cardShareCap(
    ctx.deckBudget,
    ctx.budgetTracker?.totalSlots ?? DEFAULT_SHARE_SLOTS
  );
  const priceOf = (c: ScryfallCard): number | null =>
    isOwnedBudgetExempt(c.name, state.context.collectionNames, ctx.ignoreOwnedBudget)
      ? 0
      : parsePrice(getCardPrice(c, ctx.currency));
  const seated = () =>
    new Set(
      Object.values(state.categories)
        .flat()
        .map((c) => c.name)
    );
  let sawCheaper = false;

  type Swap = { card: ScryfallCard; savings: number; basic: boolean };
  // A cheaper land in its place: an unpicked land that makes a color the cut
  // one made (any of the deck's colors for one that made none), or a basic.
  // E1147: while the deck is over budget the saving decides. A spare goes in
  // when the deck reaches the budget with it (among those, one not slower,
  // then the cheapest), or when it saves what the basic does within a cent; a
  // $25 deck took duals for duals and ended further over than with basics.
  const replacementFor = async (
    land: ScryfallCard,
    price: number,
    total: number
  ): Promise<{ swap: Swap | null; noBasic: boolean }> => {
    const floor = stage.minSavings;
    const made = madeColors(land);
    const inDeck = seated();
    const fits = (s: ScryfallCard) => {
      const p = priceOf(s);
      return (
        p != null &&
        p < price &&
        !inDeck.has(s.name) &&
        !state.usedNames.has(s.name) &&
        !state.bannedCards.has(s.name) &&
        !state.gameChangerNames.has(s.name) &&
        !ctx.isSaltBlocked?.(s.name) &&
        (made.length === 0 || madeColors(s).some((c) => made.includes(c)))
      );
    };
    const savingOf = (s: ScryfallCard) => price - (priceOf(s) ?? price);
    const cheaper = (ctx.landSpares ?? []).filter(fits);
    if (cheaper.length > 0) sawCheaper = true;
    const enough = cheaper.filter((s) => savingOf(s) >= floor);
    const slower = (s: ScryfallCard) => TEMPO_RANK[tappedKind(s)] > TEMPO_RANK[tappedKind(land)];
    const reaching = enough
      .filter((s) => !exceedsBudget(total - savingOf(s), ctx.deckBudget))
      .sort((a, b) => Number(slower(a)) - Number(slower(b)) || savingOf(b) - savingOf(a));
    const asSpare = (s: ScryfallCard): Swap => ({ card: s, savings: savingOf(s), basic: false });
    if (reaching[0]) return { swap: asSpare(reaching[0]), noBasic: false };
    const bestSaver = [...enough].sort((a, b) => savingOf(b) - savingOf(a))[0];
    let basic: Swap | null = null;
    const names = ctx.getBasicLand ? basicsFor(land) : [];
    for (const name of names) {
      const card = await ctx.getBasicLand!(name);
      if (!card) continue;
      const savings = price - (parsePrice(getCardPrice(card, ctx.currency)) ?? 0);
      if (savings > 0) sawCheaper = true;
      if (savings >= floor) basic = { card, savings, basic: true };
      break;
    }
    const noBasic = !!ctx.getBasicLand && names.length === 0;
    if (bestSaver && (!basic || savingOf(bestSaver) >= basic.savings - 0.01))
      return { swap: asSpare(bestSaver), noBasic };
    return { swap: basic, noBasic };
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
    .map((l) => ({
      land: l,
      kind: kindOf(l),
      price: parsePrice(getCardPrice(l, ctx.currency)) ?? 0,
    }))
    .filter((c) => c.price > 0)
    // Least play per dollar first, like the spell value cut; the lands that
    // only fix mana before the others, and a take's plan lands last.
    .sort(
      (a, b) =>
        rank(a.land) - rank(b.land) ||
        Number(a.kind !== 'fix') - Number(b.kind !== 'fix') ||
        Number(a.kind === 'plan') - Number(b.kind === 'plan') ||
        inclusionOf(a.land) / a.price - inclusionOf(b.land) / b.price ||
        b.price - a.price
    );
  const maxCuts = stage.maxCuts ?? MAX_LAND_CUTS;
  const sym = ctx.currency === 'EUR' ? '€' : '$';
  let landCuts = 0;
  const left: LandStageResult['left'] = [];
  let held: LandHeld | undefined;
  // Named only when a basic in its place would have saved the floor: the note
  // never points at a $0.10 land as what kept the deck over.
  // The one that would save the most (E1147): a $0.30 Command Tower named on a
  // deck $5.30 over read as the reason it was over.
  const hold = async (land: ScryfallCard, price: number, why: LandHeldWhy) => {
    if (price <= (held?.price ?? -1)) return;
    const basicName = why === 'noBasic' ? undefined : basicsFor(land)[0];
    const basic = basicName ? await ctx.getBasicLand?.(basicName) : null;
    const saving = price - (basic ? (parsePrice(getCardPrice(basic, ctx.currency)) ?? 0) : 0);
    if (saving >= stage.minSavings) held = { name: land.name, price, saving, why, cap: shareCap };
  };
  for (const { land, kind, price } of cuttableLands) {
    if (!exceedsBudget(total, ctx.deckBudget)) break;
    if (kind === 'plan' && !take) {
      await hold(land, price, 'plan');
      continue;
    }
    if (kind !== 'fix' && price <= shareCap) {
      await hold(land, price, kind);
      continue;
    }
    const { swap, noBasic } = await replacementFor(land, price, total);
    if (!swap) {
      if (noBasic) await hold(land, price, 'noBasic');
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
        ? `${saves}: a cheaper ${madeColors(swap.card).length >= 2 ? 'fixing ' : ''}land, to fit your budget.`
        : kind === 'fix'
          ? `${saves}: a basic for a land that only fixes mana, to fit your budget.`
          : `${saves}: a basic in place of a pricier land, to fit your budget.`,
    });
  }
  return { saved: stage.total - total, repairs, left, held, sawCheaper };
}
