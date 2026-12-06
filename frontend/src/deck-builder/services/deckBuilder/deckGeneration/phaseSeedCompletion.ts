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
// - it is one or two pieces short (NEAR_MISS_MAX_MISSING, the bound the combo
//   detection lists a near-miss under). A seed further away is refused;
// - every piece clears the gates every other add path holds (banned, owned-only,
//   color, the user's caps, salt, the per-card price cap) and is not a land: the
//   land pass seats lands on its own terms;
// - the cuts are planned one after another on a working copy of the deck, so the
//   keeper (evictionKeeper.ts) and the role counts see each earlier planned swap.
//   A cut never takes a role below its target and never takes a piece of any seed,
//   a piece of a combo the deck holds whole (double-faced cards by their front
//   face), a must-include, a staple rock, or a card the page or the seeds single out
//   (singledOutBy, phaseSeedRoleRestore.ts: protection, free interaction, a theme or
//   high-synergy card, a card a build-around seed lifts, a land-side card). No legal
//   cut refuses the seed;
// - E1131: which legal card goes. A card in a role over its target goes first when
//   it is played no more often than the incoming piece; among those, and then among
//   the rest, the least-played card goes. Before this a card over target went first
//   whatever its rate: card draw over target put Demonic Tutor (32%) out for
//   Doomsday (13.5%) in Yuriko at "A few extra" while weaker cards sat elsewhere.
//   Play rates are the commander's page before the salt view (salt tolerance 3 adds
//   up to 60 points to a salty card), with a build-around pick at the rate it was
//   admitted at (cardInclusion, the keeper's own measure);
// - the seed is refused when the card that would go is played more than the
//   incoming piece and is either a staple (over STAPLE_INCLUSION_BAR) or a card kept
//   for what it is (a tutor, say) that the keeper lets go only because the piece is
//   that kind of card too. Doomsday is tagged a tutor, so the keeper alone would let
//   it take Demonic Tutor's slot;
// - Game Changers and the bracket ceiling count the whole plan, not each piece;
// - on a budget the swap may not take the deck past it, nor raise the total of a
//   deck already past it: no pass after this would buy it back;
// - at a numeric target bracket the swap may not lift the estimate past it. The
//   estimate reads what the final grade reads (average mana value, role counts, and
//   every combo the deck holds whole, those this step completed included); the
//   estimator does not use the deck score.
//
// E1131: a refused seed gives its slot to the next combo chooseSeeds reached (the
// fallbacks, in rank order). A seed is read from the combo itself, so one the
// detection listed under another id with the same cards is still completed; a card
// set is tried once. A slot still empty when the fallbacks run out is disclosed as a
// coherence finding naming the combo and why, and only those refusals count toward
// the report's budget and bracket skip counts.
import type {
  CoherenceFinding,
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  EDHRECCombo,
  EDHRECCommanderData,
  ScryfallCard,
} from '@/deck-builder/types';
import { frontFaceName, hasCardName } from '@/lib/cards/card-text';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { getCardRole, type RoleKey } from '@/deck-builder/services/tagger/client';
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
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketGuard } from '../bracketGuard';
import { cardInclusion, evictionKeeper, isKeptKind } from './evictionKeeper';
import type { ComboAuditResult } from './phaseComboAudit';
import { NEAR_MISS_MAX_MISSING, refreshComboCompleteness } from './phaseDetectCombos';
import { singledOutBy } from './phaseSeedRoleRestore';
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
  /** The commander's page before the salt view, which the cut's play rates read.
   *  Absent, the page the build holds. */
  unsaltedPage?: EDHRECCommanderData | null;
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
type Refusal =
  | { kind: 'too-far'; missing: number }
  | { kind: 'swaps' | 'no-cut' | 'game-changers' | 'budget' | 'bracket' }
  | {
      kind: 'cut-here' | 'cut-earlier' | 'over-budget' | 'over-price-cap' | 'settings' | 'stronger';
      card: string;
    };

