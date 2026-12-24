import { logger } from '@/lib/util/logger';
import { bestEffortBudget, onCopies } from '@/deck-builder/lib/best-effort';
import { HARDCODED_GAME_CHANGERS } from '@spellcontrol/deck-metrics';
import { deckComboPayoffs } from '../winConditions/comboPayoffs';
import { comboStillNeedsCard } from '@/lib/deck-analysis/combo-complete';
import { dropUnbackedColorSwaps } from './colorShortfall';
import { colorMissReader } from '@/lib/deck-analysis/castability';
import { ensureCardTags } from '@/lib/cards/card-tags';
import type {
  ScryfallCard,
  EDHRECCommanderData,
  DetectedCombo,
  GapAnalysisCard,
  HiddenGemRow,
  LiftEntry,
  Pacing,
} from '@/deck-builder/types';
import type { ComboMatch, ComboMatchResponse } from '@/types/combos';
import {
  loadTaggerData,
  validateCardRole,
  getRampSubtype,
  getRemovalSubtype,
  getBoardwipeSubtype,
  getCardDrawSubtype,
  readsAsProtection,
} from '@/deck-builder/services/tagger/client';
import {
  getGameChangerNames,
  getCardsByNames,
  searchCards,
  commanderSearchIdentity,
} from '@/deck-builder/services/scryfall/client';
import { isBasicLandName } from '@/lib/collection/allocations';
import { fetchCommanderData, fetchPartnerCommanderData, fetchCardLiftPool } from '../edhrec/client';
import { buildLiftIndex } from './liftSynergy';
import { computeEdhrecRoleTargets } from './roleTargets';
import { estimateBracket, type BracketEstimation } from './bracketEstimator';
import { buildBracketFitPlan, type BracketFitPlan } from './bracketFit';
import {
  analyzeDeck,
  getDeckSummaryData,
  computeOptimizeSwaps,
  type CurvePhaseAnalysis,
  type DeckAnalysis,
  type OptimizeSwaps,
  type SummaryItem,
} from './deckAnalyzer';
import { deriveAnalysisTargets, type DeckBuild } from './analysisTargets';
import { buildCommanderProfile } from './commanderProfile';
import { buildGapAnalysis, countHighValueGaps, DEFAULT_GAP_LIMIT } from './gapAnalysisBuilder';
import { computeHiddenGems } from './hiddenGems';
import { loadCardSimilar, getSimilarRank } from './cardSimilar';
import { computePlanScore, type PlanScore, type StrategyEngineInput } from './planScore';
import { computeMisfits, summarizeMisfits, type MisfitSummary } from './cardFit';
import { createCoachProtections } from '@/lib/coach/coach-protections';
import { isUtilityLand } from './landUpgrades';
import { roleIsIncidental } from './incidentalRole';
import { dropSymmetricWipes, prefersOneSidedWipes } from './coachWipes';
import { coachExclusions, dropExcluded, type BuildRemovals } from './coachExclusions';
import { fetchDeckEdhrecPage, pageThemesFor, type DeckEdhrecSource } from './deckEdhrecSource';
import { withUnpooledCards } from '../edhrec/unpooled';
import {
  buildCardInclusionMap,
  buildCardSynergyMap,
  buildInclusionIndex,
  buildPlayRateIndex,
  lookupInclusion,
} from './playRates';
import { edhrecMissingReason, isOfflineEmptyPage, type EdhrecMissing } from '../edhrec/missing';
import {
  enrichRecommendationPrices,
  stampCandidateCardData,
  cutGapsByPrice,
  type SuggestionCardData,
} from './candidateCardData';
import { loadCardFacts } from '@/deck-builder/services/cardFacts';
import { buildCostPlan, type CostPlan } from './costAnalyzer';
import { getByCardName } from '@/lib/cards/card-text';
import { isSignatureSynergy } from './synergyLift';
import { analyzeDeckSynergy, type DeckSynergy } from '../synergy/deckSynergy';
import {
  buildSynergyAnalysis,
  type SynergyAnalysis,
  type SynergyCandidate,
} from '../synergy/analysis';
import { deriveNeeds } from '../synergy/suggest';
import {
  axisSearchQuery,
  selectOracleCandidates,
  type OracleNeedResult,
} from '../synergy/oracleSearch';
import { detectWinConditions } from '../winConditions/detect';
import type { WinConditionAnalysis } from '../winConditions/types';

export interface DeckGrade {
  letter: string;
  headline: string;
  /** Roles running significantly over target (e.g. ramp at 25 vs a 13 target)
   *  — already computed by getDeckSummaryData but previously discarded here. */
  trims?: SummaryItem[];
}

// ── Role counting (shared with DeckDisplay's derivedRoles) ──────────────────

export interface RoleCountResult {
  roleCounts: Record<string, number>;
  rampSubtypeCounts: Record<string, number>;
  removalSubtypeCounts: Record<string, number>;
  boardwipeSubtypeCounts: Record<string, number>;
  cardDrawSubtypeCounts: Record<string, number>;
}

function frontTypeLine(card: {
  type_line?: string;
  card_faces?: Array<{ type_line?: string }>;
}): string {
  return card.card_faces?.[0]?.type_line || card.type_line || '';
}

type RoleCard = {
  name: string;
  type_line?: string;
  oracle_text?: string;
  card_faces?: Array<{ type_line?: string; oracle_text?: string }>;
};

/**
 * Report-only role check: a DFC is validated against its FRONT face text
 * only (mirrors `getFrontFaceTypeLine`'s existing front-face-primacy
 * convention), not `validateCardRole`'s default of joining every face.
 * `validateCardRole` itself must keep joining faces because it ALSO drives
 * live generation picking (categorize.ts/scryfallFill.ts/cardPicking.ts/
 * deckGenerator.ts) where a back-face-only signal is intentional (e.g. an
 * MDFC land whose ramp text sits on whichever face has it). This recount is
 * report-only, so it can afford to be stricter: a transforming card's back
 * face is a deferred bonus mode reached via an activated-ability flip plus
 * more turns, not what the card is built around — without this, a Saga
 * chapter's "Destroy all other permanents" credited a front-face creature
 * with zero wipe text of its own as a board wipe (Elesh Norn // The Argent
 * Etchings, E78 item 8).
 */
function reportRoleOf(card: RoleCard): ReturnType<typeof validateCardRole> {
  if (!card.card_faces || card.card_faces.length < 2) return validateCardRole(card);
  return validateCardRole({ name: card.name, oracle_text: card.card_faces[0]?.oracle_text ?? '' });
}

