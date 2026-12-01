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
import { markBanned, markUsed, protectedMustIncludeNames, type GenerationState } from './state';
import {
  comboSeedSliceCount,
  scoreSeedCombos,
  selectSeedCombos,
  type ComboSeedInput,
  type ScoredSeedCombo,
} from './comboSeeding';

const MAX_SEED_SWAPS = 4;
/** Fallback combos fetched past the slot count each round, and the rounds allowed. */
const SEED_FALLBACKS = 8;
const MAX_FETCH_ROUNDS = 3;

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

/** Names of the cards a deck holds, commanders included, double-faced cards by
 *  their front face too (a combo names one by its front face). Not `usedNames`:
 *  Smart Trim and the land squeeze leave a cut card's name there on purpose. */
export function deckNames(
  state: GenerationState,
  deck: Record<DeckCategory, ScryfallCard[]> = state.categories
): Set<string> {
  const { commander, partnerCommander } = state.context;
  const cards = [
    ...Object.values(deck).flat(),
    commander,
    ...(partnerCommander ? [partnerCommander] : []),
  ];
  return new Set(cards.flatMap((c) => [c.name, frontFaceName(c.name)]));
}

/**
 * Chooses the seeds (comboSeeding.ts) and fetches only the pieces that choice can
 * need, best-ranked combos first: the slot count plus SEED_FALLBACKS per round, at
 * most MAX_FETCH_ROUNDS rounds (30 combos at "Normal", 39 at "A few extra").
 * Selection walks combos in rank order and stops once the slots fill, so it reaches
 * a combo past a round only when every earlier one was ruled out; another round
 * then fetches the next block. The choice equals the one made with every piece
 * fetched unless three rounds still leave a slot open. A piece the deck held and
 * lost (in `usedNames`, no longer in the deck) is never taken: the build already
 * cut it.
 */
