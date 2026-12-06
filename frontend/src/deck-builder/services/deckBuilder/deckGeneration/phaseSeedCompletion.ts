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
//   A cut never takes a role below its target and never takes a piece of any seed,
//   a piece of a combo the deck holds whole (double-faced cards by their front
//   face), a must-include, a staple rock or a protection piece. No legal cut
//   refuses the seed;
// - E1131: the cut is the least-played legal card. A card in a role over its
//   target goes first only when it is played no more often than the incoming
//   piece: before that rule, card draw over target put Demonic Tutor (32%) out
//   for Doomsday (13.5%) in Yuriko at "A few extra" while weaker cards sat
//   elsewhere. Doomsday is itself tagged a tutor, so "keep a tutor unless a
//   tutor replaces it" would not have held that cut;
// - Game Changers and the bracket ceiling count the whole plan, not each piece;
// - on a budget the swap may not take the deck past it, nor raise the total of a
//   deck already past it: no pass after this would buy it back;
// - at a numeric target bracket the swap may not lift the estimate past it. The
//   estimate reads the deck's average mana value and role counts, as the final
//   grade does; it leaves out the deck score (computed after this step), so it
//   can still read a step apart from the final grade on a borderline deck.
//
// E1131: a refused seed gives its slot to the next combo chooseSeeds reached (the
// fallbacks, in rank order), and the seed is read from the combo itself, so a seed
// the combo detection dropped (three or more pieces missing, or a duplicate card
// set under another id) is still completed. A slot still empty when the fallbacks
// run out is disclosed as a coherence finding naming the combo and why.
import type {
  CoherenceFinding,
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  EDHRECCombo,
  ScryfallCard,
} from '@/deck-builder/types';
import { frontFaceName, getByCardName, hasCardName } from '@/lib/cards/card-text';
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
import { computeRoleCounts, countedRoleOf } from '../commanderDeckAnalysis';
import { calculateStats } from '../deckStats';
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
  /** The seeds, best first, then the fallbacks a refused seed falls through to. */
  candidates: readonly EDHRECCombo[];
  /** How many of the candidates the deck should hold whole: the seeds chosen. */
  slots: number;
  detectedCombos: DetectedCombo[] | undefined;
  /** The seed pieces, fetched for this step only (deckGenerator.ts). */
  seedCards: ReadonlyMap<string, ScryfallCard>;
  budgetTracker: BudgetTracker | null;
  bracketGuard: BracketGuard | undefined;
  isSaltBlocked?: (name: string) => boolean;
}

export interface SeedCompletionResult extends ComboAuditResult {
  /** One finding per seed slot left empty: the combo and why it was left out. */
  leftOut: CoherenceFinding[];
}

type Categories = Record<DeckCategory, ScryfallCard[]>;
interface Swap {
  add: ScryfallCard;
  cut: ScryfallCard;
  category: DeckCategory;
}
type Refusal = 'swaps' | 'piece' | 'cut' | 'game-changers' | 'budget' | 'bracket';

const REFUSAL_REASON: Record<Refusal, string> = {
  swaps: 'it needs more swaps than the build makes for combos.',
  piece: "one of its pieces doesn't fit your settings.",
  cut: 'no card in the deck could make room for it.',
  'game-changers': 'it would go past your Game Changer limit.',
  budget: 'it would go past your budget.',
  bracket: 'it would lift the deck past your target bracket.',
};

/** A seed read as the combo detection would list it (phaseDetectCombos.ts). */
function asDetected(combo: EDHRECCombo, missingCards: string[] = []): DetectedCombo {
  return {
    comboId: combo.comboId,
    cards: combo.cards.map((c) => c.name),
    results: combo.results,
    isComplete: missingCards.length === 0,
    missingCards,
    deckCount: combo.deckCount,
    bracket: combo.bracket,
    bracketTag: combo.bracketTag ?? null,
    cardCount: combo.cardCount,
  };
}

const cardSetKey = (cards: readonly string[]) => [...cards].sort().join('|');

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
 * cut it. `fallbacks` are the selectable combos past the seeds among those fetched,
 * in the same order: the completion's second choices (E1131).
 */
export async function chooseSeeds(
  state: GenerationState,
  input: Omit<ComboSeedInput, 'pieceFeasible'>,
  known: ReadonlyMap<string, ScryfallCard>,
  fetchCards: (names: string[]) => Promise<Map<string, ScryfallCard>>,
  isSaltBlocked?: (name: string) => boolean
): Promise<{
  seeds: ScoredSeedCombo[];
  fallbacks: ScoredSeedCombo[];
  seedCards: Map<string, ScryfallCard>;
}> {
  const ranked = scoreSeedCombos(input);
  const slots = comboSeedSliceCount(input.comboCount, input.deckSize);
  const live = deckNames(state);
  const seedCards = new Map<string, ScryfallCard>();
  const feasible = (n: string) =>
    live.has(n) ||
    (!state.usedNames.has(n) &&
      seedPieceFits(state, n, seedCards.get(n), state.cfg.maxCardPrice, isSaltBlocked) === 'fits');
  let selected: ScoredSeedCombo[] = [];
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
    selected = selectSeedCombos({ ...input, combos, pieceFeasible: feasible }, Infinity);
    if (selected.length >= slots) break;
  }
  return { seeds: selected.slice(0, slots), fallbacks: selected.slice(slots), seedCards };
}

