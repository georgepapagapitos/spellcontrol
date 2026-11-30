// E1128: seed completion, the generator's last composition step. A seed is a combo
// the commander's decks play that this build should hold (comboSeeding.ts picks
// them at "Normal" and "A few extra"). It runs after every pass that can seat or
// cut a card on its own (surplus conversion, the whole-deck search, the budget last
// resort), so a seed the build holds by then is left exactly as it is, and nothing
// after this can cut a piece back out. Its pieces come from their own fetch
// (`seedCards`), so no earlier pass ever sees a card only a seed asked for.
//
// A seed still incomplete has its missing pieces swapped in whole, or the deck is
// not touched:
// - every piece clears the gates every other add path holds (banned, owned-only,
//   color, the user's caps, salt, the per-card price cap) and is not a land: the
//   land pass seats lands on its own terms;
// - the cuts are planned one after another on a working copy of the deck, so the
//   keeper (evictionKeeper.ts) and the role counts see each earlier planned swap.
//   A cut never takes a role below its target, prefers a role over its target,
//   and never takes a piece of any seed, a piece of a combo the deck holds whole
//   (double-faced cards by their front face), a must-include,
//   a staple rock or a protection piece. No legal cut refuses the seed;
// - Game Changers and the bracket ceiling count the whole plan, not each piece;
// - on a budget the swap may not take the deck past it, nor raise the total of a
//   deck already past it: no pass after this would buy it back;
// - at a numeric target bracket the swap may not lift the estimate past it.
//   The estimate here leaves out average mana value (NaN), so it can read a
//   step lower than the final grade on a fast deck.
import type {
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  ScryfallCard,
} from '@/deck-builder/types';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import {
  getCardRole,
  isFreeInteraction,
  readsAsProtection,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import {
  constrainsToCollection,
  exceedsMaxPrice,
  fitsColorIdentity,
  isOwnedBudgetExempt,
  notInCollection,
  userCapsWithoutPrice,
  violatesUserCaps,
} from '../deckFilters';
import { routeCardByType, stampRoleSubtypes } from '../categorize';
import { countedRoleOf } from '../commanderDeckAnalysis';
import { estimateBracket } from '../bracketEstimator';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketGuard } from '../bracketGuard';
import { evictionKeeper } from './evictionKeeper';
import type { ComboAuditResult } from './phaseComboAudit';
import { refreshComboCompleteness } from './phaseDetectCombos';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { markBanned, protectedMustIncludeNames, type GenerationState } from './state';

const MAX_SEED_SWAPS = 4;

export interface SeedCompletionContext {
  /** The seeded combos, best first. */
  seedComboIds: readonly string[];
  detectedCombos: DetectedCombo[] | undefined;
  /** The seed pieces, fetched for this step only (deckGenerator.ts). */
  seedCards: ReadonlyMap<string, ScryfallCard>;
  budgetTracker: BudgetTracker | null;
  bracketGuard: BracketGuard | undefined;
  isSaltBlocked?: (name: string) => boolean;
}

type Categories = Record<DeckCategory, ScryfallCard[]>;
interface Swap {
  add: ScryfallCard;
  cut: ScryfallCard;
  category: DeckCategory;
}

/**
 * Whether the deck can take a seed piece it doesn't hold: not banned, owned where
 * the build is owned-only, fetched, not a land, on color, under the salt cap, inside
 * the user's caps (the Game Changer limit included) and the per-card price `cap`.
 */
export function seedPieceFits(
  state: GenerationState,
  name: string,
  card: ScryfallCard | undefined,
  cap: number | null,
  isSaltBlocked?: (name: string) => boolean
): 'fits' | 'over-cap' | 'no' {
  const { cfg } = state;
  const { colorIdentity, collectionNames } = state.context;
  if (state.bannedCards.has(name)) return 'no';
  if (constrainsToCollection(cfg.collectionStrategy) && notInCollection(name, collectionNames))
    return 'no';
  if (!card || getFrontFaceTypeLine(card).includes('Land')) return 'no';
  if (!fitsColorIdentity(card, colorIdentity) || isSaltBlocked?.(name)) return 'no';
  if (violatesUserCaps(card, userCapsWithoutPrice(cfg), collectionNames)) return 'no';
  if (isOwnedBudgetExempt(name, collectionNames, cfg.ignoreOwnedBudget)) return 'fits';
  return exceedsMaxPrice(card, cap, cfg.currency) ? 'over-cap' : 'fits';
}

