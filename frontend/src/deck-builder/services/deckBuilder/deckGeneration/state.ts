// Shared state bag for the generateDeck orchestrator.
//
// generateDeck is being decomposed into named phase functions (see the plan in
// the repo's refactor notes). For a behavior-preservation refactor the lowest-
// risk threading model is a single mutable state object whose container
// identities are stable for the whole run: extracting a phase becomes a
// mechanical `foo` -> `state.foo` rename with no control-flow changes.
//
// `cfg` holds the once-derived, immutable config snapshot (verbatim copies of
// the values generateDeck computed at the top of its body). The remaining
// fields are the mutable containers and mid-life "result" locals threaded
// across phases, each initialized to exactly the value generateDeck used.
import { buildAroundNames } from './buildAround';
import type { WholeDeckSearchResult } from './phaseWholeDeckSearch';
import type { TakeCause, TakeKept, TakeReturns, TakeYield } from './anotherTake';
import { isTake } from './takeBudgetOrder';
import type {
  ScryfallCard,
  DeckCategory,
  EDHRECCombo,
  EDHRECCommanderData,
  EDHRECCommanderStats,
  DeckDataSource,
  Customization,
  ThemeResult,
  Pacing,
  RoleTargetBreakdown,
  Archetype,
  TargetBracket,
  BudgetOption,
  GapAnalysisCard,
  DetectedCombo,
  DeckStats,
  GeneratedDeck,
  LiftEntry,
} from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';
import type { SubstituteCandidate } from '@/deck-builder/services/deckBuilder/substituteFinder';
import { parseSetFromQuery } from '@/deck-builder/services/scryfall/client';
import { effectiveCollectionStrategy, type BuildStrategy } from '../deckFilters';
import { frontFaceName } from '@/lib/cards/card-text';
import { isBasicLandName } from '@/lib/collection/allocations';
import type { BasicPrintingAvail } from '@/lib/collection/collection-availability';
import { commanderPreviewNote } from '../commanderEligibility';

export interface GenerationContext {
  commander: ScryfallCard;
  partnerCommander: ScryfallCard | null;
  colorIdentity: string[];
  customization: Customization;
  selectedThemes?: ThemeResult[];
  collectionNames?: Set<string>;
  collectionAvailableCounts?: Map<string, number>;
  /**
   * Per-printing breakdown of free owned basic lands (name → printings sorted
   * by owned count). Lets land generation pull real groups of the player's
   * basics across their owned printings instead of N of one default printing.
   */
  collectionBasicPrintings?: Map<string, BasicPrintingAvail[]>;
  /**
   * Lean owned-card pool (name + color identity + CMC + type line) for the
   * owned-only relaxation step: when the EDHREC pool can't fill an owned-only
   * deck, we substitute the closest card the user *owns* (similarity-ranked)
   * instead of reaching outside the collection. Only the available copies —
   * cards whose every copy is committed to another deck are excluded upstream.
   */
  collectionPool?: SubstituteCandidate[];
  /**
   * "Skip my cards": every name the player owns. Banned at the start of
   * generation, except basic lands and the player's own must-includes (an
   * explicit pick outranks the blanket rule). Set only under that strategy,
   * and never together with collectionNames.
   */
  excludedOwnedNames?: ReadonlySet<string>;
  optimizeDeckCards?: string[];
  onProgress?: (message: string, percent: number) => void;
  /** Overrides the whole-deck search's wall-clock cap (tests; a slow-device probe). */
  searchTimeBudgetMs?: number;
  /** Caps the whole-deck search's applied swaps (tests that compare runs; unset = the optimizer's own cap). */
  searchMaxSwaps?: number;
}