export async function chooseSeeds(
  state: GenerationState,
  input: Omit<ComboSeedInput, 'pieceFeasible'>,
  known: ReadonlyMap<string, ScryfallCard>,
  fetchCards: (names: string[]) => Promise<Map<string, ScryfallCard>>,
  isSaltBlocked?: (name: string) => boolean
): Promise<{ seeds: ScoredSeedCombo[]; seedCards: Map<string, ScryfallCard> }> {
  const ranked = scoreSeedCombos(input);
  const slots = comboSeedSliceCount(input.comboCount, input.deckSize);
  const live = deckNames(state);
  const seedCards = new Map<string, ScryfallCard>();
  const feasible = (n: string) =>
    live.has(n) ||
    (!state.usedNames.has(n) &&
      seedPieceFits(state, n, seedCards.get(n), state.cfg.maxCardPrice, isSaltBlocked) === 'fits');
  let seeds: ScoredSeedCombo[] = [];
  let reach = 0;
  for (let round = 0; round < MAX_FETCH_ROUNDS && reach < ranked.length; round++) {
    const block = ranked.slice(reach, reach + slots + SEED_FALLBACKS);
    reach += block.length;
    const toFetch = new Set<string>();
    for (const { combo } of block)
      for (const { name } of combo.cards) {
        if (seedCards.has(name) || live.has(name) || state.usedNames.has(name)) continue;
        const card = known.get(name);
        if (card) seedCards.set(name, card);
        else toFetch.add(name);
      }
    if (toFetch.size > 0) for (const [n, c] of await fetchCards([...toFetch])) seedCards.set(n, c);
    const reached = new Set(ranked.slice(0, reach).map((s) => s.combo.comboId));
    const combos = input.combos.filter((c) => reached.has(c.comboId));
    seeds = selectSeedCombos({ ...input, combos, pieceFeasible: feasible });
    if (seeds.length >= slots) break;
  }
  return { seeds, seedCards };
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
  // Pieces of every combo the deck holds whole, read from the deck itself.
  const wholeComboPieces = (deck: Categories) => {
    const inDeck = deckNames(state, deck);
    const whole = state.combos.filter((c) => c.cards.every((p) => inDeck.has(p.name)));
    return new Set(whole.flatMap((c) => c.cards.map((p) => p.name)));
  };
  // The detected combos a deck holds whole, read from its cards (not stale flags).
  const wholeIn = (deck: Categories) => {
    const inDeck = deckNames(state, deck);
    return detectedCombos!
      .filter((d) => d.cards.every((n) => inDeck.has(n)))
      .map((d) => ({ ...d, isComplete: true, missingCards: [] }));
  };

  // The card for a missing piece, or null when the deck can't take it. A name in
  // `usedNames` but not in the deck was cut by the build: it is not taken back.
  function takeable(name: string): ScryfallCard | null {
    if (usedNames.has(name)) return null;
    const card = ctx.seedCards.get(name);
    const cap = budgetTracker?.getEffectiveCap(cfg.maxCardPrice) ?? cfg.maxCardPrice;
    const fit = seedPieceFits(state, name, card, cap, ctx.isSaltBlocked);
    if (fit === 'over-cap') budgetSkipped++;
    return fit === 'fits' ? card! : null;
  }

  // Plans one cut per add on a working copy, applying each swap before the next.
  // The keeper's blocked-add record is the plan's own until the plan commits.
  function planSwaps(
    adds: ScryfallCard[]
  ): { plan: Swap[]; working: Categories; blocked: Set<string> } | null {
    const working = Object.fromEntries(
      Object.entries(categories).map(([cat, cards]) => [cat, [...cards]])
    ) as Categories;
    const blocked = new Set<string>();
    const keeps = evictionKeeper({ ...state, categories: working, keeperBlocked: blocked });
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
    return { plan, working, blocked };
  }

  // Whether the plan fits the Game Changer limit, the budget and the bracket.
  function fits(plan: Swap[], after: Categories): boolean {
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
      // Every combo the planned deck holds whole counts, not just this seed: a piece
      // can complete another combo too.
      const names = (deck: Categories) =>
        Object.values(deck)
          .flat()
          .map((c) => c.name);
      const before = estimate(names(categories), wholeIn(categories));
      const next = estimate(names(after), wholeIn(after));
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
    usedNames.delete(frontFaceName(cut.name));
    const cutRole = getCardRole(cut.name);
    if (cutRole && state.currentRoleCounts[cutRole] > 0) state.currentRoleCounts[cutRole]--;
    markBanned(state, cut.name); // the disclosed cut stays cut
    stampRoleSubtypes(add);
    routeCardByType(add, categories);
    markUsed(state, add.name);
    const addRole = getCardRole(add.name);
    if (addRole) state.currentRoleCounts[addRole] = (state.currentRoleCounts[addRole] ?? 0) + 1;
    if (!exempt(add.name)) budgetTracker?.deductCard(add);
    bracketGuard?.record(add.name);
  }

  let swaps = 0;
  for (const dc of seeds) {
    // What is missing, read from the deck as it now is (an earlier seed may have
    // seated a shared piece).
    const inDeck = deckNames(state);
    const missing = dc.cards.filter((n) => !inDeck.has(n));
    if (missing.length === 0 || swaps + missing.length > MAX_SEED_SWAPS) continue;
    const adds = missing.map(takeable);
    if (adds.some((c) => !c)) continue;
    const planned = planSwaps(adds as ScryfallCard[]);
    if (!planned || !fits(planned.plan, planned.working)) continue;
    const { plan } = planned;
    for (const n of planned.blocked) state.keeperBlocked.add(n);
    for (const swap of plan) {
      commit(swap);
      repairs.push({
        cut: swap.cut.name,
        added: swap.add.name,
        reason: `Swapped in ${swap.add.name}. Completes the ${dc.cards.join(' + ')} combo${dc.results[0] ? `: ${dc.results[0]}` : ''}.`,
      });
    }
    swaps += plan.length;
  }
  // Near-misses and the report read the deck as it now is.
  if (swaps > 0) detectedCombos = refreshComboCompleteness(detectedCombos, state);
  return { detectedCombos, repairs, budgetSkipped, bracketBlocked };
}
