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
//   detection lists a near-miss under). chooseSeeds never picks a combo further
//   from the deck than that, and one that drifts further (a fallback whose piece an
//   earlier completion cut) is refused;
// - every piece clears the gates every other add path holds (banned, owned-only,
//   color, the user's caps, salt, the per-card price cap) and is not a land: the
//   land pass seats lands on its own terms. The price gate here is the per-card
//   cap the user set, not the budget tracker's pacing cap: that one spreads money
//   over picks still to come, and this is the last pick. The budget itself is
//   held by the whole plan (below);
// - the cuts are planned one after another on a working copy of the deck, so the
//   keeper (evictionKeeper.ts) and the role counts see each earlier planned swap.
//   A cut never takes a role below its target and never takes a piece of a seed
//   still waiting its turn (E1135: a refused seed's pieces are let go), a piece of
//   a combo the deck holds whole (double-faced cards by their front face), a
//   must-include, a staple rock, protection, free interaction, or a card the keeper
//   holds against the piece. No legal cut refuses the seed;
// - E1131: which legal card goes. First a card in a role over its target, then any
//   other card, the least-played card first within each. The surplus of a role is
//   the cut the deck can best spare: Sythis at "A few extra" lost Replenish,
//   Starfield of Nyx and Ondu Spiritdancer while ramp and removal sat over target
//   when a card over target had to be played less than the piece. A card the page
//   or the seeds single out (singledOutBy, phaseSeedRoleRestore.ts: a theme or
//   high-synergy card, a card a build-around seed lifts, a land-side card) is
//   spared only when that costs nothing: the least-played of them goes instead of
//   the card chosen above whenever that card is played more. Sparing it outright
//   cost Yuriko at bracket 4 Roaming Throne (35.6%) for Agadeem's Awakening
//   (27.8%), and Talrand Thunderclap Drake (16.7%) for Sea Gate Restoration (9.0%),
//   both land-side cards. Making a singled-out card no cut at all refused
//   completions with nothing else to cut (Yuriko's Demonic Consultation + Thassa's
//   Oracle in a half-owned build).
//   That rule orders the cuts, and the first plan takes the first. When it is
//   refused (E1135, `plans`), a later plan takes a later cut in the same order: one
//   tied with the first choice (same tier, same rate) or one played less than the
//   piece. So when the first choice is a plain card, a singled-out card goes in a
//   later plan only when the piece is played more than it (it is never tied with a
//   plain card). When the first choice is itself singled out (played less than the
//   best plain card, though maybe more than the piece), another singled-out card at
//   its rate may go too, as the first choice could. Finishing a combo the build
//   chose is worth that card.
//   Play rates are the commander's page before the salt view (salt tolerance 3 adds
//   up to 60 points to a salty card), with a build-around pick at the rate it was
//   admitted at (cardInclusion, the keeper's own measure). The keeper and the
//   singled-out check read that same page: on the salted one Thassa's Oracle
//   (27.6%) read about 78 and the keeper let Demonic Tutor (32.4%) go for it;
// - two cards are passed over for the next one in that order, each when played more
//   than the piece: a card kept for what it is (a tutor, say), which the keeper lets
//   go only because the piece is that kind too (Doomsday, 13.5%, is no reason to
//   lose Demonic Tutor, 32.4%, though card draw sat over target), and a staple
//   (STAPLE_INCLUSION_BAR or more, the keeper's own bar). When every legal cut is
//   passed over or held by the keeper the seed is refused, naming the best of them.
//   A card the keeper holds against a piece is always played more than the piece,
//   so both refusals read the same (E1135). The sentence says where that rate comes
//   from: the commander's page, a build-around pick's admit rate, or a blended row;
// - Game Changers and the bracket ceiling count the whole plan, not each piece;
// - on a budget the swap may not take the deck past it, nor raise the total of a
//   deck already past it: no pass after this would buy it back;
// - at a numeric target bracket the swap may not lift the estimate past it. The
//   estimate reads average mana value, role counts, and every combo the deck holds
//   whole: the page's combos read from the cards, the detection's list and those
//   this step completed; the estimator does not use the deck score. The final list
//   joins the same page combos (finalComboList, phaseDetectCombos.ts), so the grade
//   counts no combo this estimate does not; it can count fewer (E1135). It drops a
//   combo with a banned piece, which this estimate counts, and it lists a template
//   combo as detection does (unverified, so not counted), where this estimate
//   counts the seed being planned and those this step completed as met.
// - the bracket guard's per-card ceilings (bracketGuard.ts) hold too, counted on the
//   planned deck and its commanders: a piece is refused only when the deck itself
//   would hold more of its kind than the ceiling. The guard's running count keeps
//   every card the build picked, cut ones too, so it is not read here (E1135).
// - E1135: a plan one of these four checks refuses is not the last word: the next
//   plan in the cut order is weighed the same way (`plans`), taking a cut tied with
//   the chosen one or one played less than the piece, never a card any rule above
//   protects. Krenko at a $50 budget left out Rising of the Day because the first of
//   four off-page cards at 0% was too cheap a cut, though the fourth paid for it.
//   A combo is weighed on MAX_PLANS plans at most, and on at most six whole-deck
//   estimates (MAX_REPLAN_ESTIMATES past the first plan): the walk is bounded
//   however many cuts tie.
//
// E1131: a refused seed gives its slot to the next combo chooseSeeds reached (the
// fallbacks, in rank order). A seed is read from the combo itself, so one the
// detection listed under another id with the same cards is still completed; a card
// set is tried once, except that (E1135) a seed refused for a cut held for another
// seed is tried again, before any fallback, once that seed is refused and lets it go.
// A slot still empty when the fallbacks run out is disclosed as a coherence finding
// naming the combo and why, the why read from the final deck with the pieces held
// when the build refused it (a later completion can cut the card a refusal named, or
// free budget), and only those refusals count toward the report's budget and
// bracket skip counts.
import type {
  CoherenceFinding,
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  EDHRECCombo,
  EDHRECCommanderData,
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
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketCeilings, BracketGuard } from '../bracketGuard';
import { cardInclusion, evictionKeeper, isKeptKind } from './evictionKeeper';
import type { ComboAuditResult } from './phaseComboAudit';
import { NEAR_MISS_MAX_MISSING, refreshComboCompleteness } from './phaseDetectCombos';
import { singledOutBy } from './phaseSeedRoleRestore';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { markBanned, markUsed, protectedMustIncludeNames, type GenerationState } from './state';
import {
  comboSeedSliceCount,
  fitWithinBracket,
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
  /** What the step weighed: plans, whole-deck bracket estimates and retries of a
   *  refused seed. Read by the tests and the live panel's dump only (E1135). */
  work: { plans: number; estimates: number; retries: number };
}