// Immutable config snapshot — verbatim from generateDeck's top-of-body derivations.
export interface GenerationConfig {
  /** The player's build-around cards, cleaned and capped (buildAround.ts). */
  buildAround?: string[];
  format: Customization['deckFormat'];
  /** MTG format ('commander' default). 'paupercommander' gates every pick on
   *  PDH legality and routes pool sourcing to the Scryfall alt-pool builder. */
  mtgFormat: NonNullable<Customization['mtgFormat']>;
  /** The commander (or partner) is a preview, so the set's other previewed
   *  cards may join the deck (notLegalForFormat's `allowPreview`). */
  allowPreviewCards: boolean;
  maxCardPrice: number | null;
  budgetOption: BudgetOption | undefined;
  targetBracket: TargetBracket | undefined;
  maxRarity: Customization['maxRarity'];
  maxCmc: number | null;
  arenaOnly: boolean;
  scryfallQuery: string;
  preferredSet: string | undefined;
  maxGameChangers: number;
  deckBudget: number | null;
  currency: 'USD' | 'EUR';
  ignoreOwnedBudget: boolean;
  ignoreOwnedRarity: boolean;
  collectionStrategy: BuildStrategy;
  collectionOwnedPercent: number;
  comboCountSetting: number;
  selectedThemesWithSlugs: ThemeResult[];
  /** Staples <-> Brew dial (0..1, 0.5 default/no-op) — see cardPicking.ts's
   *  calculateCardPriority for the multiplier math it drives. */
  brewLevel: number;
  /** Game Changer headroom for violatesUserCaps (deckFilters.ts). Wired to
   *  this state in createState, so they read the deck as it stands: repair
   *  phases swap cards long after the pick-time running tally was taken. */
  isGameChanger?: (name: string) => boolean;
  gameChangerLimitReached?: () => boolean;
  /** E403: partial mode's owned share, kept. True for an owned card while the
   *  deck's owned nonland count is at or below the requested share, so a
   *  phase that swaps for quality (combo audit, coherence repair, flagship
   *  seating, role-surplus conversion) cuts an unowned card instead of
   *  undoing the quota. Budget and bracket convergence ignore it: those
   *  enforce limits the player set. Wired in createState like the Game
   *  Changer headroom above. */
  ownedQuotaProtects?: (name: string) => boolean;
}

export interface GenerationState {
  context: GenerationContext;
  cfg: GenerationConfig;