/** Why a combo was left out, in the player's terms. */
function refusalReason(r: Refusal): string {
  switch (r.kind) {
    case 'too-far':
      return `it needs ${r.missing} cards the deck doesn't have, and the build only finishes a combo one or two cards short.`;
    case 'swaps':
      return `the build adds at most ${MAX_SEED_SWAPS} cards to finish combos, and this one needed more.`;
    case 'no-cut':
      return 'no card in the deck could make room for it.';
    case 'game-changers':
      return 'it would go past your Game Changer limit.';
    case 'budget':
      return 'it would go past your budget.';
    case 'bracket':
      return 'it would lift the deck past your target bracket.';
    case 'cut-here':
      return `${r.card} made room for another combo.`;
    case 'cut-earlier':
      return `${r.card} was cut earlier in the build.`;
    case 'over-budget':
      return `${r.card} costs more than your budget has left.`;
    case 'over-price-cap':
      return `${r.card} costs more than your price limit per card.`;
    case 'settings':
      return `${r.card} doesn't fit your settings.`;
    case 'stronger':
      return `it would replace ${r.card}, which more of this commander's decks play.`;
  }
}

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
  const inclusionOf = cardInclusion(ctx.unsaltedPage ?? state.edhrecData, state.seedAdmitInclusion);
  const singledOut = singledOutBy(state);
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
  // The combos this step completed, which the detection may not list.
  const completedHere: DetectedCombo[] = [];
  // Cards this step took out, so a later combo that needs one says so.
  const cutHere = new Set<string>();
  // Pieces of every combo the deck holds whole, read from the deck itself.
  const wholeComboPieces = (deck: Categories) => {
    const inDeck = deckNames(state, deck);
    const whole = state.combos.filter((c) => c.cards.every((p) => inDeck.has(p.name)));
    return new Set(whole.flatMap((c) => c.cards.map((p) => p.name)));
  };
  // The combos a deck holds whole, read from its cards (not stale flags): the
  // detected ones, the ones this step completed, and the seed being planned.
  const wholeIn = (deck: Categories, seed: DetectedCombo) => {
    const inDeck = deckNames(state, deck);
    const seen = new Set<string>();
    return [...(detectedCombos ?? []), ...completedHere, seed]
      .filter((d) => {
        const key = cardSetKey(d.cards);
        if (seen.has(key)) return false;
        seen.add(key);
        return d.cards.every((n) => inDeck.has(n));
      })
      .map((d) => ({ ...d, isComplete: true, missingCards: [] }));
  };

  function pieceNames(combo: EDHRECCombo): string[] {
    return combo.cards.map((c) => c.name);
  }

  // The card for a missing piece, or why the deck can't take it. A name in
  // `usedNames` but not in the deck was cut by the build: it is not taken back.
  function takeable(name: string): ScryfallCard | Refusal {
    if (cutHere.has(name)) return { kind: 'cut-here', card: name };
    if (usedNames.has(name)) return { kind: 'cut-earlier', card: name };
    const card = ctx.seedCards.get(name);
    const cap = budgetTracker?.getEffectiveCap(cfg.maxCardPrice) ?? cfg.maxCardPrice;
    const fit = seedPieceFits(state, name, card, cap, ctx.isSaltBlocked);
    if (fit === 'fits') return card!;
    if (fit === 'over-cap')
      return exceedsMaxPrice(card!, cfg.maxCardPrice, cfg.currency)
        ? { kind: 'over-price-cap', card: name }
        : { kind: 'over-budget', card: name };
    return { kind: 'settings', card: name };
  }

  // Plans one cut per add on a working copy, applying each swap before the next.
  // The keeper's blocked-add record is the plan's own until the plan commits.
  function planSwaps(
    adds: ScryfallCard[],
    own: ReadonlySet<string>
  ): { plan: Swap[]; working: Categories; blocked: Set<string> } | Refusal {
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
          if (singledOut(card)) continue;
          if (cfg.ownedQuotaProtects?.(card.name) || keeps(card, add)) continue;
          const role = countedRoleOf(card);
          const target = role ? state.roleTargets?.[role as RoleKey] : undefined;
          const over = target !== undefined && (counts.get(role!) ?? 0) > target;
          if (target !== undefined && !over && role !== addRole) continue;
          const incl = inclusionOf(card.name);
          // A role over target gives first, but only a card played no more often
          // than the piece coming in; the rest compete with every other cut.
          const tier = over && incl <= addIncl ? 0 : 1;
          if (!best || tier < best.tier || (tier === best.tier && incl < best.incl))
            best = { cut: card, category, tier, incl };
        }
      }
      if (!best) return { kind: 'no-cut' };
      // A staple, or a card kept for its kind that the keeper lets go only because
      // the piece is that kind too, leaves only for a piece played as often.
      if (
        best.incl > addIncl &&
        (best.incl > STAPLE_INCLUSION_BAR || (isKeptKind(best.cut) && isKeptKind(add)))
      )
        return { kind: 'stronger', card: best.cut.name };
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
      if (gcAfter > cfg.maxGameChangers) return { kind: 'game-changers' };
    }
    if (cfg.deckBudget != null) {
      const net = plan.reduce((sum, p) => sum + priceOf(p.add) - priceOf(p.cut), 0);
      const total = held().reduce((sum, c) => sum + priceOf(c), 0);
      if (net > 0 && total + net > cfg.deckBudget) return { kind: 'budget' };
    }
    if (typeof cfg.targetBracket === 'number') {
      // Every combo the planned deck holds whole counts, not just this seed: a piece
      // can complete another combo too.
      const before = estimate(categories, wholeIn(categories, seed));
      const next = estimate(after, wholeIn(after, seed));
      if (next > cfg.targetBracket && next > before) return { kind: 'bracket' };
    }
    const guard = bracketGuard?.clone();
    for (const { add } of plan) {
      if (guard?.exceedsCeiling(add.name)) return { kind: 'bracket' };
      guard?.record(add.name);
    }
    return null;
  }

  function commit({ add, cut, category }: Swap): void {
    categories[category] = categories[category].filter((c) => c !== cut);
    usedNames.delete(cut.name);
    usedNames.delete(frontFaceName(cut.name));
    cutHere.add(cut.name).add(frontFaceName(cut.name));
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
    if (missing.length > NEAR_MISS_MAX_MISSING) return { kind: 'too-far', missing: missing.length };
    if (swaps + missing.length > MAX_SEED_SWAPS) return { kind: 'swaps' };
    const adds: ScryfallCard[] = [];
    for (const name of missing) {
      const taken = takeable(name);
      if ('kind' in taken) return taken;
      adds.push(taken);
    }
    const planned = planSwaps(adds, new Set(pieceNames(combo)));
    if ('kind' in planned) return planned;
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
    completedHere.push(seed);
    return planned.plan;
  }

  let swaps = 0;
  let filled = 0;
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
    if (!Array.isArray(result)) {
      refused.push({ combo, why: result });
      continue;
    }
    swaps += result.length;
    filled++;
  }
  // Near-misses and the report read the deck as it now is. A completed seed the
  // detection never listed (its card set not among the detected combos) joins them.
  if (swaps > 0) {
    detectedCombos = refreshComboCompleteness(detectedCombos, state) ?? [];
    const known = new Set(detectedCombos.map((d) => cardSetKey(d.cards)));
    for (const seed of completedHere) {
      if (known.has(cardSetKey(seed.cards))) continue;
      known.add(cardSetKey(seed.cards));
      detectedCombos.push(seed);
    }
  }
  // The best-ranked refusals, one per slot no fallback filled. Only these count as
  // skipped: a fallback refused on the way to a slot that filled cost the deck nothing.
  for (const { combo, why } of refused.slice(0, Math.max(0, ctx.slots - filled))) {
    if (why.kind === 'budget' || why.kind === 'over-budget') budgetSkipped++;
    if (why.kind === 'bracket') bracketBlocked++;
    leftOut.push({
      kind: 'combo-left-out',
      severity: 'info',
      message: `Left out the ${pieceNames(combo).join(' + ')} combo: ${refusalReason(why)}`,
    });
  }
  return { detectedCombos, repairs, budgetSkipped, bracketBlocked, leftOut };
}