/**
 * The one role a card is counted under: its main role, checked against its
 * own oracle text, and none for a land. The deck page's role chips, their
 * spotlight, the Roles panel and the deck checks all read this, so a count
 * and the rows it lights up can never disagree.
 */
export function countedRoleOf(card: RoleCard): ReturnType<typeof validateCardRole> {
  if (frontTypeLine(card).toLowerCase().includes('land')) return null;
  return reportRoleOf(card);
}

/**
 * Tag each non-land card by functional role + subtype, one role per card
 * (`countedRoleOf`). Pass the whole mainboard, lands included (a land counts
 * under no role, but a spell // land MDFC counts for its spell half wherever it
 * is seated): the generator, the analysis, the deck page and the AI's
 * `check_bracket` all count the 99 without the commander, so their numbers
 * line up.
 */
export function computeRoleCounts(cards: RoleCard[]): RoleCountResult {
  const roleCounts: Record<string, number> = {
    ramp: 0,
    removal: 0,
    boardwipe: 0,
    cardDraw: 0,
  };
  const rampSubtypeCounts: Record<string, number> = {};
  const removalSubtypeCounts: Record<string, number> = {};
  const boardwipeSubtypeCounts: Record<string, number> = {};
  const cardDrawSubtypeCounts: Record<string, number> = {};

  for (const c of cards) {
    const role = countedRoleOf(c);
    if (!role) continue;
    roleCounts[role] = (roleCounts[role] || 0) + 1;
    switch (role) {
      case 'ramp': {
        const s = getRampSubtype(c.name);
        if (s) rampSubtypeCounts[s] = (rampSubtypeCounts[s] || 0) + 1;
        break;
      }
      case 'removal': {
        const s = getRemovalSubtype(c.name);
        if (s) removalSubtypeCounts[s] = (removalSubtypeCounts[s] || 0) + 1;
        break;
      }
      case 'boardwipe': {
        const s = getBoardwipeSubtype(c.name);
        if (s) boardwipeSubtypeCounts[s] = (boardwipeSubtypeCounts[s] || 0) + 1;
        break;
      }
      case 'cardDraw': {
        const s = getCardDrawSubtype(c.name);
        if (s) cardDrawSubtypeCounts[s] = (cardDrawSubtypeCounts[s] || 0) + 1;
        break;
      }
    }
  }

  return {
    roleCounts,
    rampSubtypeCounts,
    removalSubtypeCounts,
    boardwipeSubtypeCounts,
    cardDrawSubtypeCounts,
  };
}

/**
 * Count of protection/free-interaction pieces (E87-new Slice A) — a parallel
 * class flag, not one of the 4 tracked roles (see isProtectionPiece), so it's
 * never part of roleCounts. Excludes lands via the front-face type line (the
 * #1012 DFC precedent — a land materialized in a non-land category still
 * reads as a land here).
 */
export function countProtectionPieces(cards: RoleCard[]): number {
  return cards.filter(
    (c) => !frontTypeLine(c).toLowerCase().includes('land') && readsAsProtection(c)
  ).length;
}

export { buildInclusionIndex, lookupInclusion, buildCardInclusionMap, buildCardSynergyMap };

/**
 * Distil a DeckSynergy into the PlanScore strategy inputs: the primary engine
 * axis (busiest invested axis), its producer/payoff counts, and how many deck
 * cards participate in any invested axis. `primaryLabel` is null when the deck
 * has no real engine → the strategy dim scores `partial` and drops out.
 */
export function buildStrategyEngineInput(
  synergy: DeckSynergy,
  nonLandCount: number
): StrategyEngineInput {
  const primaryKey = synergy.invested[0];
  const primary = primaryKey ? synergy.axes.find((a) => a.axis === primaryKey) : undefined;
  const investedSet = new Set(synergy.invested);
  const engineNames = new Set<string>();
  for (const ax of synergy.axes) {
    if (!investedSet.has(ax.axis)) continue;
    for (const c of ax.producers) engineNames.add(c.name);
    for (const c of ax.payoffs) engineNames.add(c.name);
  }
  return {
    primaryLabel: primary?.label ?? null,
    primaryProducers: primary?.producers.length ?? 0,
    primaryPayoffs: primary?.payoffs.length ?? 0,
    engineCards: engineNames.size,
    nonLandCount,
  };
}

// ── Combo adaptation ────────────────────────────────────────────────────────

/**
 * Adapt the combos-panel match response into the `DetectedCombo` shape
 * `estimateBracket` expects. Only `inDeck` matters: estimateBracket counts
 * complete combos only, so partial (`oneAway`) combos are intentionally
 * dropped here.
 *
 * `deckCards` (the deck's full Scryfall payloads — `ScryfallCard` satisfies
 * deck-metrics' `TemplateCard` structurally, no adapter needed) resolves any
 * `--` unnamed-card ("template") requirement against what the deck actually
 * runs, via `resolveComboTemplates`. `otag:` clauses read against whatever
 * the `lib/cards/card-tags` snapshot has loaded so far — best-effort: if it hasn't
 * loaded yet, those clauses stay unresolved (never a wrong "satisfied") until
 * the next recompute.
 */
export function comboMatchesToDetected(
  resp: ComboMatchResponse | null | undefined,
  deckCards: readonly ScryfallCard[] = []
): DetectedCombo[] {
  if (!resp) return [];
  return resp.inDeck.map((m) => {
    return {
      comboId: m.combo.id,
      cards: m.combo.cards.map((c) => c.cardName),
      results: m.combo.produces,
      isComplete: true,
      missingCards: [],
      deckCount: m.combo.popularity,
      bracket: m.combo.bracket,
      bracketTag: m.combo.bracketTag ?? null,
      cardCount: m.combo.cardCount,
      templatesSatisfied: !comboStillNeedsCard(m, deckCards),
    };
  });
}

/**
 * {@link comboMatchesToDetected} for the persisted analysis. A template's
 * `otag:` clause reads the card-tag snapshot, which loads lazily; resolved
 * before it arrives, the combo reads "unsatisfied" and is persisted under a
 * signature that never recomputes on its own. So wait for the snapshot, but
 * only when an in-deck combo's template actually asks for an oracle tag: the
 * snapshot is 3 MB and every other deck shouldn't pay for it. A failed load
 * leaves those clauses unresolved (no floor), never a wrong "satisfied".
 */
