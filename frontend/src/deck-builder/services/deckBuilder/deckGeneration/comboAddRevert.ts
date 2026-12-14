// E1145: a card a combo pass seated for its combos (the combo audit's
// completions, the combo floor's seed: a repair of kind `comboAdd`) holds its
// slot only while one of those combos is whole. Later passes can break them:
// Krenko bracket 2's audit swapped Reckless Lackey for Kiki-Jiki ("Completes 2
// more combos"), then bracket convergence cut Ashnod's Altar and Aggravated
// Assault, and the deck shipped a $17 Kiki-Jiki with no combo to finish.
//
// Run once, after the last pass that changes the deck. A combo add that is in
// no whole combo goes back to the card it replaced, when that card can still
// take the slot (`comboKept`); otherwise it leaves for the pool's best neutral
// filler that costs no more (`comboDropped`); when neither fits, it stays and
// the report says so (`comboResidual`). The add's repair line is rewritten
// each time, so the report names what the deck actually holds. A must-include
// is the player's and is never touched.
import { frontFaceName } from '@/lib/cards/card-text';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import type {
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  ScryfallCard,
} from '@/deck-builder/types';
import type { BracketGuard } from '../bracketGuard';
import type { BudgetTracker } from '../budgetTracker';
import { routeCardByType, stampRoleSubtypes } from '../categorize';
import { parsePrice } from '../costAnalyzer';
import { exceedsMaxPrice, fitsColorIdentity, isOwnedBudgetExempt } from '../deckFilters';
import { neutralFits, pickNeutralFiller, type NeutralGate } from './neutralFiller';
import { finalComboList } from './phaseDetectCombos';
import { markBanned, type GenerationState } from './state';

export interface ComboAddRevertContext {
  /** Every repair the report lists; the `comboAdd` ones are read and rewritten in place. */
  repairs: CoherenceRepair[];
  detectedCombos: DetectedCombo[] | undefined;
  scryfallCardMap: Map<string, ScryfallCard>;
  budgetTracker: BudgetTracker | null;
  bracketGuard?: BracketGuard;
  isSaltBlocked?: (name: string) => boolean;
  /** Generation-wide eligibility (synergy dependencies), as bracket convergence gets it. */
  cardAllowed?: (card: ScryfallCard) => boolean;
}

const isLand = (card: ScryfallCard) => getFrontFaceTypeLine(card).includes('Land');

/** What a card costs against the deck budget: an owned card the budget exempts costs 0. */
function budgetPrice(state: GenerationState, card: ScryfallCard): number {
  const { collectionNames } = state.context;
  return isOwnedBudgetExempt(card.name, collectionNames, state.cfg.ignoreOwnedBudget)
    ? 0
    : (parsePrice(getCardPrice(card, state.cfg.currency)) ?? 0);
}

/**
 * Whether `card` may stand in for `leaving` on price. The budget passes have run,
 * so under a deck budget it costs no more than the card leaving; under a price
 * ceiling it stays under it. An owned card the budget exempts passes both.
 */
export function revertPriceAllows(
  state: GenerationState,
  card: ScryfallCard,
  leaving: ScryfallCard
): boolean {
  const { collectionNames } = state.context;
  if (isOwnedBudgetExempt(card.name, collectionNames, state.cfg.ignoreOwnedBudget)) return true;
  if (exceedsMaxPrice(card, state.cfg.maxCardPrice, state.cfg.currency)) return false;
  return state.cfg.deckBudget == null || budgetPrice(state, card) <= budgetPrice(state, leaving);
}

/**
 * Under a bracket target, whether seating `name` would finish a combo whose
 * other pieces `held` already has: that could undo the bracket convergence
 * that broke the combo in the first place. With no target it never blocks.
 */
export function finishesCombo(
  state: GenerationState,
  name: string,
  held: ReadonlySet<string>
): boolean {
  if (state.cfg.targetBracket === undefined) return false;
  return state.combos.some((c) => {
    const cards = c.cards.map((p) => p.name);
    return cards.includes(name) && cards.every((n) => n === name || held.has(n));
  });
}