  // --- Mutable containers (stable identity for the whole run) ---
  usedNames: Set<string>;
  bannedCards: Set<string>;
  /** Basics whose card lookup failed: the shortfall report names these as
   *  "didn't load", and only these. */
  failedBasics: Set<string>;
  categories: Record<DeckCategory, ScryfallCard[]>;
  currentCurveCounts: Record<number, number>;
  currentRoleCounts: Record<RoleKey, number>;
  currentSubtypeCounts: Record<string, number>;
  staticComboBoosts: Map<string, number>;
  comboCardNames: Set<string>;
  comboCards: Map<string, Set<string>>;
  gameChangerCount: { value: number };
  mustIncludeNames: string[];
  mustIncludeSources: Map<string, 'user' | 'deck' | 'combo'>;
  /** User/deck must-includes addMustInclude silently no-opped because the same
   *  name is also on the ban list — surfaced by the caller (deckGenerator.ts)
   *  through the same skip-note channel as every other dropped forced pick, so
   *  a must-include+ban conflict never vanishes without explanation. Combo-
   *  sourced picks aren't pushed here (their skips are by design). */
  mustIncludeBanConflicts: string[];
  saltIndex: Map<string, number>;
  /** EDHREC card-page lift pools fetched so far this generation, keyed by
   *  seed name — shared across every re-rank/tie-break insertion point (see
   *  deckGeneration/liftPools.ts). Non-empty pools only. */
  liftSeedPools: Map<string, LiftEntry[]>;
  /** Seed names already attempted (success or failure) — so a failed fetch
   *  isn't retried, and the MAX_LIFT_SEEDS cap counts attempts, not hits. */
  liftSeedsTried: Set<string>;
  /** E563: cards a swap wanted to bring in that evictionKeeper turned away (the deficit note says so). */
  keeperBlocked: Set<string>;
  /** E1116: off-page cards a build-around seed brought into the pool, with the
   *  stand-in inclusion they were ranked at (buildAround.ts). The eviction
   *  keeper reads it, since the page has no inclusion for them. */
  seedAdmitInclusion: Map<string, number>;
  /** E1116: the last build's cards this build demotes (anotherTake.ts). Empty
   *  unless the player asked for another take. */
  takeDemoted: Set<string>;
  /** E1116: the cards this build's own take demoted (no earlier take's), which
   *  the saved deck carries so the next take tries them last too. */
  takeOwn: string[];
  /** E1116: the last build's cards at or above the staple bar on the page the
   *  take was resolved against (before the salt view), which a take keeps. */
  takeStaples: string[];
  /** E1116: the last build's combo pieces the take chain keeps (anotherTake.ts). */
  takeCombos: string[];
  /** E1116: the combos the last build held whole that the take chain does not
   *  keep, by front face (anotherTake.ts); the take's line names one it breaks. */
  takeUnkeptCombos: string[][];
  /** E1116: the combos the take chain keeps, by front face (anotherTake.ts); the
   *  take's line names one the budget breaks. */
  takeKeptCombos: string[][];
  /** E1116: the last build's lands a take keeps, by name (anotherTake.ts). */
  takeLands: string[];
  /** E1116: the take's line in the build report (takeVerify.ts). */
  takeNote?: string;
  /** E1116: how many of the last build's picks the take swapped (takeVerify.ts). */
  takeSwapped?: number;
  /** E1116: what the take's line says of each card it names (takeVerify.ts):
   *  `gaveUp:<cause>` or `stayedOut:<why>`, `stayedOut:budget` for the budget. */
  takeReasons?: Map<string, string>;
  /** E1116: set while a budget pass may not cut a card the take keeps, and while
   *  it may bring in only a card new to the chain (takeBudgetOrder.ts). */
  takeKeptHeld?: boolean;
  takeFreshOnly?: boolean;
  /** E1116: the cards budget convergence cut in this build, kept across a take's
   *  passes and the last resort, so a card cut once never comes back (E1046). */
  budgetCutHere?: Set<string>;
  /** E1116: the budget cuts made so far in a take, by kind, shared by its passes
   *  and the last resort so the build stays under each cap in all
   *  (phaseBudgetConverge.ts). Unset for a plain build: each call counts afresh. */
  budgetSpent?: { swaps: number; value: number; lands: number };
  /** E1116: the last build's cards this take seats first and every pass leaves
   *  in place, as it does a locked card (takeProtect.ts), and why each is kept. */
  takeProtected: Map<string, TakeKept>;
  /** E1116: a protected card that could not be seated, and why (a ban, the
   *  color identity, the collection, a cap). */
  takeYield: Map<string, TakeYield>;
  /** E1116: why each of the last build's flexible picks that a take did not
   *  demote lost its slot: the type pass that passed it over (anotherTake.ts's
   *  takeLedger), or the pass that cut it with no swap of its own on record
   *  (`recordTakeCut`). Seating the card again clears it. */
  takeCauses: Map<string, TakeCause>;
  /** E1116: candidates a type pass skipped during a take because the budget
   *  pace priced them out (the take's report reads whether there were any). */
  takeBudgetSkips: number;
  /** E1116: the take's set-aside picks a type pass seated, and what held the new
   *  cards for those passes' slots back (anotherTake.ts's takeLedger). */
  takeReturns?: TakeReturns;
  /** Memoization cache for liftPools.ts:getLiftIndex — invalidated whenever
   *  liftSeedPools.size changes. */
  liftIndexCache?: {
    size: number;
    index: Map<string, { clusterScore: number; liftedBy: string[] }>;
  };

