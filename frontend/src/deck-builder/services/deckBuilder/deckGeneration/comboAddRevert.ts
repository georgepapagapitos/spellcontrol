// E1145: a card a combo pass seated for its combos (the combo audit's
// completions, the combo floor's seed: a repair marked `comboAdd`) holds its
// slot only while one of those combos is whole. Later passes can break them:
// Krenko bracket 2's audit swapped Reckless Lackey for Kiki-Jiki ("Completes 2
// more combos"), then bracket convergence cut Ashnod's Altar and Aggravated
// Assault, and the deck shipped a $17 Kiki-Jiki with no combo to finish.
//
// Run once, after the last pass that changes the deck. A combo add that is in
// no whole combo goes back to the card it replaced, when that card can still
// take the slot; otherwise it leaves for the pool's most-played eligible card
// that costs no more. Either way the add's repair line is rewritten to say so,
// so the report names the swap the deck actually holds.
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
import {
  constrainsToCollection,
  exceedsMaxPrice,
  fitsColorIdentity,
  isOwnedBudgetExempt,
  notInCollection,
  userCapsWithoutPrice,
  violatesUserCaps,
} from '../deckFilters';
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
}

/** Reverts the combo adds no whole combo holds; returns the names it took out. */
export function revertBrokenComboAdds(
  state: GenerationState,
  ctx: ComboAddRevertContext
): string[] {
  const adds = ctx.repairs.filter((r) => r.comboAdd);
  if (adds.length === 0) return [];
  const { commander, partnerCommander, colorIdentity, collectionNames } = state.context;
  const { currency, ignoreOwnedBudget, collectionStrategy } = state.cfg;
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
  // Under a bracket target, a card that would finish a combo now: seating one
  // could undo the bracket convergence that broke the combo in the first place.
  const completesCombo = (name: string) => {
    if (state.cfg.targetBracket === undefined) return false;
    const held = deckNames();
    return state.combos.some((c) => {
      const cards = c.cards.map((p) => p.name);
      return cards.includes(name) && cards.every((n) => n === name || held.has(n));
    });
  };
  const price = (card: ScryfallCard) =>
    isOwnedBudgetExempt(card.name, collectionNames, ignoreOwnedBudget)
      ? 0
      : (parsePrice(getCardPrice(card, currency)) ?? 0);
  const fits = (card: ScryfallCard, leaving: ScryfallCard) =>
    !state.usedNames.has(card.name) &&
    fitsColorIdentity(card, colorIdentity) &&
    !violatesUserCaps(card, userCapsWithoutPrice(state.cfg), collectionNames) &&
    !(constrainsToCollection(collectionStrategy) && notInCollection(card.name, collectionNames)) &&
    !ctx.bracketGuard?.exceedsCeiling(card.name) &&
    !ctx.isSaltBlocked?.(card.name) &&
    !completesCombo(card.name) &&
    !(
      !isOwnedBudgetExempt(card.name, collectionNames, ignoreOwnedBudget) &&
      exceedsMaxPrice(card, state.cfg.maxCardPrice, currency)
    ) &&
    // Under a deck budget, no dearer than the card leaving: the budget passes have run.
    (state.cfg.deckBudget == null || price(card) <= price(leaving));

  // The pool's most-played spell that fits and costs no more, never a combo piece.
  const filler = (leaving: ScryfallCard): ScryfallCard | null => {
    const pool = [...(state.edhrecData?.cardlists.allNonLand ?? [])].sort(
      (a, b) => b.inclusion - a.inclusion
    );
    for (const c of pool) {
      const card = ctx.scryfallCardMap.get(c.name);
      if (!card || state.bannedCards.has(c.name) || state.comboCardNames.has(c.name)) continue;
      if (getFrontFaceTypeLine(card).includes('Land')) continue;
      if (price(card) > price(leaving)) continue;
      if (fits(card, leaving)) return card;
    }
    return null;
  };

  const find = (name: string): { card: ScryfallCard; category: DeckCategory } | null => {
    for (const [cat, cards] of Object.entries(state.categories) as [
      DeckCategory,
      ScryfallCard[],
    ][]) {
      if (cat === 'lands') continue;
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
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget += price(card);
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
    if (ctx.budgetTracker) ctx.budgetTracker.remainingBudget -= price(card);
    ctx.bracketGuard?.record(card.name);
  };

  const reverted: string[] = [];
  for (const repair of adds) {
    const loc = find(repair.added);
    if (!loc || loc.card.isMustInclude || inWholeCombo(repair.added)) continue;
    // The card it replaced, banned only by the pass that cut it (it was seated,
    // so no ban of the player's holds it).
    const before = ctx.scryfallCardMap.get(repair.cut);
    const back =
      before && !getFrontFaceTypeLine(before).includes('Land') && fits(before, loc.card)
        ? before
        : null;
    const next = back ?? filler(loc.card);
    if (!next) continue;
    if (back) {
      state.bannedCards.delete(back.name);
      state.bannedCards.delete(face(back.name));
    }
    remove(loc.card, loc.category);
    add(next);
    reverted.push(repair.added);
    const i = ctx.repairs.indexOf(repair);
    ctx.repairs[i] = {
      cut: repair.added,
      added: next.name,
      reason: `${back ? `Kept ${back.name}` : `Swapped ${repair.added} for ${next.name}`}: ${repair.added} came in as a combo piece, and later steps left it no combo to finish.`,
    };
  }
  return reverted;
}