/** Reverts the combo adds no whole combo holds; returns the names it took out. */
export function revertBrokenComboAdds(
  state: GenerationState,
  ctx: ComboAddRevertContext
): string[] {
  const adds = ctx.repairs.filter((r) => r.kind === 'comboAdd');
  if (adds.length === 0) return [];
  const { commander, partnerCommander, colorIdentity } = state.context;
  const face = (n: string) => frontFaceName(n);
  const deckNames = () => {
    const names = new Set<string>();
    for (const c of [commander, partnerCommander, ...Object.values(state.categories).flat()]) {
      if (!c) continue;
      names.add(c.name);
      names.add(face(c.name));
    }
    return names;
  };
  const inWholeCombo = (name: string) =>
    (finalComboList(ctx.detectedCombos, state) ?? []).some(
      (dc) => dc.isComplete && dc.cards.some((n) => n === name || face(n) === face(name))
    );
  // The same gate bracket convergence's filler passes, plus what this late
  // pass owns: color, salt, the bracket ceiling, and a combo it would finish.
  const gate = (leaving: ScryfallCard): NeutralGate => ({
    cardAllowed: ctx.cardAllowed,
    powerNeutral: state.cfg.targetBracket !== undefined,
    priceOk: (card) => revertPriceAllows(state, card, leaving),
    extra: (card) =>
      !state.usedNames.has(card.name) &&
      fitsColorIdentity(card, colorIdentity) &&
      !ctx.bracketGuard?.exceedsCeiling(card.name) &&
      !ctx.isSaltBlocked?.(card.name) &&
      !finishesCombo(state, card.name, deckNames()),
  });

  const find = (name: string): { card: ScryfallCard; category: DeckCategory } | null => {
    for (const [cat, cards] of Object.entries(state.categories) as [
      DeckCategory,
      ScryfallCard[],
    ][]) {
      const card = cards.find((c) => c.name === name);
      if (card) return { card, category: cat };
    }
    return null;
  };
  const remove = (card: ScryfallCard, category: DeckCategory) => {
    state.categories[category] = state.categories[category].filter((c) => c !== card);
    state.usedNames.delete(card.name);
    state.usedNames.delete(face(card.name));
    const role = getCardRole(card.name);
    if (role && state.currentRoleCounts[role] > 0) state.currentRoleCounts[role]--;
    if (state.gameChangerNames.has(card.name) && state.gameChangerCount.value > 0)
      state.gameChangerCount.value--;
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget += budgetPrice(state, card);
    markBanned(state, card.name); // nothing after this seats it again
  };
  const add = (card: ScryfallCard) => {
    stampRoleSubtypes(card);
    routeCardByType(card, state.categories);
    state.usedNames.add(card.name);
    if (card.name.includes(' // ')) state.usedNames.add(face(card.name));
    const role = getCardRole(card.name);
    if (role) state.currentRoleCounts[role] = (state.currentRoleCounts[role] ?? 0) + 1;
    if (state.gameChangerNames.has(card.name)) {
      card.isGameChanger = true;
      state.gameChangerCount.value++;
    }
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget -= budgetPrice(state, card);
    ctx.bracketGuard?.record(card.name);
  };

  const reverted: string[] = [];
  for (const repair of adds) {
    const loc = find(repair.added);
    if (!loc || loc.card.isMustInclude || inWholeCombo(repair.added)) continue;
    const i = ctx.repairs.indexOf(repair);
    const brokeIt = `${repair.added} came in for ${repair.cut} as a combo piece, and later steps left it no combo to finish`;
    // The card it replaced, banned only by the pass that cut it (it was seated,
    // so no ban of the player's holds it). It goes back to the same kind of
    // slot: a combo piece routed into the lands (an MDFC) is a land slot.
    const slotIsLand = loc.category === 'lands';
    const before = ctx.scryfallCardMap.get(repair.cut);
    const back =
      before && isLand(before) === slotIsLand && neutralFits(state, before, gate(loc.card))
        ? before
        : null;
    // Filler fills a spell slot only: a land slot has no pool to draw from.
    const next =
      back ??
      (slotIsLand
        ? null
        : pickNeutralFiller(state, ctx.scryfallCardMap, gate(loc.card), getCardRole(repair.added)));
    if (!next) {
      ctx.repairs[i] = {
        ...repair,
        kind: 'comboResidual',
        reason: `Kept ${repair.added}: it came in for ${repair.cut} as a combo piece, later steps left it no combo to finish, and no card that fits could take its slot.`,
      };
      continue;
    }
    if (back) {
      state.bannedCards.delete(back.name);
      state.bannedCards.delete(face(back.name));
    }
    remove(loc.card, loc.category);
    add(next);
    reverted.push(repair.added);
    ctx.repairs[i] = back
      ? {
          cut: repair.added,
          added: back.name,
          kind: 'comboKept',
          reason: `Kept ${back.name}: ${brokeIt}.`,
        }
      : {
          // The net swap the deck holds: the card the combo add replaced, out
          // for the filler now in its slot. Take checks and Coach read `cut`.
          cut: repair.cut,
          added: next.name,
          kind: 'comboDropped',
          reason: `Swapped ${repair.cut} for ${next.name}: ${brokeIt}, so ${next.name} took its slot.`,
        };
  }
  return reverted;
}