  // --- Mid-life "result" locals (assigned by one phase, read later) ---
  gameChangerNames: Set<string>;
  combos: EDHRECCombo[];
  edhrecData: EDHRECCommanderData | null;
  dataSource: DeckDataSource;
  /** E1057: set when `edhrecData` is a Scryfall-built stand-in because EDHREC
   *  gave nothing to build from. Drives the coverage note's wording. */
  noEdhrecReason?: 'unreachable' | 'no-decks';
  /** E93 disclosure: set when a bracket-narrowed EDHREC page was too thin and
   *  generation laddered down to a broader page. Undefined otherwise. */
  bracketPoolFallbackNote: string | undefined;
  /** E221: names the blend injected into the POOL. Narrowed to the cards that
   *  actually shipped (summarizeSeatedBlend) before it reaches the build report
   *  and the misfit pass. Empty when the flag is off or nothing was injected. */
  archetypeBlendNames: string[];
  /** E221: the theme whose tag page was blended in, for the disclosure. */
  archetypeBlendTheme: string | undefined;
  /** E282: owned cards injected into the pool from similar commanders' pages
   *  (owned-only builds), and the commanders they came from. Pool-level; the
   *  generator narrows to what shipped before it reaches the report. */
  similarPoolNames: string[];
  similarPoolCommanders: string[];
  /** Why the widening ran: how few of the commander page's cards the user owns. */
  similarPoolOwnedOnPage: number | undefined;
  themeOverlapCounts: Map<string, number>;
  roleTargets: Record<RoleKey, number> | null;
  roleTargetBreakdown: Record<RoleKey, RoleTargetBreakdown> | undefined;
  detectedArchetype: Archetype | undefined;
  resolvedPacing: Pacing;
  detectedPacing: Pacing;
  swapCandidates: Record<string, ScryfallCard[]> | undefined;
  detectedCombos: DetectedCombo[] | undefined;
  /** Emergent combo-completion disclosure: combo completeness snapshot taken
   *  right after must-includes are seeded (before the main picking loop) —
   *  isolates combos the user's must-includes already completed from combos
   *  the algorithm's own subsequent picks go on to complete. Undefined until
   *  that snapshot runs; never reassigned after. */
  baselineDetectedCombos?: DetectedCombo[];
  /** E513: what the whole-deck search changed; unset when the flag is off. */
  wholeDeckSearch?: WholeDeckSearchResult;
  /** The cards the role-surplus rebalance cut: the roles it trimmed stay trimmed for the search. */
  surplusCuts?: string[];
  /** E1046: budget convergence could not bring the deck under budget without its
   *  staples, so it kept them; the search keeps them too. */
  budgetKeepsStaples?: boolean;
  /** E1032: staple rocks the price cap kept out, as fetched, so the report can name their price. */
  priceCappedStaples?: Map<string, ScryfallCard>;
  gapAnalysis: GapAnalysisCard[] | undefined;
  deckScore: number | undefined;
  cardInclusionMap: Record<string, number> | undefined;
  cardRelevancyMap: Record<string, number> | undefined;
  stats: DeckStats | undefined;
  representativeStats: EDHRECCommanderStats | undefined;
  usedThemes: string[] | undefined;
}

/**
 * The deck's names. EDHREC names a double-faced card by its front face and
 * Scryfall as "Front // Back", and passes ask with either, so seating or
 * cutting a "Front // Back" name seats or cuts its front face too. A pass that
 * added only the full name left the front face free, and the next candidate
 * scan read the EDHREC name as unseated: the weekly stress run's Meren deck
 * seated three Fell the Profane in the fixup pass, and the budget pass then
 * cut all three for one card, two short of the deck size.
 */
export class SeatedNames extends Set<string> {
  // Set's own constructor seeds through add() before a subclass is set up, so
  // a copy (new SeatedNames(names)) seeds here, after it is.
  constructor(names?: Iterable<string>) {
    super();
    for (const name of names ?? []) this.add(name);
  }
  add(name: string): this {
    super.add(name);
    if (name.includes(' // ')) super.add(frontFaceName(name));
    return this;
  }
  /** Cutting either name cuts the card: "Front // Back" takes its front face,
   *  and a bare front face takes every "Front // ..." seated under it. */
  delete(name: string): boolean {
    let had = super.delete(name);
    if (name.includes(' // ')) super.delete(frontFaceName(name));
    else
      for (const seated of [...this])
        if (seated.includes(' // ') && frontFaceName(seated) === name)
          had = super.delete(seated) || had;
    return had;
  }
}