type Categories = Record<DeckCategory, ScryfallCard[]>;
interface Swap {
  add: ScryfallCard;
  cut: ScryfallCard;
  category: DeckCategory;
}
interface PlanTry {
  plan: Swap[];
  working: Categories;
}
/**
 * E1135: the most plans one combo is weighed on (`plans`), the planned one first, a
 * branch that ends with no plan counted as one. Each costs a copy of the deck and,
 * past the first add, a cut order; generation runs on phones. The panels needed four
 * at most (Krenko at a $50 budget: four off-page cards at 0%, the fourth the one it
 * could afford), so eight is twice that.
 */
const MAX_PLANS = 8;
/**
 * The most plans past the first one weighed with the bracket estimate and the
 * ceilings (the Game Changer limit and the budget are sums, checked on every plan).
 * Each costs an estimate of the whole deck: with the deck as it is (once) and the
 * first plan, a combo costs at most six. No panel deck needed one past the first.
 */
const MAX_REPLAN_ESTIMATES = 4;
/** Why the deck can't take a seed piece (seedPieceMisfit): none of them depends on
 *  what the deck holds, so none changes while the step runs. */
const PIECE_MISFITS = new Set([
  'cut-earlier',
  'not-owned',
  'not-found',
  'land',
  'off-color',
  'salt',
  'settings',
  'over-price-cap',
] as const);
type PieceMisfit = typeof PIECE_MISFITS extends Set<infer K> ? K : never;
type Refusal =
  | { kind: 'too-far'; missing: number }
  | { kind: 'swaps'; needs: number; used: number }
  | { kind: 'no-cut' | 'game-changers' | 'budget' | 'bracket' | 'tried-once' }
  | { kind: 'cut-here' | PieceMisfit; card: string }
  | { kind: 'stronger'; card: string; rate: RateSource }
  | { kind: 'ceiling'; card: string; of: keyof BracketCeilings };
/** Where the rate a cut is weighed at comes from (cardInclusion). */
type RateSource = 'page' | 'pick' | 'blend';

const CEILING_WORD: Record<keyof BracketCeilings, string> = {
  gameChangers: 'Game Changers',
  fastManaGameChangers: 'fast mana Game Changers',
  massLandDenial: 'mass land denial cards',
  extraTurns: 'extra turn cards',
  stax: 'stax pieces',
};