export function seedCompletionPhase(
  state: GenerationState,
  ctx: SeedCompletionContext
): ComboAuditResult {
  const repairs: CoherenceRepair[] = [];
  let budgetSkipped = 0;
  let bracketBlocked = 0;
  let detectedCombos = ctx.detectedCombos;
  if (!detectedCombos || !state.edhrecData || ctx.seedComboIds.length === 0) {
    return { detectedCombos, repairs, budgetSkipped, bracketBlocked };
  }
  const { categories, usedNames, cfg } = state;
  const { commander, partnerCommander, collectionNames } = state.context;
  const { budgetTracker, bracketGuard } = ctx;
  const inclusion = new Map(
    state.edhrecData.cardlists.allNonLand.map((c) => [c.name, c.inclusion])
  );
  const mustInclude = protectedMustIncludeNames(state);
  const exempt = (name: string) =>
    isOwnedBudgetExempt(name, collectionNames, cfg.ignoreOwnedBudget);
  const priceOf = (c: ScryfallCard) =>
    exempt(c.name) ? 0 : parseFloat(getCardPrice(c, cfg.currency) ?? '') || 0;
  const held = () => Object.values(categories).flat();
  const isGc = (name: string) => state.gameChangerNames.has(name);
  const commanderNames = [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])];
  const estimate = (names: string[], combos: DetectedCombo[]) =>
    estimateBracket(
      [...names, ...commanderNames],
      combos,
      NaN,
      undefined,
      undefined,
      state.gameChangerNames,
      commanderNames
    ).bracket;
  const seeds = ctx.seedComboIds
    .map((id) => detectedCombos!.find((d) => d.comboId === id))
    .filter((d): d is DetectedCombo => !!d);
  const seedPieces = new Set(seeds.flatMap((d) => d.cards));
  const commanders = [commander, ...(partnerCommander ? [partnerCommander] : [])];
  // Pieces of every combo the deck holds whole, read from the deck itself (a combo
  // names a double-faced card by its front face).
  const wholeComboPieces = (deck: Categories) => {
    const inDeck = new Set(
      [...Object.values(deck).flat(), ...commanders].flatMap((c) => [c.name, frontFaceName(c.name)])
    );
    const whole = state.combos.filter((c) => c.cards.every((p) => inDeck.has(p.name)));
    return new Set(whole.flatMap((c) => c.cards.map((p) => p.name)));
  };

  // The card for a missing piece, or null when the deck can't take it.
  function takeable(name: string): ScryfallCard | null {
    if (usedNames.has(name)) return null;
    const card = ctx.seedCards.get(name);
    const cap = budgetTracker?.getEffectiveCap(cfg.maxCardPrice) ?? cfg.maxCardPrice;
    const fit = seedPieceFits(state, name, card, cap, ctx.isSaltBlocked);
    if (fit === 'over-cap') budgetSkipped++;
    return fit === 'fits' ? card! : null;
  }

  // Plans one cut per add on a working copy, applying each swap before the next.
  function planSwaps(adds: ScryfallCard[]): Swap[] | null {
    const working = Object.fromEntries(
      Object.entries(categories).map(([cat, cards]) => [cat, [...cards]])
    ) as Categories;
    const keeps = evictionKeeper({ ...state, categories: working });
    const plan: Swap[] = [];
    for (const add of adds) {
      const counts = new Map<string, number>();
      for (const c of Object.values(working).flat()) {
        const role = countedRoleOf(c);
        if (role) counts.set(role, (counts.get(role) ?? 0) + 1);
      }
      const addRole = countedRoleOf(add);
      const whole = wholeComboPieces(working);
      let best: { cut: ScryfallCard; category: DeckCategory; tier: number; incl: number } | null =
        null;
      for (const category of Object.keys(working) as DeckCategory[]) {
        if (category === 'lands') continue;
        for (const card of working[category]) {
          if (seedPieces.has(card.name) || seedPieces.has(frontFaceName(card.name))) continue;
          if (whole.has(card.name) || whole.has(frontFaceName(card.name))) continue;
          if (mustInclude.has(card.name.toLowerCase())) continue;
          if (STAPLE_ROCK_NAMES.has(card.name)) continue;
          if (readsAsProtection(card) || isFreeInteraction(card)) continue;
          if (cfg.ownedQuotaProtects?.(card.name) || keeps(card, add)) continue;
          const role = countedRoleOf(card);
          const target = role ? state.roleTargets?.[role as RoleKey] : undefined;
          const over = target !== undefined && (counts.get(role!) ?? 0) > target;
          if (target !== undefined && !over && role !== addRole) continue;
          const tier = over ? 0 : 1;
          const incl = getByCardName(inclusion, card.name) ?? 0;
          if (!best || tier < best.tier || (tier === best.tier && incl < best.incl))
            best = { cut: card, category, tier, incl };
        }
      }
      if (!best) return null;
      const { cut, category } = best;
      working[category] = working[category].filter((c) => c !== cut);
      routeCardByType(add, working);
      plan.push({ add, cut, category });
    }
    return plan;
  }

  // Whether the plan fits the Game Changer limit, the budget and the bracket.
  function fits(plan: Swap[], dc: DetectedCombo): boolean {
    const gcIn = plan.filter((p) => isGc(p.add.name)).length;
    if (gcIn > 0 && cfg.maxGameChangers !== Infinity) {
      const gcAfter =
        held().filter((c) => isGc(c.name)).length +
        gcIn -
        plan.filter((p) => isGc(p.cut.name)).length;
      if (gcAfter > cfg.maxGameChangers) return false;
    }
    if (cfg.deckBudget != null) {
      const net = plan.reduce((sum, p) => sum + priceOf(p.add) - priceOf(p.cut), 0);
      const total = held().reduce((sum, c) => sum + priceOf(c), 0);
      if (net > 0 && total + net > cfg.deckBudget) {
        budgetSkipped++;
        return false;
      }
    }
    if (typeof cfg.targetBracket === 'number') {
      const names = held().map((c) => c.name);
      const whole = detectedCombos!.filter((d) => d.isComplete);
      const cuts = new Set(plan.map((p) => p.cut.name));
      const after = [...names.filter((n) => !cuts.has(n)), ...plan.map((p) => p.add.name)];
      const before = estimate(names, whole);
      const next = estimate(after, [...whole, { ...dc, isComplete: true, missingCards: [] }]);
      if (next > cfg.targetBracket && next > before) {
        bracketBlocked++;
        return false;
      }
    }
    const guard = bracketGuard?.clone();
    for (const { add } of plan) {
      if (guard?.exceedsCeiling(add.name)) {
        bracketBlocked++;
        return false;
      }
      guard?.record(add.name);
    }
    return true;
  }

  function commit({ add, cut, category }: Swap): void {
    categories[category] = categories[category].filter((c) => c !== cut);
    usedNames.delete(cut.name);
    const cutRole = getCardRole(cut.name);
    if (cutRole && state.currentRoleCounts[cutRole] > 0) state.currentRoleCounts[cutRole]--;
    markBanned(state, cut.name); // the disclosed cut stays cut
    stampRoleSubtypes(add);
    routeCardByType(add, categories);
    usedNames.add(add.name);
    const addRole = getCardRole(add.name);
    if (addRole) state.currentRoleCounts[addRole] = (state.currentRoleCounts[addRole] ?? 0) + 1;
    if (!exempt(add.name)) budgetTracker?.deductCard(add);
    bracketGuard?.record(add.name);
  }

  let swaps = 0;
  for (const dc of seeds) {
    if (dc.isComplete) continue;
    const missing = dc.missingCards.filter((n) => !usedNames.has(n));
    if (missing.length === 0 || swaps + missing.length > MAX_SEED_SWAPS) continue;
    const adds = missing.map(takeable);
    if (adds.some((c) => !c)) continue;
    const plan = planSwaps(adds as ScryfallCard[]);
    if (!plan || !fits(plan, dc)) continue;
    for (const swap of plan) {
      commit(swap);
      repairs.push({
        cut: swap.cut.name,
        added: swap.add.name,
        reason: `Swapped in ${swap.add.name}. Completes the ${dc.cards.join(' + ')} combo${dc.results[0] ? `: ${dc.results[0]}` : ''}.`,
      });
    }
    swaps += plan.length;
    dc.isComplete = true;
    dc.missingCards = [];
  }
  // Near-misses and the report read the deck as it now is.
  if (swaps > 0) detectedCombos = refreshComboCompleteness(detectedCombos, state);
  return { detectedCombos, repairs, budgetSkipped, bracketBlocked };
}