export async function detectCombosForAnalysis(
  resp: ComboMatchResponse | null | undefined,
  deckCards: readonly ScryfallCard[]
): Promise<DetectedCombo[]> {
  const needsTags = resp?.inDeck.some((m) =>
    m.combo.templateQueries?.some((q) => q?.includes('otag:'))
  );
  if (needsTags) await ensureCardTags().catch(() => undefined);
  return comboMatchesToDetected(resp, deckCards);
}

// ── Grade + bracket (shared by generator and manual editor) ─────────────────

export interface GradeBracketInput {
  /** Every card name in the deck, including commander(s). */
  allCardNames: string[];
  detectedCombos?: DetectedCombo[];
  averageCmc: number;
  deckScore?: number;
  /**
   * Role counts fed to the bracket's interaction signal. The generator only
   * passes this when role targets were computed; pass undefined to skip it.
   */
  bracketRoleCounts?: Record<string, number>;
  gameChangerNames: Set<string>;
  /** The commander(s): a combo they're part of assembles faster. */
  commanderNames?: string[];
  /** Mainboard non-commander cards used for grade analysis. */
  allCards: ScryfallCard[];
  roleCounts: Record<string, number>;
  roleTargets?: Record<string, number> | null;
  edhrecData?: EDHRECCommanderData | null;
  deckSize: number;
  cardInclusionMap?: Record<string, number>;
  colorIdentity?: string[];
  /** The land count the deck was actually built to (flat default or
   *  archetype-aware auto-tune) — pass so the grader's own land-count ideal
   *  agrees with the generator's, instead of computing an independent one. */
  overrideLandTarget?: number;
  /** Resolved pacing (user override > auto-detect), same reasoning as above. */
  overridePacing?: Pacing;
}

export interface GradeBracketResult {
  bracketEstimation: BracketEstimation;
  deckGrade?: DeckGrade;
  /**
   * Curve-phase analysis lifted out of the rich `analyzeDeck` pass (only set
   * when EDHREC data + role targets were available, i.e. the grade branch ran).
   * Surfaced so callers can feed the PlanScore "curve" dimension without
   * recomputing the whole analysis.
   */
  curvePhases?: CurvePhaseAnalysis[];
  /**
   * The full rich analysis, surfaced (transiently — never persisted) so the
   * manual-deck path can derive cut/add optimize swaps from it. Only set when
   * the grade branch ran (EDHREC data + role targets present).
   */
  analysis?: DeckAnalysis;
}

/**
 * Compute the bracket estimation (always) and letter grade (only when EDHREC
 * data and role targets are available). This is the single orchestration of
 * estimateBracket + analyzeDeck + getDeckSummaryData; both the generator and
 * the manual-deck editor go through it so the logic never diverges.
 */
export function computeGradeAndBracket(input: GradeBracketInput): GradeBracketResult {
  const bracketEstimation = estimateBracket(
    input.allCardNames,
    input.detectedCombos,
    input.averageCmc,
    input.deckScore,
    input.bracketRoleCounts,
    input.gameChangerNames,
    input.commanderNames
  );

  let deckGrade: DeckGrade | undefined;
  let curvePhases: CurvePhaseAnalysis[] | undefined;
  let richAnalysis: DeckAnalysis | undefined;
  if (input.edhrecData && input.roleTargets) {
    try {
      const analysis = analyzeDeck(
        input.edhrecData,
        input.allCards,
        input.roleCounts,
        input.roleTargets,
        input.deckSize,
        input.cardInclusionMap,
        input.colorIdentity,
        input.overridePacing,
        input.overrideLandTarget
      );
      const summary = getDeckSummaryData(analysis);
      deckGrade = {
        letter: summary.gradeLetter,
        headline: summary.headline,
        trims: summary.trims.length > 0 ? summary.trims : undefined,
      };
      curvePhases = analysis.curvePhases;
      richAnalysis = analysis;
    } catch {
      deckGrade = undefined;
    }
  }

  return { bracketEstimation, deckGrade, curvePhases, analysis: richAnalysis };
}

// ── Manual-deck entry point ─────────────────────────────────────────────────

/**
 * Result of the manual-deck analysis: grade + bracket, plus the live
 * role targets and "cards to consider" gap analysis the editor surfaces.
 * Extends GradeBracketResult so existing consumers keep working.
 */
export interface CommanderDeckAnalysisResult extends GradeBracketResult {
  /** Per-role target counts derived from EDHREC + archetype/pacing blend. */
  roleTargets?: Record<string, number>;
  roleEdhrecCounts?: Record<string, number>;
  /** Top EDHREC-recommended cards not already in the deck, ranked by inclusion. */
  gapAnalysis?: GapAnalysisCard[];
  /** Underrated suggestions the inclusion ranking missed (E146) — always set
   *  on success (empty = nothing qualified), so stale rows clear on re-analysis. */
  hiddenGems?: HiddenGemRow[];
  /** Per-card EDHREC inclusion % keyed by card name (basics omitted). */
  cardInclusionMap?: Record<string, number>;
  /** 0-100 PlanScore (strategy/roles/curve/cardFit). Undefined if not computable. */
  planScore?: PlanScore;
  /** E222: the cardFit sub-score's own misfit cascade, slim (name + reasons).
   *  Same lifecycle as planScore — undefined when the grade branch didn't run. */
  misfits?: MisfitSummary[];
  /** EDHREC's `numDecks` for this commander, fetched here for planScore; `null` without data. */
  edhrecNumDecks?: number | null;
  /** Balanced cut/add optimize suggestions (the "Optimize" surface). */
  optimizeSwaps?: OptimizeSwaps;
  /** Budget downgrade suggestions (cheaper role-equivalents). USD-canonical. */
  costPlan?: CostPlan;
  /** Native synergy engine analysis + off-meta suggestions (the "Engine" surface). */
  synergyAnalysis?: SynergyAnalysis;
  /** Win-condition detection (primary + secondary paths). */
  winConditions?: WinConditionAnalysis;
  /**
   * Bracket Fit coaching plan — concrete card moves to reach the user's target
   * bracket. Only computed when `targetBracket` is passed; null when there's no
   * target, the deck is aligned-with-no-target, or no estimation is available.
   */
  bracketFit?: BracketFitPlan | null;
  /**
   * Set when this commander's EDHREC page isn't available, with the reason
   * (no page, unreachable, offline; E1174). `bracketEstimation`, `winConditions`
   * and `bracketFit` are still real (they're local/pure), but every
   * EDHREC-derived field (`deckGrade`, `gapAnalysis`, `hiddenGems`,
   * `planScore`, `optimizeSwaps`, `costPlan`, `synergyAnalysis`,
   * `cardInclusionMap`) is absent rather than stale. Absent on a full one.
   */
  edhrecMissing?: EdhrecMissing;
  /**
   * A card lookup was cut off by the budget or went unanswered, so prices and
   * suggestions may be short. Never saved as a finished analysis.
   */
  partial?: boolean;
  /** Resolves once the cut-off lookups have ended (a re-run is then cheap). */
  settled?: Promise<unknown>;
  /** Price and rarity of each one-away combo's missing piece, for Coach's
   *  settings check (the combo rows carry neither). */
  suggestionCards?: Record<string, SuggestionCardData>;
}