/** Why a combo was left out, in the player's terms. */
function refusalReason(r: Refusal): string {
  switch (r.kind) {
    case 'too-far':
      return `it needs ${r.missing} cards the deck doesn't have, and the build only finishes a combo one or two cards short.`;
    case 'swaps':
      return r.used > 0
        ? `the build adds at most ${MAX_SEED_SWAPS} cards to finish combos, ${r.used} went to other combos, and this one needed ${r.needs}.`
        : `it needs ${r.needs} cards, and the build adds at most ${MAX_SEED_SWAPS} to finish combos.`;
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
    case 'not-owned':
      return `${r.card} isn't in your collection.`;
    case 'not-found':
      return `${r.card} couldn't be loaded.`;
    case 'land':
      return `${r.card} is a land, and the build picks its lands in a step of their own.`;
    case 'off-color':
      return `${r.card} is outside your commander's colors.`;
    case 'salt':
      return `${r.card} is saltier than your salt setting allows.`;
    case 'over-price-cap':
      return `${r.card} costs more than your price limit per card.`;
    case 'settings':
      return `${r.card} doesn't fit your settings.`;
    case 'stronger':
      // The card's rate is higher than the piece's in every case. Only a page rate
      // is a share of this commander's decks.
      if (r.rate === 'pick')
        return `it would replace ${r.card}, which plays with the cards you built around.`;
      if (r.rate === 'blend') return `it would replace ${r.card}, which the build rates higher.`;
      return `it would replace ${r.card}, which more of this commander's decks play.`;
    case 'ceiling':
      // Counted on the planned deck: the deck would hold more than the ceiling.
      return `with ${r.card}, the deck would hold more ${CEILING_WORD[r.of]} than your target bracket allows.`;
    case 'tried-once':
      return "it didn't fit until another combo was finished, and finishing a combo doesn't send the build back to one it left out.";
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
 * Why the deck can't take a seed piece it doesn't hold, or null when it can: not
 * banned, owned where the build is owned-only, fetched, not a land, on color, under
 * the salt cap, inside the user's caps (the Game Changer limit included) and the
 * per-card price cap. A banned piece reads as cut earlier: the player's own bans
 * never get this far (scoreSeedCombos drops a combo with a piece banned when the
 * seed input was taken, after applyBans), so a ban here is a pass's cut.
 */
export function seedPieceMisfit(
  state: GenerationState,
  name: string,
  card: ScryfallCard | undefined,
  isSaltBlocked?: (name: string) => boolean
): PieceMisfit | null {
  const { cfg } = state;
  const { colorIdentity, collectionNames } = state.context;
  if (state.bannedCards.has(name)) return 'cut-earlier';
  if (constrainsToCollection(cfg.collectionStrategy) && notInCollection(name, collectionNames))
    return 'not-owned';
  if (!card) return 'not-found';
  if (getFrontFaceTypeLine(card).includes('Land')) return 'land';
  if (!fitsColorIdentity(card, colorIdentity)) return 'off-color';
  if (isSaltBlocked?.(name)) return 'salt';
  if (violatesUserCaps(card, userCapsWithoutPrice(cfg), collectionNames)) return 'settings';
  if (isOwnedBudgetExempt(name, collectionNames, cfg.ignoreOwnedBudget)) return null;
  return exceedsMaxPrice(card, cfg.maxCardPrice, cfg.currency) ? 'over-price-cap' : null;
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
 * cut it. `fallbacks` are the other combos among those fetched that pass the
 * per-combo rules, in rank order: the completion's second choices (E1131).
 *
 * E1135: only the seeds share the cumulative bracket check. A fallback stands in
 * for a refused seed, so judging it with every seed still counted starved it of
 * the room the refused seed held. The completion's own checks decide each fallback
 * on the real deck: the bracket estimate, the bracket guard's ceilings and the
 * Game Changer limit.
 *
 * E1131: a combo more than NEAR_MISS_MAX_MISSING pieces short of the deck as it is
 * now is dropped before anything counts it. The scoring reads the cards seated
 * before the build, so such a combo used to take a slot, end the fetch rounds early
 * and use up the bracket room, and then the completion refused it. Whenever every
 * seed the old choice made was within reach, the choice is the same; when one was
 * not, its slot and its bracket room go to the next combo in rank order.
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
  /** E1142: the combos the seeding would have chosen at no target that the bracket kept out. */
  heldForBracket: string[];
}> {
  const live = deckNames(state);
  const withinReach = ({ combo }: ScoredSeedCombo) =>
    combo.cards.filter((c) => !live.has(c.name)).length <= NEAR_MISS_MAX_MISSING;
  const ranked = scoreSeedCombos(input).filter(withinReach);
  const slots = comboSeedSliceCount(input.comboCount, input.deckSize);
  const seedCards = new Map<string, ScryfallCard>();
  const feasible = (n: string) =>
    live.has(n) ||
    (!state.usedNames.has(n) &&
      seedPieceMisfit(state, n, seedCards.get(n), isSaltBlocked) === null);
  let seeds: ScoredSeedCombo[] = [];
  let fallbacks: ScoredSeedCombo[] = [];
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
    const reachable = { ...input, combos, pieceFeasible: feasible };
    seeds = selectSeedCombos(reachable, slots);
    const seeded = new Set(seeds.map((s) => s.combo));
    fallbacks = scoreSeedCombos(reachable).filter((s) => !seeded.has(s.combo));
    if (seeds.length >= slots) break;
  }
  // What the bracket held back: the seeding's choice at no target, judged on the
  // same facts. A piece the bracket kept from ever being fetched is judged on
  // what is known without its card (bans, ownership).
  const heldFeasible = (n: string) => {
    if (live.has(n)) return true;
    if (state.usedNames.has(n)) return false;
    const card = seedCards.get(n) ?? known.get(n);
    const misfit = seedPieceMisfit(state, n, card, isSaltBlocked);
    return misfit === null || (misfit === 'not-found' && !card);
  };
  const unbound = scoreSeedCombos({
    ...{ ...input, pieceFeasible: heldFeasible, targetBracket: undefined },
  }).filter(withinReach);
  const { heldIds } = fitWithinBracket(unbound, slots, input);
  return { seeds, fallbacks, seedCards, heldForBracket: heldIds };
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
  const work = { plans: 0, estimates: 0, retries: 0 };
  if (!state.edhrecData || ctx.slots === 0 || ctx.candidates.length === 0) {
    return { detectedCombos, repairs, budgetSkipped, bracketBlocked, leftOut, work };
  }
  const { categories, usedNames, cfg } = state;
  const { commander, partnerCommander, collectionNames } = state.context;
  const { budgetTracker, bracketGuard } = ctx;
  // The cut, the keeper and the singled-out check all read the page before the salt
  // view. Salt only moves rates (or drops salty rows): synergy and lists stay put.
  const page = ctx.unsaltedPage ?? state.edhrecData;
  const inclusionOf = cardInclusion(page, state.seedAdmitInclusion);
  // Which rate inclusionOf read, from the same rows it reads (the last row per name).
  const pageRows = new Map((page.cardlists.allNonLand ?? []).map((c) => [c.name, c]));
  const rateSource = (name: string): RateSource => {
    const row = getByCardName(pageRows, name);
    return !row ? 'pick' : row.blendSource ? 'blend' : 'page';
  };
  const singledOut = singledOutBy({ ...state, edhrecData: page });
  const mustInclude = protectedMustIncludeNames(state);
  const exempt = (name: string) =>
    isOwnedBudgetExempt(name, collectionNames, cfg.ignoreOwnedBudget);
  const priceOf = (c: ScryfallCard) =>
    exempt(c.name) ? 0 : parseFloat(getCardPrice(c, cfg.currency) ?? '') || 0;
  const held = () => Object.values(categories).flat();
  const isGc = (name: string) => state.gameChangerNames.has(name);
  const commanderNames = [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])];
  const estimate = (deck: Categories, combos: DetectedCombo[]) => {
    work.estimates++;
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
  // E1135: a refused seed waits for nothing, so its pieces are no longer held for
  // it; a piece another seed still waits on stays held. Held for a refused seed, a
  // weak piece of a combo the deck never gets kept a stronger card from making room
  // for a fallback. A held piece a plan passed over is noted (`passedOver`): the
  // refusal rested on it, and is tried again once it is let go (`releaseAndRetry`).
  const seeds = ctx.candidates.slice(0, ctx.slots);
  const doneSeeds = new Set<EDHRECCombo>();
  let seedPieces = new Set(seeds.flatMap((c) => pieceNames(c)));
  let passedOver = new Set<string>();
  const releaseSeed = (combo: EDHRECCombo) => {
    if (!seeds.includes(combo)) return;
    doneSeeds.add(combo);
    seedPieces = new Set(seeds.filter((c) => !doneSeeds.has(c)).flatMap((c) => pieceNames(c)));
  };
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
  // detected ones, the ones this step completed, the page's own (a piece can finish
  // a combo the detection never listed) and the seed being planned.
  // E1135: a template combo ("plus any instant", an id with `--`) the build seeds
  // counts as met, as selectSeedCombos counts a seed (asComplete, comboSeeding.ts):
  // the seed being planned and those this step completed. Read as detection lists
  // it the estimator skips it, and a template fallback slipped under the estimate.
  const pageCombos = state.combos.map((c) => asDetected(c));
  const wholeIn = (deck: Categories, seed: DetectedCombo) => {
    const inDeck = deckNames(state, deck);
    const judged = new Set([seed, ...completedHere].map((d) => cardSetKey(d.cards)));
    const seen = new Set<string>();
    return [...(detectedCombos ?? []), ...completedHere, ...pageCombos, seed]
      .filter((d) => {
        const key = cardSetKey(d.cards);
        if (seen.has(key)) return false;
        seen.add(key);
        return d.cards.every((n) => inDeck.has(n));
      })
      .map((d) => ({
        ...d,
        isComplete: true,
        missingCards: [],
        templatesSatisfied: judged.has(cardSetKey(d.cards)) || d.templatesSatisfied,
      }));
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
    const why = seedPieceMisfit(state, name, card, ctx.isSaltBlocked);
    return why ? { kind: why, card: name } : card!;
  }

  type Cut = { cut: ScryfallCard; category: DeckCategory; tier: number; incl: number };
  // The last key is the card's name, compared by code unit (E1135). It carries no
  // meaning: it only makes the order total, so the same deck gives the same cut
  // whatever order the pool seated its cards in. Without it a tie (two off-page
  // cards both read 0%) went to whichever card sat first in the deck.
  const nameFirst = (a: ScryfallCard, b: ScryfallCard) => a.name < b.name;
  const before = (a: Cut, b: Cut | null) =>
    !b ||
    a.tier < b.tier ||
    (a.tier === b.tier && (a.incl < b.incl || (a.incl === b.incl && nameFirst(a.cut, b.cut))));
  const copyOf = (deck: Categories) =>
    Object.fromEntries(Object.entries(deck).map(([cat, cards]) => [cat, [...cards]])) as Categories;

  // The legal cuts for one add on `working`, in the order they are chosen: the first
  // is the cut, the rest are what a refused plan may try next (`plans`). `spared` is
  // the best card passed over or held by the keeper, which a refusal names.
  function cutOrder(
    add: ScryfallCard,
    own: ReadonlySet<string>,
    working: Categories,
    keeps: (card: ScryfallCard, incoming?: ScryfallCard) => boolean,
    keepsUnrecorded: (card: ScryfallCard, incoming?: ScryfallCard) => boolean
  ): { order: Cut[]; spared: Cut | null } {
    const counts = new Map<string, number>();
    for (const c of Object.values(working).flat()) {
      const role = countedRoleOf(c);
      if (role) counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    const addRole = countedRoleOf(add);
    const addIncl = inclusionOf(add.name);
    const addKept = isKeptKind(add);
    const whole = wholeComboPieces(working);
    // The cards nothing singles out, and those something does.
    const plain: Cut[] = [];
    const singled: Cut[] = [];
    // The best card passed over (below) or held by the keeper: each is played more
    // than the piece, and the refusal names it.
    let spared: Cut | null = null;
    for (const category of Object.keys(working) as DeckCategory[]) {
      if (category === 'lands') continue;
      for (const card of working[category]) {
        if (hasCardName(own, card.name)) continue;
        if (hasCardName(whole, card.name)) continue;
        if (mustInclude.has(card.name.toLowerCase())) continue;
        if (STAPLE_ROCK_NAMES.has(card.name)) continue;
        if (readsAsProtection(card) || isFreeInteraction(card)) continue;
        if (cfg.ownedQuotaProtects?.(card.name)) continue;
        // A piece of a seed still waiting is never cut. It is noted (`passedOver`) only
        // when every rule below would let it go, so letting it go can change the plan;
        // the keeper is asked without its blocked-add record, which stays the plan's.
        const pieceHeld = hasCardName(seedPieces, card.name);
        // Asked before the role check, so the keeper's blocked-add record covers
        // every card it holds. A held card is never cut; a refusal can name it.
        const held = pieceHeld ? keepsUnrecorded(card, add) : keeps(card, add);
        const role = countedRoleOf(card);
        const target = role ? state.roleTargets?.[role as RoleKey] : undefined;
        const over = target !== undefined && (counts.get(role!) ?? 0) > target;
        if (target !== undefined && !over && role !== addRole) continue;
        const incl = inclusionOf(card.name);
        // A role's surplus goes first, then any other card. A card the page or the
        // seeds single out (tier 2) is weighed against that choice below.
        const tier = singledOut(card) ? 2 : over ? 0 : 1;
        const option = { cut: card, category, tier, incl };
        // Passed over for the next card: a card kept for its kind, which the keeper
        // lets go only because the piece is that kind too, and a staple, each when
        // played more than the piece.
        const keptKind = addKept && isKeptKind(card) && incl > addIncl;
        const staple = incl >= STAPLE_INCLUSION_BAR && incl > addIncl;
        if (pieceHeld) {
          if (!held && !keptKind && !staple)
            passedOver.add(card.name).add(frontFaceName(card.name));
          continue;
        }
        if (held || keptKind || staple) {
          if (before(option, spared)) spared = option;
          continue;
        }
        (tier === 2 ? singled : plain).push(option);
      }
    }
    plain.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
    singled.sort((a, b) =>
      a.incl !== b.incl
        ? a.incl - b.incl
        : nameFirst(a.cut, b.cut)
          ? -1
          : nameFirst(b.cut, a.cut)
            ? 1
            : 0
    );
    // Sparing a singled-out card never costs a card played more than it: when the
    // card that would go instead is played more, the singled-out card goes. On a
    // tie, or against a card played less, it stays, whatever that card's tier. Taken
    // one at a time, that rule orders every legal cut.
    const order: Cut[] = [];
    let p = 0;
    let s = 0;
    while (p < plain.length || s < singled.length) {
      const takeSingled =
        s < singled.length && (p >= plain.length || singled[s].incl < plain[p].incl);
      order.push(takeSingled ? singled[s++] : plain[p++]);
    }
    return { order, spared };
  }

  // E1135: every plan the cut order allows, in that order, the planned one first:
  // each add's first cut, each swap applied on a working copy before the next add's
  // cut is chosen. The first plan used to be the only one: when it was refused
  // (budget, say) the combo was left out though the next cut in the same order fit,
  // so which card stood first (deck position, then name) decided whether the deck
  // held the combo. A later plan takes, for each add, a cut tied with the cut the
  // rules chose (same tier, same rate), or else a cut played strictly less than the
  // piece: a card is never cut for a less-played piece to save money or room. Every
  // rule that protects a card (the keeper, staples, kept kinds, role floors, pieces,
  // must-includes) holds in every plan, since each comes from the same cutOrder.
  // Adds vary last-first. Yields a refusal when the planned path finds no cut, and
  // null for a branch that ends with no plan, so the caller counts every branch it
  // pays a cut order for. Two cut sets the same up to order are one deck: the second
  // is skipped. One keeper serves the walk: it reads the deck it is pointed at and
  // recomputes only when that deck's cards change. The keeper's blocked-add record is
  // the walk's own until a plan commits.
  function* plans(
    adds: ScryfallCard[],
    own: ReadonlySet<string>,
    blocked: Set<string>
  ): Generator<PlanTry | Refusal | null> {
    const view = { ...state, edhrecData: page, categories, keeperBlocked: blocked };
    const keeps = evictionKeeper(view);
    const keepsUnrecorded = (card: ScryfallCard, incoming?: ScryfallCard) => {
      view.keeperBlocked = new Set();
      const kept = keeps(card, incoming);
      view.keeperBlocked = blocked;
      return kept;
    };
    const seen = new Set<string>();
    function* walk(
      i: number,
      working: Categories,
      plan: Swap[],
      planned: boolean
    ): Generator<PlanTry | Refusal | null> {
      if (i === adds.length) {
        yield { plan, working };
        return;
      }
      const add = adds[i];
      view.categories = working;
      const { order, spared } = cutOrder(add, own, working, keeps, keepsUnrecorded);
      const first = order[0];
      if (!first) {
        if (!planned) yield null;
        else if (!spared) yield { kind: 'no-cut' };
        else yield { kind: 'stronger', card: spared.cut.name, rate: rateSource(spared.cut.name) };
        return;
      }
      const addIncl = inclusionOf(add.name);
      let any = false;
      for (const option of order) {
        const tied = option.tier === first.tier && option.incl === first.incl;
        if (!tied && !(option.incl < addIncl)) continue;
        if (i === adds.length - 1) {
          const key = cardSetKey([...plan.map((s) => s.cut.name), option.cut.name]);
          if (seen.has(key)) continue;
          seen.add(key);
        }
        any = true;
        const next = copyOf(working);
        next[option.category] = next[option.category].filter((c) => c !== option.cut);
        routeCardByType(add, next);
        const swap = { add, cut: option.cut, category: option.category };
        yield* walk(i + 1, next, [...plan, swap], planned && option === first);
      }
      if (!any) yield null;
    }
    yield* walk(0, copyOf(categories), [], true);
  }

  // The deck as it is, read once per combo: what every plan for it is weighed against.
  function baseline(seed: DetectedCombo) {
    let before: number | undefined;
    return {
      total: held().reduce((sum, c) => sum + priceOf(c), 0),
      gcHeld: held().filter((c) => isGc(c.name)).length,
      before: () => (before ??= estimate(categories, wholeIn(categories, seed))),
    };
  }
  type Baseline = ReturnType<typeof baseline>;

  // Why the plan doesn't fit the Game Changer limit or the budget: sums over the
  // plan, so cheap to check on every plan.
  function cheapMisfit(plan: Swap[], base: Baseline): Refusal | null {
    const gcIn = plan.filter((p) => isGc(p.add.name)).length;
    if (gcIn > 0 && cfg.maxGameChangers !== Infinity) {
      const gcAfter = base.gcHeld + gcIn - plan.filter((p) => isGc(p.cut.name)).length;
      if (gcAfter > cfg.maxGameChangers) return { kind: 'game-changers' };
    }
    if (cfg.deckBudget != null) {
      const net = plan.reduce((sum, p) => sum + priceOf(p.add) - priceOf(p.cut), 0);
      if (net > 0 && base.total + net > cfg.deckBudget) return { kind: 'budget' };
    }
    return null;
  }

  // Why the plan doesn't fit the Game Changer limit, the budget, the bracket or a
  // ceiling, or null when it fits.
  function misfit(
    plan: Swap[],
    after: Categories,
    seed: DetectedCombo,
    base: Baseline
  ): Refusal | null {
    const cheap = cheapMisfit(plan, base);
    if (cheap) return cheap;
    if (typeof cfg.targetBracket === 'number') {
      // Every combo the planned deck holds whole counts, not just this seed: a piece
      // can complete another combo too. A deck already past the target may still
      // take a combo that leaves its estimate where it is: the rule selectSeedCombos
      // holds a seed to, which refuses only a combo that lifts the verdict.
      const next = estimate(after, wholeIn(after, seed));
      if (next > cfg.targetBracket && next > base.before()) return { kind: 'bracket' };
    }
    // The ceilings, counted on the planned deck and its commanders (not the guard's
    // running count, which keeps cards a later pass cut). Only a ceiling one of the
    // plan's own adds counts toward can refuse it.
    if (bracketGuard) {
      const deck = bracketGuard.recount([
        ...Object.values(after)
          .flat()
          .map((c) => c.name),
        ...commanderNames,
      ]);
      for (const { add } of plan) {
        const of = deck.category(add.name);
        if (of && deck.isOver(of)) return { kind: 'ceiling', card: add.name, of };
      }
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

  // Plans one combo on a working copy, or says why it can't be completed. Reads the
  // state and changes nothing: only `complete` commits.
  function plan(
    combo: EDHRECCombo,
    missing: string[],
    swaps: number
  ): Refusal | { plan: Swap[]; blocked: Set<string> } {
    passedOver = new Set(); // this combo's own, even when it is refused before a plan
    if (missing.length > NEAR_MISS_MAX_MISSING) return { kind: 'too-far', missing: missing.length };
    if (swaps + missing.length > MAX_SEED_SWAPS)
      return { kind: 'swaps', needs: missing.length, used: swaps };
    const adds: ScryfallCard[] = [];
    for (const name of missing) {
      const taken = takeable(name);
      if ('kind' in taken) return taken;
      adds.push(taken);
    }
    const own = new Set(pieceNames(combo));
    const blocked = new Set<string>();
    const seed = asDetected(combo);
    const base = baseline(seed);
    // E1135: refused, the next plan in the cut order is tried (`plans`), each
    // weighed the same way, up to MAX_PLANS. A different cut can change every check:
    // its price (budget), a Game Changer cut (the limit), its mana value, role or kind
    // (the estimate), or its kind (a ceiling). Left out, the combo names the refusal
    // of the plan that passed the most checks, in misfit's order, the earliest such
    // plan on a tie: so "past your budget" means no plan weighed within the Game
    // Changer limit was affordable, and a bracket or ceiling reason names what stopped
    // the first plan weighed that the deck could afford.
    const rank = (r: Refusal) =>
      ['game-changers', 'budget', 'bracket', 'ceiling'].indexOf(r.kind as string);
    let furthest: Refusal | null = null;
    let walked = 0;
    let estimates = 0;
    for (const option of plans(adds, own, blocked)) {
      if (option && 'kind' in option) return option; // the planned path has no cut
      // ponytail: hard cap of MAX_PLANS plans. A budget refusal is true of the plans
      // weighed; an affordable cut that sorts ninth or later among tied cuts is never
      // found. Upgrade: when the refusal is 'budget', order tied cuts by price, dearest first.
      if (walked++ >= MAX_PLANS) break;
      work.plans++;
      if (!option) continue;
      let why: Refusal | null = furthest ? cheapMisfit(option.plan, base) : null;
      if (!why) {
        if (furthest && estimates++ >= MAX_REPLAN_ESTIMATES) break;
        why = misfit(option.plan, option.working, seed, base);
        if (!why) return { plan: option.plan, blocked };
      }
      if (!furthest || rank(why) > rank(furthest)) furthest = why;
    }
    return furthest ?? { kind: 'no-cut' };
  }

  // Completes one combo, or says why it can't.
  function complete(combo: EDHRECCombo, missing: string[], swaps: number): Refusal | Swap[] {
    const planned = plan(combo, missing, swaps);
    if ('kind' in planned) return planned;
    const seed = asDetected(combo);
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
  // Each refusal with the swap count when it was made (a later swap changes the
  // deck), the held pieces its plans passed over and the pieces then held.
  type Refused = {
    combo: EDHRECCombo;
    why: Refusal;
    at: number;
    passedOver: Set<string>;
    hold: Set<string>;
  };
  let refused: Refused[] = [];
  const missingNow = (combo: EDHRECCombo) => {
    const inDeck = deckNames(state);
    return pieceNames(combo).filter((n) => !inDeck.has(n));
  };
  // Tries a combo; refused, records why on `record` (a retry) or as a new refusal.
  const attempt = (combo: EDHRECCombo, missing: string[], record?: Refused) => {
    const hold = seedPieces;
    const result = complete(combo, missing, swaps);
    if (Array.isArray(result)) {
      swaps += result.length;
      filled++;
      refused = refused.filter((r) => r !== record);
      return true;
    }
    const why = { combo, why: result, at: swaps, passedOver, hold };
    if (record) Object.assign(record, why);
    else refused.push(why);
    return false;
  };
  // E1135: lets a seed's pieces go and, before any fallback, tries again each earlier
  // refusal whose plans passed over one of them: it was refused for a cut held for
  // a seed that is now refused itself. One pass per release, in rank order. It ends:
  // a seed's pieces go once, a retry lets nothing new go, so a refusal is retried
  // at most once per seed refused after it.
  const releaseAndRetry = (combo: EDHRECCombo) => {
    const before = seedPieces;
    releaseSeed(combo);
    const released = [...before].filter((n) => !seedPieces.has(n));
    for (const r of [...refused]) {
      if (filled >= ctx.slots) return;
      if (r.combo === combo || !released.some((n) => r.passedOver.has(n))) continue;
      const missing = missingNow(r.combo);
      if (missing.length === 0) continue;
      work.retries++;
      attempt(r.combo, missing, r);
    }
  };
  // A card set listed again under another id is the same combo: it fills no second
  // slot and is not tried twice.
  const tried = new Set<string>();
  const heldAtStart = deckNames(state);
  for (const combo of ctx.candidates) {
    if (filled >= ctx.slots) break;
    const key = cardSetKey(pieceNames(combo));
    if (tried.has(key)) {
      // Never tried itself, so it waits for nothing: whole, its pieces are held as a
      // whole combo's; refused, they are released with the first listing's.
      releaseAndRetry(combo);
      continue;
    }
    tried.add(key);
    // What is missing, read from the deck as it now is (an earlier seed may have
    // seated a shared piece).
    const missing = missingNow(combo);
    if (missing.length === 0) {
      // Made whole by an earlier completion's adds: this step completed it too.
      if (!pieceNames(combo).every((n) => heldAtStart.has(n)))
        completedHere.push(asDetected(combo));
      filled++;
      continue;
    }
    if (!attempt(combo, missing)) releaseAndRetry(combo);
  }
  // Near-misses and the report read the deck as it now is. A completed seed the
  // detection never listed (its card set not among the detected combos) joins them.
  // The page's other combos the deck holds whole join the list in deckGenerator.ts
  // (finalComboList), seeding or not.
  if (swaps > 0) {
    detectedCombos = refreshComboCompleteness(detectedCombos, state) ?? [];
    const known = new Set(detectedCombos.map((d) => cardSetKey(d.cards)));
    for (const seed of completedHere) {
      if (known.has(cardSetKey(seed.cards))) continue;
      known.add(cardSetKey(seed.cards));
      detectedCombos.push(seed);
    }
  }
  // Why a refused combo is out of the deck as it ends up. A completion after the
  // refusal can make its reason untrue (it cut the card the refusal named, or freed
  // budget), so the same planning runs again, read-only, on the final deck: whatever
  // it refuses on now is the reason. It holds the pieces the build held when it made
  // the refusal (E1135): the deck is the only thing that differs from what the build
  // acted on. Null when the combo is whole in the final deck.
  const leftOutNow = ({ combo, hold }: Refused): Refusal | null => {
    const missing = missingNow(combo);
    if (missing.length === 0) return null;
    const held = seedPieces;
    seedPieces = hold;
    const now = plan(combo, missing, swaps);
    seedPieces = held;
    return 'kind' in now ? now : { kind: 'tried-once' };
  };
  // The best-ranked refusals, one per slot no fallback filled. Only these count as
  // skipped: a fallback refused on the way to a slot that filled cost the deck nothing.
  for (const refusal of refused.slice(0, Math.max(0, ctx.slots - filled))) {
    const { combo } = refusal;
    // No swap since the refusal: the deck is the one it was made on. A piece the deck
    // can't take (a card that never loaded, one off color, say) is refused whatever
    // the deck holds, so that reason stands as given (E1135).
    const why =
      refusal.at === swaps || (PIECE_MISFITS as ReadonlySet<string>).has(refusal.why.kind)
        ? refusal.why
        : leftOutNow(refusal);
    if (!why) continue;
    if (why.kind === 'budget') budgetSkipped++;
    if (why.kind === 'bracket' || why.kind === 'ceiling') bracketBlocked++;
    leftOut.push({
      kind: 'combo-left-out',
      severity: 'info',
      message: `Left out the ${pieceNames(combo).join(' + ')} combo: ${refusalReason(why)}`,
    });
  }
  return { detectedCombos, repairs, budgetSkipped, bracketBlocked, leftOut, work };
}