/** E1116: the deck's names during a take. Whichever pass seats a card, a cause
 *  recorded for it leaving no longer holds, so seating it clears that cause. */
class TakeSeatedNames extends SeatedNames {
  constructor(private readonly causes: Map<string, TakeCause>) {
    super();
  }
  add(name: string): this {
    this.causes.delete(name);
    if (name.includes(' // ')) this.causes.delete(frontFaceName(name));
    return super.add(name);
  }
}

export function createState(context: GenerationContext): GenerationState {
  const { customization } = context;
  const takeCauses = new Map<string, TakeCause>();

  const cfg: GenerationConfig = {
    buildAround: buildAroundNames(customization.buildAroundCards),
    format: customization.deckFormat,
    mtgFormat: customization.mtgFormat ?? 'commander',
    allowPreviewCards: !!commanderPreviewNote(
      context.commander,
      context.partnerCommander,
      customization.mtgFormat
    ),
    maxCardPrice: customization.maxCardPrice ?? null,
    budgetOption: customization.budgetOption !== 'any' ? customization.budgetOption : undefined,
    targetBracket: customization.targetBracket !== 'all' ? customization.targetBracket : undefined,
    maxRarity: customization.maxRarity ?? null,
    maxCmc: customization.tinyLeaders ? 3 : null,
    arenaOnly: !!customization.arenaOnly,
    scryfallQuery: customization.scryfallQuery ?? '',
    preferredSet: parseSetFromQuery(customization.scryfallQuery ?? ''),
    maxGameChangers:
      customization.gameChangerLimit === 'none'
        ? 0
        : customization.gameChangerLimit === 'unlimited'
          ? Infinity
          : customization.gameChangerLimit,
    deckBudget: customization.deckBudget ?? null,
    currency: customization.currency ?? 'USD',
    ignoreOwnedBudget: !!(customization.ignoreOwnedBudget && context.collectionNames),
    ignoreOwnedRarity: !!(customization.ignoreOwnedRarity && context.collectionNames),
    // Read by every strategy-keyed branch; unconstrained with no collection.
    collectionStrategy: effectiveCollectionStrategy(
      customization.collectionStrategy,
      context.collectionNames
    ),
    collectionOwnedPercent: customization.collectionOwnedPercent ?? 75,
    comboCountSetting: customization.comboCount ?? 0,
    selectedThemesWithSlugs:
      context.selectedThemes?.filter((t) => t.isSelected && t.source === 'edhrec' && t.slug) || [],
    // Clamped to [0,1]: cardPicking.ts's calculateCardPriority multiplier goes
    // negative past 1.5, inverting the staples<->brew dial instead of just
    // maxing it out.
    brewLevel: Math.min(1, Math.max(0, customization.brewLevel ?? 0.5)),
  };

  const state: GenerationState = {
    context,
    cfg,
    usedNames: isTake({ context }) ? new TakeSeatedNames(takeCauses) : new SeatedNames(),
    bannedCards: new Set<string>(),
    failedBasics: new Set<string>(),
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [],
      utility: [],
    },
    currentCurveCounts: {},
    currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
    currentSubtypeCounts: {},
    staticComboBoosts: new Map<string, number>(),
    comboCardNames: new Set<string>(),
    comboCards: new Map<string, Set<string>>(),
    gameChangerCount: { value: 0 },
    mustIncludeNames: [],
    mustIncludeSources: new Map<string, 'user' | 'deck' | 'combo'>(),
    mustIncludeBanConflicts: [],
    saltIndex: new Map<string, number>(),
    liftSeedPools: new Map<string, LiftEntry[]>(),
    liftSeedsTried: new Set<string>(),
    keeperBlocked: new Set<string>(),
    seedAdmitInclusion: new Map<string, number>(),
    takeDemoted: new Set<string>(),
    takeOwn: [],
    takeStaples: [],
    takeCombos: [],
    takeUnkeptCombos: [],
    takeKeptCombos: [],
    takeLands: [],
    takeProtected: new Map<string, TakeKept>(),
    takeYield: new Map<string, TakeYield>(),
    takeCauses,
    takeBudgetSkips: 0,

    gameChangerNames: new Set<string>(),
    combos: [],
    edhrecData: null,
    dataSource: 'scryfall',
    bracketPoolFallbackNote: undefined,
    archetypeBlendNames: [],
    archetypeBlendTheme: undefined,
    similarPoolNames: [],
    similarPoolCommanders: [],
    similarPoolOwnedOnPage: undefined,
    themeOverlapCounts: new Map<string, number>(),
    roleTargets: null,
    roleTargetBreakdown: undefined,
    detectedArchetype: undefined,
    resolvedPacing: 'balanced',
    detectedPacing: 'balanced',
    swapCandidates: undefined,
    detectedCombos: undefined,
    gapAnalysis: undefined,
    deckScore: undefined,
    cardInclusionMap: undefined,
    cardRelevancyMap: undefined,
    stats: undefined,
    representativeStats: undefined,
    usedThemes: undefined,
  };
  cfg.isGameChanger = (name) => state.gameChangerNames.has(name);
  cfg.gameChangerLimitReached = () =>
    cfg.maxGameChangers !== Infinity &&
    Object.values(state.categories).reduce(
      (n, cards) => n + cards.filter((c) => state.gameChangerNames.has(c.name)).length,
      0
    ) >= cfg.maxGameChangers;
  cfg.ownedQuotaProtects = (name) => {
    const owned = state.context.collectionNames;
    if (cfg.collectionStrategy !== 'partial' || !owned?.has(name)) return false;
    const nonLand = Object.entries(state.categories)
      .filter(([cat]) => cat !== 'lands')
      .flatMap(([, cards]) => cards);
    const ownedCount = nonLand.filter((c) => owned.has(c.name)).length;
    return ownedCount <= Math.round((nonLand.length * cfg.collectionOwnedPercent) / 100);
  };
  return state;
}