export interface AnalyzeCommanderDeckParams {
  commander: ScryfallCard;
  partnerCommander?: ScryfallCard | null;
  /** Mainboard cards excluding the commander(s). */
  cards: ScryfallCard[];
  /** The FORMAT's mainboard size (99): role tables and the build plan key off it. */
  deckSize: number;
  /** Mainboard cards when full (deckMainboardSize, 98 with a partner): read only for full/over. */
  mainboardTarget?: number;
  colorIdentity?: string[];
  mtgFormat?: string;
  /** Combos already matched by the editor's combos panel. */
  detectedCombos?: DetectedCombo[];
  /**
   * The user's target bracket (Deck.bracketOverride). When set, the analysis
   * additionally fetches the target-bracket EDHREC pool and computes the
   * Bracket Fit coaching plan. Absent → bracketFit is null (no target set).
   */
  targetBracket?: 1 | 2 | 3 | 4 | 5;
  /**
   * One-away combos (from the editor's combos panel) — the deterministic
   * power-up adds for the upshift case. Only used when `targetBracket` is set.
   */
  oneAwayCombos?: ComboMatch[];
  /**
   * E221: names this deck's generation injected from a theme's EDHREC tag page
   * (`BuildReport.archetypeBlendNames`). Threaded into the misfit pass so a
   * blended card isn't flagged for being absent from the commander's page —
   * that absence is why it was injected. Absent for manual / pre-E221 decks.
   */
  archetypeBlendNames?: string[];
  /** The EDHREC page(s) a generated deck was built from; absent = the base page. */
  edhrecSource?: DeckEdhrecSource;
  /** How a generated deck was built (settings, themes, archetype): its targets
   *  and grade read the plan generation built to. Absent = hand-built deck. */
  build?: DeckBuild;
  /** The build's stated removals (`BuildReport` repairs); Coach doesn't offer them back. */
  buildRemovals?: BuildRemovals;
  /** Lowercased names hidden with "Not for this deck" (E580); Coach never suggests them. */
  dismissedNames?: ReadonlySet<string>;
  gapFit?: (gap: GapAnalysisCard) => boolean;
  /** Set under a price cap or a budget: the fit of a candidate once priced. */
  pricedGapFit?: (gap: GapAnalysisCard) => boolean;
}

export { enrichRecommendationPrices } from './candidateCardData';

/** Cap on how many Scryfall hits per need feed the off-meta selector. */
const ORACLE_HITS_PER_NEED = 40;

/**
 * Shared budget for the Scryfall-bound best-effort steps inside one analysis
 * (recommendation prices, synergy candidate cards, off-meta oracle searches).
 * The caller's stall timer is 20s (use-commander-bracket-analysis.ts); under a
 * Scryfall 429 the shared limiter parks every request for the Retry-After
 * window, so without this one optional step could hold the whole analysis
 * past the stall and the bracket/roles/gaps already computed were discarded.
 * 12s leaves the essentials (tagger, EDHREC) their headroom.
 */
const SCRYFALL_BEST_EFFORT_BUDGET_MS = 12_000;

/**
 * Genuinely-off-meta candidates for the synergy suggester: for each engine
 * *need*, run a broad Scryfall oracle search inside the deck's color identity,
 * then keep only cards EDHREC never surfaced for this commander. Complements
 * (doesn't replace) the EDHREC long-tail pool. Best-effort — a failed search
 * for one need just contributes nothing.
 */
async function sourceOracleCandidates(
  deckSynergy: DeckSynergy,
  colorIdentity: string[],
  edhrecInclusion: Map<string, number>,
  inDeck: Set<string>,
  onFailed: () => void
): Promise<SynergyCandidate[]> {
  const needs = deriveNeeds(deckSynergy);
  if (needs.length === 0) return [];

  const results: OracleNeedResult[] = [];
  for (const need of needs) {
    const query = axisSearchQuery(need.axis, need.side);
    if (!query) continue;
    try {
      const resp = await searchCards(query, commanderSearchIdentity(colorIdentity));
      results.push({ need, cards: resp.data.slice(0, ORACLE_HITS_PER_NEED) });
    } catch (err) {
      onFailed();
      logger.warn(`[CommanderDeckAnalysis] Oracle search failed for ${need.axis}:`, err);
    }
  }
  return selectOracleCandidates(results, { edhrecInclusion, inDeck });
}

/**
 * Local-only fallback for when EDHREC can't be reached for this commander.
 * Computes everything `estimateBracket` / `detectWinConditions` /
 * `buildBracketFitPlan` need — Game Changers, tagger roles, combos, curve —
 * none of which reads EDHREC, so the Power tab still gets a real bracket
 * instead of nothing. EDHREC-derived fields (grade, gaps, hidden gems, plan
 * score, cost/optimize lanes) are simply absent; `edhrecMissing` tells the UI
 * why, so it says so and offers a retry only where one can work.
 */