export function seedCompletionPhase(
  state: GenerationState,
  ctx: SeedCompletionContext
): SeedCompletionResult {
  const repairs: CoherenceRepair[] = [];
  const leftOut: CoherenceFinding[] = [];
  let budgetSkipped = 0;
  let bracketBlocked = 0;
  let detectedCombos = ctx.detectedCombos;
  if (!state.edhrecData || ctx.slots === 0 || ctx.candidates.length === 0) {
    return { detectedCombos, repairs, budgetSkipped, bracketBlocked, leftOut };
  }
  const { categories, usedNames, cfg } = state;
  const { commander, partnerCommander, collectionNames } = state.context;
  const { budgetTracker, bracketGuard } = ctx;
  const inclusion = new Map(
    state.edhrecData.cardlists.allNonLand.map((c) => [c.name, c.inclusion])
  );
  const inclusionOf = (name: string) => getByCardName(inclusion, name) ?? 0;
  const mustInclude = protectedMustIncludeNames(state);
  const exempt = (name: string) =>
    isOwnedBudgetExempt(name, collectionNames, cfg.ignoreOwnedBudget);
  const priceOf = (c: ScryfallCard) =>
    exempt(c.name) ? 0 : parseFloat(getCardPrice(c, cfg.currency) ?? '') || 0;
  const held = () => Object.values(categories).flat();
  const isGc = (name: string) => state.gameChangerNames.has(name);
  const commanderNames = [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])];
  const estimate = (deck: Categories, combos: DetectedCombo[]) => {
    const cards = Object.values(deck).flat();
    return estimateBracket(
      [...cards.map((c) => c.name), ...commanderNames],
      combos,
      calculateStats(deck).averageCmc,
      undefined,
      state.roleTargets ? computeRoleCounts(cards).roleCounts : undefined,
      state.gameChangerNames,
      commanderNames
    ).bracket;
  };
  // The seeds' pieces: never cut while a seed waits its turn. A fallback adds its
  // own pieces while it is planned; one completed is then whole, and kept as such.
  const seedPieces = new Set(ctx.candidates.slice(0, ctx.slots).flatMap((c) => pieceNames(c)));
  // Pieces of every combo the deck holds whole, read from the deck itself.
  const wholeComboPieces = (deck: Categories) => {
    const inDeck = deckNames(state, deck);
    const whole = state.combos.filter((c) => c.cards.every((p) => inDeck.has(p.name)));
    return new Set(whole.flatMap((c) => c.cards.map((p) => p.name)));
  };
  // The detected combos a deck holds whole, read from its cards (not stale flags),
  // with the seed being planned when the detection didn't list its cards.
  const wholeIn = (deck: Categories, seed: DetectedCombo) => {
    const inDeck = deckNames(state, deck);
    const listed = detectedCombos ?? [];
    const known = new Set(listed.map((d) => cardSetKey(d.cards)));
    const combos = known.has(cardSetKey(seed.cards)) ? listed : [...listed, seed];
    return combos
      .filter((d) => d.cards.every((n) => inDeck.has(n)))
      .map((d) => ({ ...d, isComplete: true, missingCards: [] }));
  };

  function pieceNames(combo: EDHRECCombo): string[] {
    return combo.cards.map((c) => c.name);
  }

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
    adds: ScryfallCard[],
    own: ReadonlySet<string>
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
      const addIncl = inclusionOf(add.name);
      const whole = wholeComboPieces(working);
      let best: { cut: ScryfallCard; category: DeckCategory; tier: number; incl: number } | null =
        null;
      for (const category of Object.keys(working) as DeckCategory[]) {
        if (category === 'lands') continue;
        for (const card of working[category]) {
          if (hasCardName(seedPieces, card.name) || hasCardName(own, card.name)) continue;
          if (hasCardName(whole, card.name)) continue;
          if (mustInclude.has(card.name.toLowerCase())) continue;
          if (STAPLE_ROCK_NAMES.has(card.name)) continue;
          if (readsAsProtection(card) || isFreeInteraction(card)) continue;
          if (cfg.ownedQuotaProtects?.(card.name) || keeps(card, add)) continue;
          const role = countedRoleOf(card);
          const target = role ? state.roleTargets?.[role as RoleKey] : undefined;
          const over = target !== undefined && (counts.get(role!) ?? 0) > target;
          if (target !== undefined && !over && role !== addRole) continue;
          const incl = inclusionOf(card.name);
          // A role over target gives first, but never a card played more often than
          // the piece coming in: that card competes with the rest on inclusion.
          const tier = over && incl <= addIncl ? 0 : 1;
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

  // Why the plan doesn't fit the Game Changer limit, the budget or the bracket,
  // or null when it fits.
  function misfit(plan: Swap[], after: Categories, seed: DetectedCombo): Refusal | null {
    const gcIn = plan.filter((p) => isGc(p.add.name)).length;
    if (gcIn > 0 && cfg.maxGameChangers !== Infinity) {
      const gcAfter =
        held().filter((c) => isGc(c.name)).length +
        gcIn -
        plan.filter((p) => isGc(p.cut.name)).length;
      if (gcAfter > cfg.maxGameChangers) return 'game-changers';
    }
    if (cfg.deckBudget != null) {
      const net = plan.reduce((sum, p) => sum + priceOf(p.add) - priceOf(p.cut), 0);
      const total = held().reduce((sum, c) => sum + priceOf(c), 0);
      if (net > 0 && total + net > cfg.deckBudget) {
        budgetSkipped++;
        return 'budget';
      }
    }
    if (typeof cfg.targetBracket === 'number') {
      // Every combo the planned deck holds whole counts, not just this seed: a piece
      // can complete another combo too.
      const before = estimate(categories, wholeIn(categories, seed));
      const next = estimate(after, wholeIn(after, seed));
      if (next > cfg.targetBracket && next > before) {
        bracketBlocked++;
        return 'bracket';
      }
    }
    const guard = bracketGuard?.clone();
    for (const { add } of plan) {
      if (guard?.exceedsCeiling(add.name)) {
        bracketBlocked++;
        return 'bracket';
      }
      guard?.record(add.name);
    }
    return null;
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

  // Completes one combo, or says why it can't.
  function complete(combo: EDHRECCombo, missing: string[], swaps: number): Refusal | Swap[] {
    if (swaps + missing.length > MAX_SEED_SWAPS) return 'swaps';
    const adds = missing.map(takeable);
    if (adds.some((c) => !c)) return 'piece';
    const planned = planSwaps(adds as ScryfallCard[], new Set(pieceNames(combo)));
    if (!planned) return 'cut';
    const seed = asDetected(combo);
    const why = misfit(planned.plan, planned.working, seed);
    if (why) return why;
    for (const n of planned.blocked) state.keeperBlocked.add(n);
    const cards = seed.cards.join(' + ');
    for (const swap of planned.plan) {
      commit(swap);
      repairs.push({
        cut: swap.cut.name,
        added: swap.add.name,
        reason: `Swapped in ${swap.add.name}. Completes the ${cards} combo${seed.results[0] ? `: ${seed.results[0]}` : ''}.`,
      });
    }
    return planned.plan;
  }

  let swaps = 0;
  let filled = 0;
  const completed: EDHRECCombo[] = [];
  const refused: Array<{ combo: EDHRECCombo; why: Refusal }> = [];
  // A card set listed again under another id is the same combo: it fills no second
  // slot and is not tried twice.
  const tried = new Set<string>();
  for (const combo of ctx.candidates) {
    if (filled >= ctx.slots) break;
    const key = cardSetKey(pieceNames(combo));
    if (tried.has(key)) continue;
    tried.add(key);
    // What is missing, read from the deck as it now is (an earlier seed may have
    // seated a shared piece).
    const inDeck = deckNames(state);
    const missing = pieceNames(combo).filter((n) => !inDeck.has(n));
    if (missing.length === 0) {
      filled++;
      continue;
    }
    const result = complete(combo, missing, swaps);
    if (typeof result === 'string') {
      refused.push({ combo, why: result });
      continue;
    }
    swaps += result.length;
    filled++;
    completed.push(combo);
  }
  // Near-misses and the report read the deck as it now is. A completed seed the
  // detection never listed (its card set not among the detected combos) joins them.
  if (swaps > 0) {
    detectedCombos = refreshComboCompleteness(detectedCombos, state) ?? [];
    const known = new Set(detectedCombos.map((d) => cardSetKey(d.cards)));
    for (const combo of completed) {
      const seed = asDetected(combo);
      if (known.has(cardSetKey(seed.cards))) continue;
      known.add(cardSetKey(seed.cards));
      detectedCombos.push(seed);
    }
  }
  // The best-ranked refusals, one per slot no fallback filled.
  for (const { combo, why } of refused.slice(0, Math.max(0, ctx.slots - filled))) {
    leftOut.push({
      kind: 'combo-left-out',
      severity: 'info',
      message: `Left out the ${pieceNames(combo).join(' + ')} combo: ${REFUSAL_REASON[why]}`,
    });
  }
  return { detectedCombos, repairs, budgetSkipped, bracketBlocked, leftOut };
}