// --- Shared closures, promoted to free functions taking `state` first. ---
// Bodies are verbatim from generateDeck with the closed-over containers
// rewritten to `state.X`.

// Mark a card name as used, including front-face name for DFCs.
// EDHREC uses front-face-only names while Scryfall uses "Front // Back".
export function markUsed(state: GenerationState, name: string): void {
  state.usedNames.add(name);
  if (name.includes(' // ')) {
    state.usedNames.add(frontFaceName(name));
  }
}

// Ban a card name, including front-face name for DFCs.
export function markBanned(state: GenerationState, name: string): void {
  state.bannedCards.add(name);
  if (name.includes(' // ')) {
    state.bannedCards.add(frontFaceName(name));
  }
}

// Every ban the player set up, in one set: the ban field, enabled ban lists,
// applied exclude lists, the toolbar's temporary bans and, under "Skip my
// cards", the collection.
export function applyBans(
  state: GenerationState,
  userLists: readonly { id: string; cards: readonly string[] }[]
): void {
  const cz = state.context.customization;
  const ban = (name: string) => markBanned(state, name);
  (cz.bannedCards ?? []).forEach(ban);
  for (const list of cz.banLists ?? []) if (list.enabled) list.cards.forEach(ban);
  for (const ref of cz.appliedExcludeLists ?? []) {
    if (ref.enabled) userLists.find((l) => l.id === ref.listId)?.cards.forEach(ban);
  }
  (cz.tempBannedCards ?? []).forEach(ban);
  banOwnedCards(state, userLists);
}