async function buildEdhrecMissingResult(
  params: AnalyzeCommanderDeckParams,
  scryfallBudget: ReturnType<typeof bestEffortBudget>,
  edhrecMissing: EdhrecMissing
): Promise<CommanderDeckAnalysisResult> {
  const { roleCounts } = computeRoleCounts(params.cards);
  const nonLand = params.cards.filter((c) => !frontTypeLine(c).toLowerCase().includes('land'));
  const averageCmc =
    nonLand.length > 0 ? nonLand.reduce((s, c) => s + (c.cmc ?? 0), 0) / nonLand.length : 0;
  const gameChangerNames = await scryfallBudget(
    getGameChangerNames(),
    new Set<string>(HARDCODED_GAME_CHANGERS)
  );
  const allCardNames = [...params.cards.map((c) => c.name), params.commander.name];
  if (params.partnerCommander) allCardNames.push(params.partnerCommander.name);
  const commanderNames = params.partnerCommander
    ? [params.commander.name, params.partnerCommander.name]
    : [params.commander.name];

  const gradeBracket = computeGradeAndBracket({
    allCardNames,
    detectedCombos: params.detectedCombos,
    averageCmc,
    bracketRoleCounts: roleCounts,
    gameChangerNames,
    commanderNames,
    allCards: params.cards,
    roleCounts,
    deckSize: params.deckSize,
    colorIdentity: params.colorIdentity,
  });

  const deckSynergy = analyzeDeckSynergy(params.cards);
  let winConditions: WinConditionAnalysis | undefined;
  try {
    winConditions = detectWinConditions({
      cards: params.cards,
      commander: params.commander,
      partnerCommander: params.partnerCommander,
      combosInDeck: (params.detectedCombos ?? []).map((c) => ({
        results: c.results,
        cards: c.cards,
        templatesSatisfied: c.templatesSatisfied,
      })),
      deckSynergy,
      format: 'commander',
      payoffs: deckComboPayoffs([...params.cards, params.commander]),
      leadWithPlan: true,
    });
  } catch (err) {
    logger.warn(
      '[CommanderDeckAnalysis] Win-condition detection failed (EDHREC-missing path):',
      err
    );
  }

  const bracketFit = buildBracketFitPlan(
    params.targetBracket ?? null,
    gradeBracket.bracketEstimation,
    {
      gameChangerNames,
      allCardNames,
      detectedCombos: params.detectedCombos ?? [],
      averageCmc,
      cardCmcMap: Object.fromEntries(
        params.cards.map((c) => [
          c.name,
          { cmc: c.cmc ?? 0, isLand: frontTypeLine(c).toLowerCase().includes('land') },
        ])
      ),
      roleCounts,
      targetPool: null,
      cardInclusionMap: {},
      oneAwayCombos: params.oneAwayCombos ?? [],
      gapAnalysis: [],
      commanderNames,
      deckFull: params.cards.length >= (params.mainboardTarget ?? params.deckSize),
    }
  );

  return {
    bracketEstimation: gradeBracket.bracketEstimation,
    winConditions,
    bracketFit,
    edhrecMissing,
  };
}

/**
 * Compute grade + bracket for a manually-built commander deck. Fetches (cached)
 * EDHREC data for the commander and derives every other input the generator
 * normally has in memory. Returns null on a genuinely unexpected failure
 * (tagger data, an oracle-text pass) — callers should leave the deck's
 * existing grade/bracket untouched in that case. When only EDHREC itself is
 * unreachable, this degrades to {@link buildEdhrecMissingResult} instead of
 * failing outright.
 */
