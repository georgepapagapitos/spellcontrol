import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import type { GenerationState } from './state';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { parsePrice } from '../costAnalyzer';
import { isOwnedBudgetExempt } from '../deckFilters';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { cardShareCap, type BudgetTracker } from '../budgetTracker';

/** Why the land base ran out of nonbasics: the clause the note ends on. */
export type NonbasicShortfallReason =
  'repair' | 'price' | 'budget' | 'pricier' | 'landBudget' | 'collection' | 'pool';

export const REASON_CLAUSE: Record<NonbasicShortfallReason, string> = {
  repair: 'the deck check swapped a land that does not fit for a basic.',
  price: 'no fitting land under the price limit.',
  budget: 'no fitting land under the budget.',
  pricier: 'the land budget went to pricier lands.',
  landBudget: 'the budget left for lands ran out.',
  collection: 'no other fitting land in your collection.',
  pool: 'no other fitting land for this deck.',
};

/**
 * E1147: what the deck's land prices say about a budget shortfall. A fitting
 * land the land pass cleared and did not seat (its spares) is what "no fitting
 * land under the budget" denies, so the budget clause holds only when none of
 * them fits what is left of it. Atraxa $100 cut seven $0.26-0.61 duals to
 * basics under that clause while a $51.93 Urborg stayed.
 */
export interface LandPriceFacts {
  /** The cheapest fitting land left out, by what it costs against the budget;
   *  null when every fitting land is seated or none cleared the land pass. */
  cheapestLeftOut: number | null;
  /** The priciest seated nonbasic that costs more than that land. */
  pricierLand?: { name: string; price: number };
}

export function landPriceFacts(
  lands: readonly ScryfallCard[],
  spares: readonly ScryfallCard[],
  priceOf: (card: ScryfallCard) => number | null,
  rules: {
    /** A spare the deck could take (not a Game Changer, salt-blocked or free). */
    spareCounts?: (card: ScryfallCard) => boolean;
    /** A seated land the note may name (not a lock, a take's kept land or a
     *  cheap staple). */
    nameable?: (card: ScryfallCard) => boolean;
  } = {}
): LandPriceFacts {
  const seated = new Set(lands.map((l) => l.name));
  const prices = spares
    .filter((s) => !seated.has(s.name) && (rules.spareCounts?.(s) ?? true))
    .map(priceOf)
    .filter((p): p is number => p != null);
  if (prices.length === 0) return { cheapestLeftOut: null };
  const cheapestLeftOut = Math.min(...prices);
  let pricierLand: LandPriceFacts['pricierLand'];
  for (const l of lands) {
    if (l.type_line.includes('Basic') || !(rules.nameable?.(l) ?? true)) continue;
    const price = priceOf(l);
    if (price != null && price > cheapestLeftOut && price > (pricierLand?.price ?? -1))
      pricierLand = { name: l.name, price };
  }
  return { cheapestLeftOut, pricierLand };
}

/** landPriceFacts for a built deck (E1147): an owned land the budget ignores
 *  costs nothing and is no spare to count; a Game Changer or salt-blocked spare
 *  is no option; a lock, a take's kept land or a staple at or under the
 *  budget's per-card share (cardShareCap) is not where the land budget went. */
export function deckLandPriceFacts(
  state: Pick<GenerationState, 'context' | 'edhrecData' | 'gameChangerNames'>,
  o: {
    lands: readonly ScryfallCard[];
    spares: readonly ScryfallCard[];
    currency: 'USD' | 'EUR';
    ignoreOwnedBudget?: boolean;
    isSaltBlocked?: (name: string) => boolean;
    budgetTracker?: Pick<BudgetTracker, 'totalBudget' | 'totalSlots'> | null;
  }
): LandPriceFacts {
  const exempt = (c: ScryfallCard) =>
    isOwnedBudgetExempt(c.name, state.context.collectionNames, !!o.ignoreOwnedBudget);
  const priceOf = (c: ScryfallCard) => (exempt(c) ? 0 : parsePrice(getCardPrice(c, o.currency)));
  const inclusion = new Map(
    (state.edhrecData?.cardlists.lands ?? []).map((c) => [c.name, c.inclusion])
  );
  const share = o.budgetTracker
    ? cardShareCap(o.budgetTracker.totalBudget, o.budgetTracker.totalSlots)
    : Infinity;
  return landPriceFacts(o.lands, o.spares, priceOf, {
    spareCounts: (c) =>
      !exempt(c) && !state.gameChangerNames.has(c.name) && !o.isSaltBlocked?.(c.name),
    nameable: (c) =>
      !c.isMustInclude &&
      !c.mustIncludeSource &&
      !((inclusion.get(c.name) ?? 0) >= STAPLE_INCLUSION_BAR && (priceOf(c) ?? 0) <= share),
  });
}

/** The clause a reason ends the note on; the pricier one names the land. */
export function shortfallClause(
  reason: NonbasicShortfallReason,
  facts?: LandPriceFacts,
  currency: 'USD' | 'EUR' = 'USD'
): string {
  const land = facts?.pricierLand;
  if (reason !== 'pricier' || !land) return REASON_CLAUSE[reason];
  const sym = currency === 'EUR' ? '€' : '$';
  return `the land budget went to pricier lands such as ${land.name} (${sym}${land.price.toFixed(2)}).`;
}