// "Skip my cards": ban every owned name. Basics stay (a deck needs them and
// nobody shops for a Forest), and so does anything the player asked for by
// name, the commanders included: a ban would drop their combos too. "Asked
// for" is every source the generator seeds as a must-include (locks, typed
// and build-around picks, include lists, build-from-deck, combo picks), so an
// owned pick never reaches addMustInclude banned and reported as "also on
// your ban list" when only the collection put it there.
export function banOwnedCards(
  state: GenerationState,
  userLists: readonly { id: string; cards: readonly string[] }[]
): void {
  const { excludedOwnedNames, commander, partnerCommander, customization: cz } = state.context;
  if (!excludedOwnedNames || excludedOwnedNames.size === 0) return;
  const asked = new Set<string>([
    commander.name,
    ...(partnerCommander ? [partnerCommander.name] : []),
    ...(cz.lockedCards ?? []),
    ...(cz.mustIncludeCards ?? []),
    ...(cz.tempMustIncludeCards ?? []),
    ...(state.context.optimizeDeckCards ?? []),
  ]);
  for (const ref of cz.appliedIncludeLists ?? []) {
    if (!ref.enabled) continue;
    for (const name of userLists.find((l) => l.id === ref.listId)?.cards ?? []) asked.add(name);
  }
  for (const name of excludedOwnedNames) {
    if (!isBasicLandName(name) && !asked.has(name)) markBanned(state, name);
  }
}

export function addMustInclude(
  state: GenerationState,
  name: string,
  source: 'user' | 'deck' | 'combo'
): void {
  if (state.bannedCards.has(name)) {
    // A user/deck pick that's also banned used to just vanish (LIVE-CONFIRMED:
    // Lathril + "Elvish Archdruid" in both lists shipped neither the card nor
    // any note) — record it so the caller can route it through the same
    // skip-note channel as every other dropped forced pick. Combo-sourced
    // picks stay silent (their skips are by design).
    if (source === 'user' || source === 'deck') state.mustIncludeBanConflicts.push(name);
    return;
  }
  if (!state.usedNames.has(name) && !state.mustIncludeNames.includes(name)) {
    state.mustIncludeNames.push(name);
    state.mustIncludeSources.set(name, source);
  }
}

/**
 * E1005: every card an eviction phase must leave alone because the player asked
 * for it, lower-cased. The persistent and temporary lists alone missed the
 * include lists and build-from-deck picks, which are must-includes too.
 * Staples/Synergy dial seeds are generator picks and stay evictable here.
 */
export function protectedMustIncludeNames(
  state: GenerationState,
  { take = true }: { take?: boolean } = {}
): Set<string> {
  const cz = state.context.customization;
  const names = new Set<string>(
    [
      ...(cz.mustIncludeCards ?? []),
      ...(cz.tempMustIncludeCards ?? []),
      ...(state.mustIncludeSources?.keys() ?? []),
      ...Object.values(state.categories)
        .flat()
        .filter((c) => c.isMustInclude && c.mustIncludeSource !== 'dial')
        // E1116: `take: false` leaves out the cards a take keeps (the budget pass).
        .filter((c) => take || c.mustIncludeSource !== 'take')
        .map((c) => c.name),
    ].map((n) => n.toLowerCase())
  );
  return names;
}

// Dynamic combo boosts: recalculated each phase to boost remaining pieces of
// partially-assembled combos.
export function getComboBoosts(state: GenerationState): Map<string, number> {
  const boosts = new Map(state.staticComboBoosts);
  if (state.cfg.comboCountSetting <= 0 || state.comboCards.size === 0) return boosts;
  for (const [, cardSet] of state.comboCards) {
    const totalPieces = cardSet.size;
    if (totalPieces <= 1) continue;
    let selectedCount = 0;
    for (const name of cardSet) {
      if (state.usedNames.has(name)) selectedCount++;
    }
    if (selectedCount === 0) continue;
    // completionFraction uses totalPieces-1 so 2-of-3 = 1.0 (max urgency for last piece)
    const completionFraction = selectedCount / (totalPieces - 1);
    const dynamicBoost = 50 * state.cfg.comboCountSetting * completionFraction;
    for (const name of cardSet) {
      if (state.usedNames.has(name)) continue;
      boosts.set(name, (boosts.get(name) ?? 0) + dynamicBoost);
    }
  }
  return boosts;
}

export function countAllCards(state: GenerationState): number {
  return Object.values(state.categories).flat().length;
}

// Re-export GeneratedDeck so phase modules that build/return it have one import site.
export type { GeneratedDeck };