export async function analyzeCommanderDeck(
  params: AnalyzeCommanderDeckParams
): Promise<CommanderDeckAnalysisResult | null> {
  try {
    const scryfallBudget = bestEffortBudget(SCRYFALL_BEST_EFFORT_BUDGET_MS);
    // Suggestion pools skip the price tail; a lookup left unanswered is partial.
    const lookup = (names: string[]) =>
      getCardsByNames(names, undefined, undefined, {
        priceTail: false,
        onUnanswered: scryfallBudget.miss,
      });
    // Ensure tagger data is loaded before any tagger-backed signal (roles, mass
    // land denial, extra turns, stax, tutors) is read. Without this await, a first
    // analysis racing the boot fetch computes every tagger signal as false and the
    // wrong result is then cached by signature until the deck changes (audit P1 #4).
    // loadTaggerData is idempotent and de-duped, so in the common case (already
    // loaded) this resolves immediately.
    await loadTaggerData();
    await scryfallBudget(loadCardFacts(), false); // premiumCards.ts reads the facts

    let edhrecData: EDHRECCommanderData;
    try {
      // The page the deck was built from (theme, bracket, budget), so every
      // play rate Coach quotes is the one generation read (deckEdhrecSource.ts).
      edhrecData = await fetchDeckEdhrecPage(
        params.commander,
        params.partnerCommander,
        params.edhrecSource
      );
    } catch (err) {
      const reason = edhrecMissingReason(err); // the bracket is local, so compute it anyway
      logger.warn(`[CommanderDeckAnalysis] EDHREC ${reason}, local-only bracket:`, err);
      return buildEdhrecMissingResult(params, scryfallBudget, reason);
    }
    if (isOfflineEmptyPage(edhrecData)) {
      return buildEdhrecMissingResult(params, scryfallBudget, 'offline');
    }

    // Bracket Fit: when the user has set a target bracket, also fetch the
    // target-bracket EDHREC pool — the card pool a deck at that bracket would
    // run, the source for downshift replacements and upshift adds. Best-effort:
    // an empty pool (offline / cache miss) degrades the plan to tagger-local
    // cuts only, never an error.
    // The page as the suggestion surfaces read it: high-lift and battle cards
    // join the pools, typed. Targets and themes still read the page as generation does.
    const typed = (page: EDHRECCommanderData) =>
      scryfallBudget(withUnpooledCards(page, lookup), page);
    const suggestionPage = await typed(edhrecData);
    let targetPool: EDHRECCommanderData | null = null;
    if (params.targetBracket) {
      try {
        const pool = params.partnerCommander
          ? await fetchPartnerCommanderData(
              params.commander.name,
              params.partnerCommander.name,
              undefined,
              params.targetBracket
            )
          : await fetchCommanderData(params.commander.name, undefined, params.targetBracket);
        // An empty pool (offline short-circuit / no data) is treated as "no pool"
        // so the engine flags offlineDegraded rather than matching nothing.
        targetPool = pool.cardlists.allNonLand.length > 0 ? await typed(pool) : null;
      } catch {
        targetPool = null;
      }
    }

    const { roleCounts } = computeRoleCounts(params.cards);
    const commanderProfile = buildCommanderProfile(params.commander, params.partnerCommander, {
      edhrecThemes: await pageThemesFor(edhrecData, params.commander, params.partnerCommander),
    });
    const commanders = [params.commander, params.partnerCommander ?? []].flat();
    const { roleTargets, overridePacing, overrideLandTarget } = deriveAnalysisTargets({
      commanders,
      cards: params.cards,
      deckSize: params.deckSize,
      edhrecData,
      sourceThemes: params.edhrecSource?.themes,
      profile: commanderProfile,
      build: params.build,
    });
    const nonLand = params.cards.filter((c) => !frontTypeLine(c).toLowerCase().includes('land'));
    const averageCmc =
      nonLand.length > 0 ? nonLand.reduce((s, c) => s + (c.cmc ?? 0), 0) / nonLand.length : 0;

    // Game changers are a Scryfall search on a cold cache; under a cooldown
    // the shared limiter would park it past the stall. The shared hardcoded
    // list is the same floor the live path itself falls back to.
    const gameChangerNames = await scryfallBudget(
      getGameChangerNames(),
      new Set<string>(HARDCODED_GAME_CHANGERS)
    );
    const cardInclusionMap = buildCardInclusionMap(
      edhrecData,
      params.cards.map((c) => c.name)
    );
    const deckSynergy = analyzeDeckSynergy(params.cards);
    // Win-condition detection: pure, composes existing signals (combos, synergy
    // axes, oracle text). Best-effort: failure leaves winConditions absent.
    let winConditions: WinConditionAnalysis | undefined;
    try {
      winConditions = detectWinConditions({
        cards: params.cards,
        commander: params.commander,
        partnerCommander: params.partnerCommander,
        combosInDeck: (params.detectedCombos ?? []).map((c) => ({
          results: c.results,
          cards: c.cards,
          templatesSatisfied: c.templatesSatisfied,
        })),
        deckSynergy,
        format: 'commander',
        payoffs: deckComboPayoffs([...params.cards, params.commander]),
        leadWithPlan: true,
      });
    } catch (err) {
      logger.warn('[CommanderDeckAnalysis] Win-condition detection failed:', err);
    }

    // The one Coach protection set (lib/coach/coach-protections.ts), read by every
    // cut path and the whole-deck objective: never a misfit, excess cut or downgrade.
    const coachProtection = createCoachProtections({
      commanders: [params.commander, ...(params.partnerCommander ? [params.partnerCommander] : [])],
      invested: deckSynergy.invested,
      inclusionOf: (n) => cardInclusionMap[n],
      gameChangerNames,
      altWinNames: new Set(
        [winConditions?.primary, ...(winConditions?.secondary ?? [])]
          .filter((w) => w?.category === 'alt-win')
          .flatMap((w) => w!.evidence)
      ),
    });
    const protectedNames = new Set(
      params.cards.filter((c) => coachProtection(c)).map((c) => c.name)
    );

    const allCardNames = [...params.cards.map((c) => c.name), params.commander.name];
    if (params.partnerCommander) allCardNames.push(params.partnerCommander.name);

    const gradeBracket = computeGradeAndBracket({
      allCardNames,
      detectedCombos: params.detectedCombos,
      averageCmc,
      deckScore: undefined,
      bracketRoleCounts: roleCounts,
      gameChangerNames,
      commanderNames: params.partnerCommander
        ? [params.commander.name, params.partnerCommander.name]
        : [params.commander.name],
      allCards: params.cards,
      roleCounts,
      roleTargets,
      edhrecData: suggestionPage,
      deckSize: params.deckSize,
      cardInclusionMap,
      colorIdentity: params.colorIdentity,
      overridePacing,
      overrideLandTarget,
    });

    // Small opportunistic lift seed set for the gap-analysis ranking below:
    // commander(s) + up to 4 clearly high-synergy deck cards, capped at 6
    // fetches total. fetchCardLiftPool never throws and caches per-slug for
    // 30min, so re-opening Coach is free; any failure just yields undefined,
    // leaving gap analysis identical to before lift existed.
    // Commander + high-synergy seeds only, not the whole deck —
    // widen to full-deck seeding if analysis-time lift proves worth the cost.
    let liftIndex: ReturnType<typeof buildLiftIndex> | undefined;
    let liftSeedCount = 0;
    try {
      const edhrecByName = new Map(edhrecData.cardlists.allNonLand.map((c) => [c.name, c]));
      // Signature cards by the shared E510 predicate; a deck card is looked up
      // by getByCardName so a DFC's full name finds EDHREC's front-face row.
      const highSynergyNames = params.cards
        .filter((c) => {
          if (c.isThemeSynergyCard) return true;
          const pooled = getByCardName(edhrecByName, c.name);
          return pooled != null && isSignatureSynergy(pooled);
        })
        .map((c) => c.name)
        .slice(0, 4);
      const seeds = [
        ...new Set(
          [params.commander.name, params.partnerCommander?.name, ...highSynergyNames].filter(
            (n): n is string => !!n
          )
        ),
      ].slice(0, 6);
      const seedPools = new Map<string, LiftEntry[]>();
      for (const seed of seeds) {
        const pool = await fetchCardLiftPool(seed);
        if (pool.length > 0) seedPools.set(seed, pool);
      }
      if (seedPools.size > 0) liftIndex = buildLiftIndex(seedPools);
      liftSeedCount = seedPools.size;
    } catch {
      liftIndex = undefined;
      liftSeedCount = 0;
    }

    // Dedupes against every card name, commanders included; `gapFit` applies before the cut.
    const { gapFit: fit, pricedGapFit } = params;
    const gapAnalysis = buildGapAnalysis(suggestionPage, allCardNames, {
      liftIndex,
      fit,
      limit: pricedGapFit ? Number.POSITIVE_INFINITY : undefined,
    });
    if (pricedGapFit) {
      const priced = await onCopies(scryfallBudget, [gapAnalysis], ([all]) =>
        cutGapsByPrice(all!, pricedGapFit, DEFAULT_GAP_LIMIT, params.mtgFormat, lookup).then(
          () => true
        )
      );
      // Cut off: unpriced rows, which the surfaces don't offer under a cap.
      if (!priced) gapAnalysis.splice(DEFAULT_GAP_LIMIT);
    }

    // Hidden gems (E146): underrated candidates the ranking above missed, backed
    // by lift / similar / axis evidence. Best-effort: a failure yields an empty
    // lane, never a failed analysis. Always an array so re-analysis clears stale rows.
    let hiddenGems: HiddenGemRow[] = [];
    try {
      await loadCardSimilar(); // soft-fails → getSimilarRank returns null
      hiddenGems = await scryfallBudget(
        computeHiddenGems({
          deckCards: params.cards,
          commanders: [
            params.commander,
            ...(params.partnerCommander ? [params.partnerCommander] : []),
          ],
          // Same fallback the editor uses: commander identities when the caller
          // didn't pass an explicit identity.
          colorIdentity: params.colorIdentity ?? [
            ...new Set([
              ...(params.commander.color_identity ?? []),
              ...(params.partnerCommander?.color_identity ?? []),
            ]),
          ],
          edhrecData: suggestionPage,
          mtgFormat: params.mtgFormat,
          gapNames: gapAnalysis.map((g) => g.name),
          liftIndex,
          similarRankFor: getSimilarRank,
          resolveCards: lookup,
        }),
        []
      );
    } catch (err) {
      logger.warn('[CommanderDeckAnalysis] Hidden gems skipped:', err);
    }

    // PlanScore (0-100, four weighted dimensions). The curve dim needs the curve-phase
    // analysis lifted out of the grade pass; if the grade branch didn't run
    // (no curvePhases), skip — the dashboard falls back to the letter grade.
    // Per-card EDHREC synergy — feeds both the PlanScore cardFit dim and the
    // Optimize cut guard (commander-defining payoffs are never auto-cut).
    const cardSynergyMap = buildCardSynergyMap(
      edhrecData,
      params.cards.map((c) => c.name)
    );

    // Native synergy engine over the deck's real oracle text. Drives both the
    // PlanScore "strategy" dimension (producer↔payoff balance, not EDHREC
    // conformance) and the Optimize cut guard (load-bearing cards never cut).
    const strategyEngine = buildStrategyEngineInput(deckSynergy, nonLand.length);

    let planScore: PlanScore | undefined;
    // E222: the misfit cascade computed for the cardFit sub-score, surfaced as
    // its own slim field. `computePlanScore` collapses `computeMisfits`' typed
    // reasons into a single 0-100 number, so every label and citation was being
    // discarded one line later; the Cuts lane can render them. Recomputed here
    // rather than threaded out of computePlanScore so that function's signature
    // and arithmetic stay byte-identical — it's a pure O(cards) map-lookup pass.
    let misfits: MisfitSummary[] | undefined;
    if (gradeBracket.curvePhases) {
      const commanderNames = [params.commander.name];
      if (params.partnerCommander) commanderNames.push(params.partnerCommander.name);
      const misfitInputs = {
        cards: params.cards,
        cardInclusionMap,
        cardSynergyMap,
        gapCandidates: gapAnalysis,
        commanderNames,
        blendedNames: params.archetypeBlendNames?.length
          ? new Set(params.archetypeBlendNames)
          : undefined,
        // A piece of a combo the deck has is never a misfit, as in every other
        // Coach cut (Altar of Dementia, added to finish a Krenko combo, came
        // straight back as a Cuts-lane misfit, T171 re-gate).
        protectedNames: new Set([
          ...protectedNames,
          ...(params.detectedCombos ?? []).filter((c) => c.isComplete).flatMap((c) => c.cards),
        ]),
        roleBalance: { roleOf: countedRoleOf, counts: roleCounts, targets: roleTargets },
      };
      misfits = summarizeMisfits(computeMisfits(misfitInputs));
      planScore = computePlanScore({
        roleCounts,
        roleTargets,
        curvePhases: gradeBracket.curvePhases,
        misfitInputs,
        // A gap the deck's money settings forbid is not one it is missing.
        gapCount: countHighValueGaps(pricedGapFit ? gapAnalysis.filter(pricedGapFit) : gapAnalysis),
        // Strategy from the deck's own producer↔payoff engine (oracle-text
        // grounded). Scores `partial` when no engine is detected.
        strategyEngine,
        sampleSize: edhrecData.stats?.numDecks ?? null,
      });
    }

    // Balanced cut/add optimize plan. Needs the full rich analysis (its
    // recommendations + role/curve/color/mana data drive the swaps); only
    // available when the grade branch ran. Manual decks have no must-include /
    // banned set, so those are empty.
    let optimizeSwaps: OptimizeSwaps | undefined;
    let costPlan: CostPlan | undefined;
    if (gradeBracket.analysis) {
      // Backfill price/cmc/type onto the EDHREC recommendation pool so the Cost
      // optimizer has priced alternatives and Optimize's curve-fill/confidence
      // bands work (the manual path doesn't get the generator's enrichment).
      await onCopies(scryfallBudget, [gradeBracket.analysis.recommendations], ([recs]) =>
        enrichRecommendationPrices(recs!, scryfallBudget.miss)
      );
      const swaps = computeOptimizeSwaps(
        gradeBracket.analysis,
        params.cards,
        cardInclusionMap,
        params.commander.name,
        params.partnerCommander?.name,
        new Set<string>(),
        new Set<string>(),
        params.detectedCombos,
        cardSynergyMap,
        protectedNames,
        // E71 Phase 4: lift co-play connectivity — protects package-connected
        // cards from the cutter and flags trusted no-link cards "off-package".
        liftIndex ? { index: liftIndex, seedCount: liftSeedCount } : undefined,
        (card, role) => roleIsIncidental(card, role, commanderProfile),
        params.mainboardTarget
      );
      optimizeSwaps = await dropUnbackedColorSwaps(
        swaps,
        colorMissReader(
          [params.commander, ...(params.partnerCommander ? [params.partnerCommander] : [])],
          params.cards
        )
      );
      // Budget downgrades: cheaper role-equivalents drawn from the same EDHREC
      // recommendation pool. USD-canonical (matches the baked recommendation
      // prices); currency localization is a future refinement.
      // Protect cards we must not suggest trimming: generator-stamped
      // must-includes (user/deck/combo), detected-combo pieces, and the
      // synergy load-bearing set — same intent as the optimizer's protection.
      const budgetProtected = new Set<string>([
        ...params.cards.filter((c) => c.isMustInclude).map((c) => c.name),
        ...(params.detectedCombos?.flatMap((combo) => combo.cards) ?? []),
        ...protectedNames, // saving money never costs the deck a held card
        // A utility land never makes way for a plain one, as in the replace
        // prompt (Boseiju out for Jungle Hollow, T171 re-gate).
        ...params.cards.filter(isUtilityLand).map((c) => c.name),
      ]);
      costPlan = buildCostPlan(
        params.cards,
        params.commander.name,
        params.partnerCommander?.name,
        gradeBracket.analysis.recommendations,
        { mustIncludeNames: budgetProtected, inclusionOf: (n) => cardInclusionMap[n] }
      );
    }

    // Price + rarity (and format legality) of every card Coach may suggest.
    // The page's rows are priced first: the oracle searches below are one
    // request per engine need, and the budget must not run out before prices.
    const pageIndex = buildPlayRateIndex(edhrecData);
    const stamp = (synergy?: SynergyAnalysis['suggestions']) =>
      onCopies(
        scryfallBudget,
        [gapAnalysis, optimizeSwaps?.additions, synergy],
        ([gaps, additions, suggestions]) =>
          stampCandidateCardData(
            {
              mtgFormat: params.mtgFormat,
              gaps,
              additions,
              synergy: suggestions,
              loose: (params.oneAwayCombos ?? []).flatMap((m) =>
                m.combo.cards
                  .filter((c) => m.missingOracleIds.includes(c.oracleId))
                  .map((c) => c.cardName)
              ),
              inclusionOf: (name) => lookupInclusion(pageIndex, name),
            },
            lookup
          )
      );
    const pageCards = await stamp();

    // Native synergy engine analysis + off-meta suggestions. Candidates come
    // from two pools: the EDHREC long tail (off-meta inclusion window, enriched
    // with oracle text) and a Scryfall oracle search per engine *need* that
    // surfaces genuinely off-meta cards the crowd never aggregated. The
    // classifier reads what each does; the suggester picks producer↔payoff
    // fills. Best-effort.
    let synergyAnalysis: SynergyAnalysis | undefined;
    try {
      const inDeck = new Set(params.cards.map((c) => c.name.toLowerCase()));
      inDeck.add(params.commander.name.toLowerCase());
      if (params.partnerCommander) inDeck.add(params.partnerCommander.name.toLowerCase());
      const edhrecInclusion = new Map<string, number>();
      for (const c of suggestionPage.cardlists.allNonLand)
        edhrecInclusion.set(c.name.toLowerCase(), c.inclusion);
      const candidateMeta = suggestionPage.cardlists.allNonLand
        .filter(
          (c) =>
            c.inclusion >= 2 &&
            c.inclusion <= 35 &&
            !inDeck.has(c.name.toLowerCase()) &&
            !isBasicLandName(c.name)
        )
        .sort((a, b) => b.inclusion - a.inclusion)
        .slice(0, 80);
      const candidates: SynergyCandidate[] = [];
      if (candidateMeta.length > 0) {
        const cardMap = await scryfallBudget(
          lookup(candidateMeta.map((c) => c.name)),
          new Map<string, ScryfallCard>()
        );
        const byName = new Map<string, ScryfallCard>();
        for (const sc of cardMap.values()) byName.set(sc.name.toLowerCase(), sc);
        for (const meta of candidateMeta) {
          const sc = byName.get(meta.name.toLowerCase());
          if (sc) candidates.push({ card: sc, inclusion: meta.inclusion });
        }
      }
      const colorIdentity = params.colorIdentity ?? params.commander.color_identity ?? [];
      const oracleCandidates = await scryfallBudget(
        sourceOracleCandidates(
          deckSynergy,
          colorIdentity,
          edhrecInclusion,
          inDeck,
          scryfallBudget.miss
        ),
        []
      );
      synergyAnalysis = buildSynergyAnalysis(deckSynergy, [...candidates, ...oracleCandidates]);
    } catch (err) {
      logger.warn('[CommanderDeckAnalysis] Synergy analysis failed:', err);
      synergyAnalysis = buildSynergyAnalysis(deckSynergy, []);
    }

    // A deck that builds a board isn't offered a symmetric wipe (E109/E112).
    const { buildRemovals: built, dismissedNames: hidden } = params;
    const excluded = coachExclusions(built, params.cards, deckSynergy, hidden);
    dropExcluded(gapAnalysis, (g) => g.name, excluded);
    dropExcluded(optimizeSwaps?.additions, (a) => a.name, excluded);
    dropExcluded(synergyAnalysis?.suggestions, (x) => x.cardName, excluded);
    if (prefersOneSidedWipes(commanders, commanderProfile, params.cards)) {
      await onCopies(scryfallBudget, [gapAnalysis, optimizeSwaps?.additions], ([gaps, adds]) =>
        dropSymmetricWipes([gaps!, adds ?? []], lookup)
      );
    }
    // Again for the synergy rows; the page's rows are cached by now.
    const suggestionCards = (await stamp(synergyAnalysis?.suggestions)) ?? pageCards ?? {};

    // Bracket Fit coaching plan — only when a target bracket is set. The engine
    // re-runs the real estimateBracket in its verify loop, so it must receive the
    // SAME card list `bracketEstimation` was built from (commanders included) to
    // stay consistent; commanders never appear in a trigger list so they're never
    // cut. Pure + synchronous: the target pool and oneAway combos are passed in.
    const bracketFit = buildBracketFitPlan(
      params.targetBracket ?? null,
      gradeBracket.bracketEstimation,
      {
        gameChangerNames,
        allCardNames,
        detectedCombos: params.detectedCombos ?? [],
        averageCmc,
        cardCmcMap: Object.fromEntries(
          params.cards.map((c) => [
            c.name,
            { cmc: c.cmc ?? 0, isLand: frontTypeLine(c).toLowerCase().includes('land') },
          ])
        ),
        roleCounts,
        roleTargets,
        targetPool,
        cardInclusionMap,
        oneAwayCombos: params.oneAwayCombos ?? [],
        gapAnalysis,
        commanderNames: params.partnerCommander
          ? [params.commander.name, params.partnerCommander.name]
          : [params.commander.name],
        // A full mainboard → pair upshift adds with a suggested cut, so they apply 1-for-1
        // instead of tripping the replace-when-full prompt. `cards` excludes commanders.
        deckFull: params.cards.length >= (params.mainboardTarget ?? params.deckSize),
      }
    );

    // Return only the lean, persistable fields — the rich `analysis` and
    // `curvePhases` were transient inputs and must not leak into the store.
    return {
      bracketEstimation: gradeBracket.bracketEstimation,
      deckGrade: gradeBracket.deckGrade,
      roleTargets,
      roleEdhrecCounts: computeEdhrecRoleTargets(edhrecData),
      gapAnalysis,
      hiddenGems,
      cardInclusionMap,
      planScore,
      misfits,
      edhrecNumDecks: edhrecData.stats?.numDecks ?? null,
      optimizeSwaps,
      costPlan,
      synergyAnalysis,
      winConditions,
      bracketFit,
      suggestionCards,
      ...(scryfallBudget.missed() && { partial: true, settled: scryfallBudget.settled() }),
    };
  } catch (err) {
    logger.warn('[CommanderDeckAnalysis] Failed to analyze manual deck:', err);
    return null;
  }
}