/**
 * E552: the nonbasic land count is a target the land base can miss, and the
 * slot then goes to a basic. Name it once, from the final lands, so the
 * shortfall is disclosed instead of silent. It once fired only under a price
 * ceiling, so an owned-only build asked for 26 basics shipped 29 without a
 * word (Zo-Zu, 2026-10-12).
 */
export function buildNonbasicShortfallNote(params: {
  lands: readonly ScryfallCard[];
  /** The nonbasic count the land base was built to (the effective budget). */
  targetNonBasic: number;
  reason: NonbasicShortfallReason;
  facts?: LandPriceFacts;
  currency?: 'USD' | 'EUR';
}): string | undefined {
  const nonbasic = params.lands.filter((c) => !c.type_line.includes('Basic')).length;
  const short = Math.min(params.targetNonBasic, params.lands.length) - nonbasic;
  if (short <= 0) return undefined;
  const slots =
    short === 1 ? '1 nonbasic slot went to a basic' : `${short} nonbasic slots went to basics`;
  return `${slots}: ${shortfallClause(params.reason, params.facts, params.currency)}`;
}

const isBasicName = (name: string) =>
  /^(Snow-Covered )?(Plains|Island|Swamp|Mountain|Forest|Wastes)$/.test(name);

/** Land swaps the coherence repair made from a nonbasic to a basic. */
export function countRepairSwapsToBasic(repairs: readonly CoherenceRepair[] | undefined): number {
  return (repairs ?? []).filter((r) => isBasicName(r.added) && !isBasicName(r.cut)).length;
}

/**
 * The cause of a nonbasic shortfall, from what happened to this deck rather
 * than from which settings were on: a coherence repair that swapped nonbasics
 * for basics owns the slots it took; a price ceiling counts only when set; a
 * deck budget counts only when the deck's spend actually reached it, and then
 * (E1147) "no fitting land under the budget" only when no fitting land left out
 * fits what is left of it. When one does, the budget's land share is the cause:
 * spent on a pricier land when one is seated, else gone by the time the lands
 * were picked.
 */
export function nonbasicShortfallReason(params: {
  short: number;
  repairSwaps: number;
  cz: { deckBudget?: number | null; maxCardPrice?: number | null };
  ownedOnly: boolean;
  /** What the deck costs against the budget (owned-exempt cards left out). */
  spend: number;
  facts?: LandPriceFacts;
}): NonbasicShortfallReason {
  const { cz, facts } = params;
  if (params.repairSwaps >= params.short && params.repairSwaps > 0) return 'repair';
  if (cz.maxCardPrice != null) return 'price';
  if (cz.deckBudget != null && params.spend >= cz.deckBudget * 0.9) {
    // No spare left out says nothing on its own: spares leave out colorless-only
    // lands, and a land the budget pass cut is out of the deck but not a spare.
    if (facts?.cheapestLeftOut == null) return 'budget';
    // Over budget, a fitting land left out was no fit for "what is left": the
    // land share ran out, or went to a pricier land (Meren $25 said "no fitting
    // land under the budget" with $0.20 duals left out).
    if (params.spend <= cz.deckBudget && facts.cheapestLeftOut > cz.deckBudget - params.spend)
      return 'budget';
    return facts.pricierLand ? 'pricier' : 'landBudget';
  }
  if (params.ownedOnly) return 'collection';
  return 'pool';
}

/** How many nonbasic slots the final lands left short of the target. */
export function nonbasicShortfall(lands: readonly ScryfallCard[], targetNonBasic: number): number {
  const nonbasic = lands.filter((c) => !c.type_line.includes('Basic')).length;
  return Math.max(0, Math.min(targetNonBasic, lands.length) - nonbasic);
}

/** Nonbasic lands past the target: basic slots an owned-only build had no free basic for. */
export function nonbasicOverage(lands: readonly ScryfallCard[], targetNonBasic: number): number {
  return Math.max(0, lands.filter((c) => !c.type_line.includes('Basic')).length - targetNonBasic);
}

/** Why an owned-only land base ran nonbasics past the target. */
export const BASIC_SHORTFALL_CLAUSE = 'too few free basics in your collection.';

/** `landCountNote` with the shortfall clause appended when there is one. */
export function withNonbasicShortfall(
  landCountNote: string | undefined,
  lands: readonly ScryfallCard[],
  targetNonBasic: number,
  cz: { deckBudget?: number | null; maxCardPrice?: number | null },
  ownedOnly = false,
  what: {
    repairs?: readonly CoherenceRepair[];
    spend?: number;
    facts?: LandPriceFacts;
    currency?: 'USD' | 'EUR';
  } = {}
): string | undefined {
  const reason = nonbasicShortfallReason({
    short: nonbasicShortfall(lands, targetNonBasic),
    repairSwaps: countRepairSwapsToBasic(what.repairs),
    cz,
    ownedOnly,
    // Without a spend figure a deck budget is taken as binding, as before.
    spend: what.spend ?? Number.POSITIVE_INFINITY,
    facts: what.facts,
  });
  const over = ownedOnly ? nonbasicOverage(lands, targetNonBasic) : 0;
  const note =
    buildNonbasicShortfallNote({
      lands,
      targetNonBasic,
      reason,
      facts: what.facts,
      currency: what.currency,
    }) ??
    (over > 0
      ? `${over === 1 ? '1 basic slot went to a nonbasic land' : `${over} basic slots went to nonbasic lands`}: ${BASIC_SHORTFALL_CLAUSE}`
      : undefined);
  return note ? (landCountNote ? `${landCountNote} ${note}` : note) : landCountNote;
}
