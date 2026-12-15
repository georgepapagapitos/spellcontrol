import { logger } from '@/lib/util/logger';
import { formatMoney } from '@/lib/collection/format-money';
import type {
  ScryfallCard,
  GeneratedDeck,
  DeckCategory,
  EDHRECCard,
  EDHRECCommanderData,
  TargetBracket,
  GapAnalysisCard,
  CoherenceFinding,
  CoherenceRepair,
  Customization,
  DetectedCombo,
  ComboUpsideNote,
} from '@/deck-builder/types';
import {
  getCardsByNames,
  getCardPrice,
  getFrontFaceTypeLine,
  upgradeCardPrintings,
  validateScryfallFilter,
  isMdfcLand,
  isChannelLand,
  setForceLiveSearch,
} from '@/deck-builder/services/scryfall/client';
import { type AlternatePoolResult } from './phaseAlternatePool';
import { pageThemesFor } from './deckEdhrecSource';
import { fetchCommanderData, fetchSaltIndex } from '@/deck-builder/services/edhrec/client';
import {
  getCardRole,
  validateCardRole,
  getCardSubtype,
  isUntapProducer,
  isBlinkProducer,
  isExileProducer,
  isExtraCombatPiece,
  isOneSidedWipe,
  getWipeScope,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import {
  computeGradeAndBracket,
  computeRoleCounts,
  countedRoleOf,
  buildInclusionIndex,
  lookupInclusion,
} from './commanderDeckAnalysis';
import {
  estimatePacingFromStats,
  decideBuildArchetype,
  loadCardEvidence,
  isBoardCentricPlan,
} from './roleTargets';
import { buildCommanderProfile, isTribalProfile } from './commanderProfile';
import { ARCHETYPE_LABEL } from './strategyVocabulary';
import { Archetype } from '@/deck-builder/types';
import type { ArchetypeProvenance, Pacing, RoleTargetBreakdown } from '@/deck-builder/types';
import * as wholeDeckSearch from './deckGeneration/wholeDeckSearchStep';
import { resolveBuildPlan, wantsExtraCombat } from './deckGeneration/buildPlan';
import { loadUserLists } from '@/deck-builder/hooks/useUserLists';
import {
  fitsColorIdentity,
  exceedsMaxPrice,
  exceedsMaxRarity,
  constrainsToCollection,
  runsDeckFitFills,
  storedStrategyFor,
  notInCollection,
  isDeadInIdentity,
  isOwnedBudgetExempt,
  isOwnedRarityExempt,
  notOnArena,
  exceedsCmcCap,
  notLegalForFormat,
  violatesUserCaps,
  userCapsWithoutPrice,
  fitsSpellSlot,
  withFrontFaces,
  exceedsBudget,
} from './deckFilters';
import { computeEffectiveNonBasicLandCount } from './targetCounts';
import { BudgetTracker } from './budgetTracker';
import { reserveLandBudget } from './landBudgetReserve';
import { BracketGuard, bracketCeilings, ceilingsAreOpen } from './bracketGuard';
import { isPermanentFastManaGameChanger } from './bracketEstimator';
import {
  mergeWithAllNonLand,
  isHighSynergyCard,
  PRICE_SANITY_RATIO,
  PRICE_SANITY_INCLUSION_BAND,
} from './cardPicking';
import { commanderMustSurvive, makeProtectionAdmits } from './deckGeneration/protectionPicks';
import {
  buildFinalRoleCapOverflowNote,
  buildRoleCapOverflowNote,
  withoutDanglingPointer,
} from './deckGeneration/roleCapNote';
import { achievableComboPieces } from './deckGeneration/comboLines';
import {
  categorizeCards,
  stampRoleSubtypes,
  collectSwapCandidates,
  routeCardByType,
  roleCapTolerance,
  ROLE_CAP_HATCH_MAX_PER_PASS,
} from './categorize';
import {
  fillWithScryfall,
  exceedsFillCeilings,
  recordFillSeat,
  type FillHardGates,
} from './scryfallFill';
import { fetchPassingWindows, holdSpellsToFilter, windowFetcher } from './fetchPassingWindows';
import { buildPrintingPriceNote } from './printingPriceNote';
import { isUnsupportedSynergyPayoff } from './synergyDependency';
import {
  computePackageBoosts,
  computeLiftPickBoosts,
  filterLiftEligible,
  computeUntapVisibilityBoosts,
  computeBlinkVisibilityBoosts,
  computeExileVisibilityBoosts,
  computeExtraCombatVisibilityBoosts,
  tallyAxisInvestment,
} from './packageBoost';
import { buildManabaseSummary } from './manabaseMath';
import { auditDeckCoherence } from './coherenceAudit';
import { summarizeSeatedBlend } from './archetypeBlend';
import {
  buildSubstitutionPlan,
  type SubstituteCandidate,
  type SubstituteRow,
} from './substituteFinder';
import { sameType } from '@/lib/coach/card-matching';
import { resolveOwnedCards } from './ownedCardResolution';
import { pageInclusionOf, weakestFirst, shareKeeper, seatsAsNonbo } from './ownedShareEviction';
import { ownedShareHeld } from './deckGeneration/ownedShareHeld';
import { deckLandPriceFacts, withNonbasicShortfall } from './deckGeneration/nonbasicShortfallNote';
import { computeTargetMisses, poolExhaustionCause } from './targetMisses';
import {
  buildUnownedLeftOutNote,
  finalDeckMembership,
  gapsOutsideDeck,
  survivingSubstitutionRows,
} from './finalDeckDisclosure';
import { buildPriceCapLeftOutNote, findPriceCapLeftOut } from './priceCapLeftOut';
import { resolveMultiCopyCards } from './multiCopy';
import { generateLands, CHANNEL_LAND_BOOST, MDFC_LAND_BOOST } from './landGenerator';
import { basicLandGetter, readBasicShortfall } from './deckGeneration/basicShortfallPhase';
import { resolveManaPhilosophy } from './manaPhilosophy';
import { assertCommandersEligible, commanderPreviewNote } from './commanderEligibility';
import { loadPdhRarity } from '@/lib/deck/pdh-rarity';
import {
  pickEdhrecTypePass,
  baselineComboSeats,
  bumpRoleAndSubtypeCounts,
  scryfallFallbackTypePass,
  type TypePassContext,
  type ScryfallFallbackContext,
} from './deckGeneration/typePassPick';

import {
  type GenerationContext,
  createState,
  markUsed as stMarkUsed,
  applyBans,
  markBanned,
  addMustInclude as stAddMustInclude,
  getComboBoosts as stGetComboBoosts,
  countAllCards as stCountAllCards,
  protectedMustIncludeNames,
  SeatedNames,
} from './deckGeneration/state';
import {
  detectCombosPhase,
  finalComboList,
  newlyCompletedComboNotes,
  refreshComboCompleteness,
} from './deckGeneration/phaseDetectCombos';
import { gapAnalysisPhase } from './deckGeneration/phaseGapAnalysis';
import { liftPicksPhase } from './deckGeneration/phaseLiftPicks';
import { collectEarlyLiftSeeds, ensureLiftPools, getLiftIndex } from './deckGeneration/liftPools';
import * as buildAround from './deckGeneration/buildAround';
import * as forcedPicks from './deckGeneration/forcedPicks';
import * as anotherTake from './deckGeneration/anotherTake';
import { deckScorePhase } from './deckGeneration/phaseDeckScore';
import { cardRelevancyPhase } from './deckGeneration/phaseCardRelevancy';
import type { ComboSeedInput } from './deckGeneration/comboSeeding';
import { boostManyCombos, MANY_COMBOS } from './deckGeneration/comboManyBoost';
import { chooseSeeds, seedCompletionPhase } from './deckGeneration/phaseSeedCompletion';
import { saltedPool } from './deckGeneration/saltPool';
import { stapleManaRocksPhase, STAPLE_ROCK_NAMES } from './deckGeneration/phaseStapleManaRocks';
import { guaranteeStaples } from './deckGeneration/phaseStapleGuarantee';
import { takeResult, verifyTake } from './deckGeneration/takeVerify';
import * as takeProtect from './deckGeneration/takeProtect';
import { finalStatsPhase } from './deckGeneration/phaseFinalStats';
import { applyComboFloor } from './deckGeneration/phaseApplyComboFloor';
import {
  applyBracketConvergence,
  reconvergeUntilStable,
} from './deckGeneration/phaseBracketConverge';
import { applyCoherenceRepair } from './deckGeneration/phaseCoherenceRepair';
import type { BudgetConvergeContext } from './deckGeneration/phaseBudgetConverge';
import * as budgetPass from './deckGeneration/budgetLastResort';
import { isTake } from './deckGeneration/takeBudgetOrder';
import { applyRoleSurplusRebalance } from './deckGeneration/phaseRoleSurplusRebalance';
import { buildRoleDeficitNotes } from './deckGeneration/roleDeficitNotes';
import { applyLandSqueezeReconcile } from './deckGeneration/phaseLandSqueezeReconcile';
import { applyFlagshipSeating } from './deckGeneration/phaseFlagshipSeating';
import { sweepUnownedLands } from './deckGeneration/ownedLandSweep';
import { buildComboAuditBracketBlockNote, seeksCombos } from './deckGeneration/comboBracketRule';
export { buildComboAuditBracketBlockNote };
import { floorColorSourcesPhase } from './deckGeneration/colorSourceFloor';
import {
  runLandDeficitTopUp,
  runLastResortLandFill,
  landTopUpContextFor,
} from './deckGeneration/landTopUp';
import {
  acquireCommanderDataPhase,
  acquireCardPoolPhase,
  retryOnce,
  buildTaggerIntegrityNote,
  buildComboIntegrityNote,
  buildSubstituteIntegrityNote,
  fetchPoolWithFallback,
  buildBracketPoolFallbackNote,
  clearGenerationCache,
  type PoolRung,
  type PoolFallbackCause,
} from './deckGeneration/dataAcquisition';
import { comboIntegrityAuditPhase } from './deckGeneration/phaseComboAudit';
import { revertBrokenComboAdds } from './deckGeneration/comboAddRevert';
import { postGenFixupPhase } from './deckGeneration/phasePostGenFixup';
import { smartTrimPhase, computeTrimResistance } from './deckGeneration/phaseSmartTrim';
import { wildcardScanPhase } from './deckGeneration/phaseWildcardScan';
import { dialSeedPhase } from './deckGeneration/phaseDialSeed';
import { deckThemeFidelity } from './deckGeneration/themeFidelityData';
import {
  MUST_INCLUDE_BOOST,
  LAND_PROTECTION_BOOST,
  COMBO_TRIM_BOOST,
  ROLE_DEFICIT_TRIM_BOOST,
  ROLE_SURPLUS_TRIM_PENALTY,
  STAPLE_PROTECTION_BOOST,
  PROTECTION_PIECE_BOOST,
  FREE_INTERACTION_BOOST,
} from './deckGeneration/trimResistanceConstants';
import { frontFaceName } from '@/lib/cards/card-text';

// Re-exported so existing consumers keep importing from here (stable public API).
export { calculateStats } from './deckStats';
export { stampRoleSubtypes } from './categorize';
export { CHANNEL_LAND_BOOST, MDFC_LAND_BOOST } from './landGenerator';
export {
  MUST_INCLUDE_BOOST,
  LAND_PROTECTION_BOOST,
  COMBO_TRIM_BOOST,
  ROLE_DEFICIT_TRIM_BOOST,
  ROLE_SURPLUS_TRIM_PENALTY,
  STAPLE_PROTECTION_BOOST,
  PROTECTION_PIECE_BOOST,
  FREE_INTERACTION_BOOST,
};
export type { GenerationContext };
export {
  retryOnce,
  buildTaggerIntegrityNote,
  buildComboIntegrityNote,
  buildSubstituteIntegrityNote,
  fetchPoolWithFallback,
  buildBracketPoolFallbackNote,
  clearGenerationCache,
  computeTrimResistance,
};
export type { PoolRung, PoolFallbackCause };

/**
 * Return the simple card type string from a lowercased type line, or null for
 * lands and unrecognized types. Used for counting/targeting by type.
 */
function getSimpleCardType(typeLine: string): string | null {
  if (typeLine.includes('land')) return null;
  return typeLine.includes('creature')
    ? 'creature'
    : typeLine.includes('instant')
      ? 'instant'
      : typeLine.includes('sorcery')
        ? 'sorcery'
        : typeLine.includes('artifact')
          ? 'artifact'
          : typeLine.includes('enchantment')
            ? 'enchantment'
            : typeLine.includes('planeswalker')
              ? 'planeswalker'
              : null;
}

/**
 * Compose `landCountNote` — still composed late, from FINAL deck state (the
 * deck's own final average CMC, and the delivered land count when it moved),
 * never from auto-tune-time curve values, which go stale the moment
 * coherence-repair/bracket-convergence swap the deck afterward. But the
 * "Auto-tuned to N" headline number is the tune's RESOLVED target, not the
 * delivered count: downstream phases (colorless-pool backfill, coherence
 * repair) can legitimately deliver more/fewer lands than the tune resolved,
 * and printing the delivered count as if the tune chose it misstates what the
 * auto-tune did (a Kozilek tune of 36 delivering 40 read as "Auto-tuned to
 * 40"). When the two differ, both are disclosed. `isLowConfidence` softens the
 * archetype reference when the label came only from the oracle-text
 * keyword-vote heuristic, not a real EDHREC theme or user pick — naming a
 * wrong archetype ("for a Voltron deck") is worse than naming none ("for this
 * deck's profile").
 *
 * E100: `nonBasicLandCount`/`effectiveNonBasicLandCount` are optional — every
 * live-differ reviewer flagged the nonbasic-budget scaling (see
 * computeEffectiveNonBasicLandCount) as a silent composition change when it
 * fired, so it gets the same disclosure treatment as the delivered-count
 * clause above: named only when it actually raised the budget above the
 * user's own number.
 */
export function buildLandCountNote(params: {
  resolvedLandCount: number;
  finalLandCount: number;
  archetype: Archetype;
  isLowConfidence: boolean;
  edhrecRampCount: number;
  finalAvgCmc: number;
  nonBasicLandCount?: number;
  effectiveNonBasicLandCount?: number;
  /** True when the resolved/final delta is pool exhaustion (see
   *  buildPoolExhaustionNote), not a legitimate downstream adjustment —
   *  suppresses the "Delivered X after post-tune deck adjustments" clause so
   *  this note doesn't misattribute the cause (LIVE-CONFIRMED: an invalid
   *  Scryfall filter shipped "Auto-tuned to 36 lands … Delivered 98 after
   *  post-tune deck adjustments" — buildPoolExhaustionNote is the honest
   *  explanation instead). */
  deliveredByPoolExhaustion?: boolean;
}): string {
  const label = ARCHETYPE_LABEL[params.archetype];
  const archetypeText = params.isLowConfidence
    ? "for this deck's profile"
    : `for ${/^[AEIOU]/i.test(label) ? 'an' : 'a'} ${label} deck`;
  const deliveredClause =
    params.finalLandCount !== params.resolvedLandCount && !params.deliveredByPoolExhaustion
      ? ` Delivered ${params.finalLandCount} after later adjustments.`
      : '';
  const nonBasicClause =
    params.effectiveNonBasicLandCount != null &&
    params.nonBasicLandCount != null &&
    params.effectiveNonBasicLandCount > params.nonBasicLandCount
      ? ` Nonbasic land budget raised to ${params.effectiveNonBasicLandCount} to match.`
      : '';
  return `${params.resolvedLandCount} lands ${archetypeText}: ${params.edhrecRampCount} ramp slots, average mana value ${params.finalAvgCmc.toFixed(1)}.${deliveredClause}${nonBasicClause} Set a count under Customize to change it.`;
}

/**
 * Disclosure for the OTHER way the delivered land count can differ from what
 * the user typed — not the archetype auto-tune (buildLandCountNote above),
 * but targetCounts.ts's own sane-bounds clamp (a below-floor request raised
 * to the deck-size-scaled minimum, or an absurd request capped to
 * deckCards-1). LIVE-CONFIRMED: `landCount: 25` shipped 33 lands with no note
 * at all — only the auto-tune branch composed one. Undefined when the plan
 * matches what was typed (the common case).
 *
 * `plannedLandCount` and `finalLandCount` are kept separate on purpose — a
 * live rerun caught the clamp note itself misreporting the floor (a 32-floor
 * request said "needs at least 33", where 33 was a LATER +1 land-generation
 * adjustment, not the clamp): `plannedLandCount` is targetCounts.ts's own
 * clamped target (the real floor/ceiling this note explains), `finalLandCount`
 * is what generation actually delivered afterward — named only when it goes
 * on to differ from the plan too.
 */
/**
 * Disclosure for a build with no EDHREC decks behind it: a brand-new or
 * obscure commander (EDHREC keeps a page with zero decks for spoiled cards),
 * or a page that couldn't be loaded. The generator then ranks cards by
 * function and format-wide popularity, which reads nothing like "what other
 * players run with this commander" — and nothing said so. `numDecks` null
 * means no page was loaded at all. Undefined when there's real data.
 */
export function buildEdhrecCoverageNote(
  commanderLabel: string,
  numDecks: number | null
): string | undefined {
  if (numDecks !== null && numDecks > 0) return undefined;
  const lead =
    numDecks === null
      ? `Couldn't load EDHREC data for ${commanderLabel}`
      : `EDHREC has no decks for ${commanderLabel} yet`;
  return `${lead}. Built from card function and overall Commander play instead.`;
}

/**
 * E405: the land sliders pre-fill from EDHREC's average when a commander is
 * picked, so the requested count is often EDHREC's, not the player's. Said
 * "You set land count to 29" for Thrasios + Tymna, whose pair page averages
 * 29. When the request matches the average of the page this build read, the
 * note names it; otherwise it stays neutral, since a pre-fill from a different
 * page (no bracket, say) can't be told apart from a typed value.
 */
export function buildLandCountClampNote(
  requestedLandCount: number,
  plannedLandCount: number,
  finalLandCount: number,
  edhrec?: { label: string; averageLands: number }
): string | undefined {
  if (requestedLandCount === plannedLandCount) return undefined;
  const clause =
    plannedLandCount > requestedLandCount
      ? `needs at least ${plannedLandCount}`
      : `only has room for ${plannedLandCount}`;
  const deliveredClause =
    finalLandCount !== plannedLandCount ? ` Delivered ${finalLandCount}.` : '';
  const lead =
    edhrec?.averageLands === requestedLandCount
      ? `EDHREC's average for ${edhrec.label} is ${requestedLandCount} lands`
      : `The land count was set to ${requestedLandCount}`;
  return `${lead}, but this deck size ${clause}.${deliveredClause}`;
}

/**
 * Root-cause-honest disclosure for pool exhaustion (LIVE-CONFIRMED three
 * ways: an invalid Scryfall filter, a thin owned-only pool, and a plain
 * budget/price/rarity/arena/bracket squeeze with neither of those set). When
 * the nonland pool runs dry, the shortfall gets absorbed into extra basic
 * lands by whichever fill/reconcile phase happens to still be running — not
 * only `runLastResortLandFill`'s own `basicLandFillCount`, which under-counts
 * it when an earlier phase (e.g. the land-squeeze reconcile) already
 * absorbed the gap into the land count before the last-resort fill ever
 * ran. Comparing the FINAL delivered land count against `targets.lands` (the
 * pre-generation plan — fixed once by calculateTargetCounts and never
 * mutated afterward) catches the excess regardless of which phase produced
 * it. Every extra land is disclosed (E529): the old 3-land "rounding" band
 * hid real padding, since land generation delivers its planned count exactly.
 */
export function buildPoolExhaustionNote(params: {
  plannedLandCount: number;
  finalLandCount: number;
  finalNonLandCount: number;
  hasScryfallQuery: boolean;
  hasCollectionNames: boolean;
}): string | undefined {
  const excess = params.finalLandCount - params.plannedLandCount;
  if (excess <= 0) return undefined;
  const cause = poolExhaustionCause({
    collectionConstrains: params.hasCollectionNames,
    hasScryfallQuery: params.hasScryfallQuery,
  });
  const spellWord = params.finalNonLandCount === 1 ? 'spell' : 'spells';
  return `Ran out of cards after ${params.finalNonLandCount} ${spellWord}. ${excess} slot${excess === 1 ? ' is a basic land' : 's are basic lands'} because ${cause} left too few options.`;
}

/**
 * Compose the honest budget disclosure from the FINAL deck total (summed
 * after every mutating phase, including budget convergence — see
 * phaseBudgetConverge.ts). Three outcomes:
 *  - Under budget, no convergence needed: undefined (nothing to say).
 *  - Convergence brought an over-budget deck in: names the substitution count.
 *  - Still over budget after convergence gave up: names the total, the
 *    overage, the substitution count, and WHY it's stuck (residualReason) —
 *    falling back to the older "combo upgrades skipped" clause when
 *    convergence never ran (e.g. offline, no EDHREC pool).
 */
export function buildOverBudgetNote(params: {
  finalTotal: number;
  deckBudget: number;
  currency: 'USD' | 'EUR';
  comboBudgetSkipCount: number;
  /** Substitutions phaseBudgetConverge applied (0 when it never ran/found nothing). */
  convergedSwapCount?: number;
  /** Honest reason convergence stopped short of budget — set only when still over. */
  residualReason?: string;
  /** E281: finalTotal excludes owned cards (ignoreOwnedBudget) — say so. */
  ownedExcluded?: boolean;
  /** E1116: under budget with combo upgrades skipped, say so with the total (a
   *  take's note; a plain build's still says it without the total). */
  skippedWithTotal?: boolean;
}): string | undefined {
  const sym = params.currency === 'EUR' ? '€' : '$';
  const subject = params.ownedExcluded ? "Cards you'd buy total" : 'Deck totals';
  const swaps = params.convergedSwapCount ?? 0;
  const swapWord = swaps === 1 ? 'substitution' : 'substitutions';

  if (!exceedsBudget(params.finalTotal, params.deckBudget)) {
    if (swaps > 0) {
      return `${subject} ${sym}${params.finalTotal.toFixed(2)}. ${swaps} ${swapWord} kept it under your ${sym}${params.deckBudget} budget.`;
    }
    if (params.skippedWithTotal && params.comboBudgetSkipCount > 0)
      return `${subject} ${sym}${params.finalTotal.toFixed(2)}. Some combo upgrades were skipped to honor your ${sym}${params.deckBudget} budget.`;
    return undefined;
  }

  const over = params.finalTotal - params.deckBudget;
  const substitutionClause = swaps > 0 ? ` after ${swaps} ${swapWord}` : '';
  // The "why stuck" reason gets its own sentence (capitalized, since the
  // source strings are lowercase fragments); the older combo-skip disclosure
  // reads the same way, and only ever applies when convergence never ran.
  const tail = params.residualReason
    ? `. ${params.residualReason.charAt(0).toUpperCase()}${params.residualReason.slice(1)}.`
    : params.comboBudgetSkipCount > 0
      ? '. Some combo upgrades were skipped for budget.'
      : '.';
  return `${subject} ${sym}${params.finalTotal.toFixed(2)}, ${sym}${over.toFixed(2)} over your ${sym}${params.deckBudget} budget${substitutionClause}${tail}`;
}

// ─── Role-cap gate for backfill paths outside cardPicking.ts/scryfallFill.ts ──
// (E77 iter-4 round 2). Both callers below already hold a full ScryfallCard
// (no pre-built cardRoleMap needed, unlike the EDHREC-pool picker), so a
// direct validateCardRole check is the smaller diff than threading through
// RoleCapConfig/RoleCapGate. Same cap shape (target + roleCapTolerance) as
// every other gated path — one constant, three surfaces.
export function isOverRoleCap(
  card: ScryfallCard,
  roleTargets: Record<RoleKey, number> | null,
  currentRoleCounts: Record<RoleKey, number>
): boolean {
  if (!roleTargets) return false;
  const role = validateCardRole(card);
  if (!role) return false;
  const target = roleTargets[role] ?? 0;
  if (target <= 0) return false;
  return (currentRoleCounts[role] ?? 0) >= target + roleCapTolerance(target);
}

export function bumpRoleCapCount(
  card: ScryfallCard,
  roleTargets: Record<RoleKey, number> | null,
  currentRoleCounts: Record<RoleKey, number>,
  overflowCounts: Partial<Record<RoleKey, number>>,
  isOverflow: boolean
): void {
  if (!roleTargets) return;
  const role = validateCardRole(card);
  if (!role) return;
  currentRoleCounts[role] = (currentRoleCounts[role] ?? 0) + 1;
  if (isOverflow) overflowCounts[role] = (overflowCounts[role] ?? 0) + 1;
}

export function roleCapOverage(
  card: ScryfallCard,
  roleTargets: Record<RoleKey, number> | null,
  currentRoleCounts: Record<RoleKey, number>
): number {
  if (!roleTargets) return 0;
  const role = validateCardRole(card);
  if (!role) return 0;
  return (currentRoleCounts[role] ?? 0) - (roleTargets[role] ?? 0);
}

// The role-cap overflow note moved to deckGeneration/roleCapNote.ts (E532, to
// keep this file under its size ceiling); re-exported for existing importers.
export { buildRoleCapOverflowNote };

/**
 * E80 product ruling: price-sanity (cardPicking.ts's priceSanityTieBreak)
 * ships as the DEFAULT, not an opt-in. `customization.priceSanity` is the
 * escape hatch, not the primary switch — undefined defers to budgetOption:
 * ON normally, OFF when the user explicitly asked for the 'expensive' pool
 * (they already told the generator they want premium picks; the tie-break
 * would just fight that choice). An explicit true/false always wins over
 * the budgetOption inference.
 */
export function resolvePriceSanity(
  customization: Pick<Customization, 'priceSanity' | 'budgetOption'>
): boolean {
  return customization.priceSanity ?? customization.budgetOption !== 'expensive';
}

/**
 * Disclosure for the price-sanity tie-break (E80) — mirrors the
 * buildRoleCapOverflowNote idiom: one terse note naming the total, not
 * per-card spam. Undefined when the count is zero (off via
 * budgetOption='expensive'/explicit false, or no qualifying
 * same-role/comparable-inclusion/dramatic-price-gap pair ever survived to
 * the final deck — see countFinalPriceSanityPicks, its only caller).
 */
export function buildPriceSanityNote(decidedCount: number): string | undefined {
  if (decidedCount <= 0) return undefined;
  return `Picked ${decidedCount} cheaper card${decidedCount === 1 ? '' : 's'} over near-identical pricier ones. Set Card pool to Expensive to keep the pricier picks.`;
}

/**
 * E126 fix-round: the count buildPriceSanityNote receives MUST be derived
 * post-hoc from the FINAL deck, never from cardPicking.ts's
 * `priceSanityDecided` (a Set the pick comparator populates whenever
 * priceSanityTieBreak's verdict flips priority's own pick during a sort). A
 * differ audit proved that collector dishonest at disclosure altitude twice
 * over: (1) it counts comparator FIRINGS, not surviving picks — Array.sort()
 * only makes O(n log n) comparisons and its exact comparison set is an
 * implementation detail, so between two runs that shipped BYTE-IDENTICAL
 * decklists the count still shifted (krenko 15→13, yuriko 26→28); (2) on a
 * sythis build whose only visible swap ADDED a pricier card, the note still
 * claimed "one more cheaper pick" — the decided pair's cheap member never
 * shipped, but nothing rechecked that. This is the same defect
 * buildComboUpsideNotes' doc already diagnosed for the combo-upside note
 * (a deep-pool piece is never directly compared against the pool's real
 * cheap staple, so a comparator-collector stays empty despite real upside)
 * and countFinalWipeAsymmetry already fixed for wipe-asymmetry (E109) —
 * mirrors both: scans the FINAL deck against the same batch-fetched EDHREC
 * pool picking actually drew from, deterministic and independent of
 * sort/comparator internals. For every shipped card, counts it once if the
 * pool held a same-role, comparable-inclusion (within
 * PRICE_SANITY_INCLUSION_BAND), dramatically-pricier (>= PRICE_SANITY_RATIO)
 * alternative that never made the deck — i.e. this exact card really did
 * win its slot over a premium near-equivalent. Gated on `priceSanityEnabled`
 * (mirrors countFinalWipeAsymmetry's `preferAsymmetricWipes` gate) so a cheap
 * card that made the deck for ordinary reasons while the tie-break was off
 * never gets credited as "preferred".
 */
export function countFinalPriceSanityPicks(
  finalDeckCards: readonly ScryfallCard[],
  edhrecData: EDHRECCommanderData | null | undefined,
  poolCardMap: ReadonlyMap<string, ScryfallCard>,
  currency: 'USD' | 'EUR',
  priceSanityEnabled: boolean
): number {
  if (!priceSanityEnabled || !edhrecData || poolCardMap.size === 0) return 0;

  const inclusionIndex = buildInclusionIndex(edhrecData);
  const finalNames = new Set(finalDeckCards.map((c) => c.name));
  let count = 0;

  for (const card of finalDeckCards) {
    const role = validateCardRole(card);
    if (!role) continue;
    const price = parseFloat(getCardPrice(card, currency) ?? '');
    if (!isFinite(price) || price <= 0) continue;
    const cardInclusion = inclusionIndex.get(card.name) ?? 0;

    const passedOverPremium = [...poolCardMap].some(([altName, altCard]) => {
      if (altName === card.name || finalNames.has(altName)) return false;
      if (validateCardRole(altCard) !== role) return false;
      if (
        Math.abs((inclusionIndex.get(altName) ?? 0) - cardInclusion) > PRICE_SANITY_INCLUSION_BAND
      ) {
        return false;
      }
      const altPrice = parseFloat(getCardPrice(altCard, currency) ?? '');
      if (!isFinite(altPrice) || altPrice <= 0) return false;
      return altPrice / price >= PRICE_SANITY_RATIO;
    });

    if (passedOverPremium) count += 1;
  }

  return count;
}

/**
 * E110 disclosure — DISCLOSURE-ONLY (stance 2026-07-06). Bracket and budget are
 * ORTHOGONAL knobs: a Bracket 1/2 ("Exhibition"/"Core", the casual end) ask
 * constrains power/rules, NOT price. With no explicit budget the generator still
 * optimizes card quality, which can ship an expensive deck (atraxa-b2 shipped
 * $582 labeled "Core"). This note names that so a casual-bracket user isn't
 * blindsided by the sticker price — it changes NOTHING about composition or the
 * total, it only explains the number. Undefined unless all three hold: a
 * casual-bracket ask (<= 2), no budget set, and the total clears the threshold.
 */
export const BRACKET_PRICE_DISCLOSURE_THRESHOLD = 400;
export function buildBracketPriceDisclosureNote(params: {
  targetBracket: TargetBracket | undefined;
  deckBudget: number | null;
  finalTotal: number;
  currency: 'USD' | 'EUR';
}): string | undefined {
  const { targetBracket, deckBudget, finalTotal, currency } = params;
  if (deckBudget !== null) return undefined; // budget set → price is already an explicit knob
  if (typeof targetBracket !== 'number' || targetBracket > 2) return undefined;
  if (finalTotal <= BRACKET_PRICE_DISCLOSURE_THRESHOLD) return undefined;
  const sym = currency === 'EUR' ? '€' : '$';
  return `Bracket ${targetBracket} limits power, not price. The deck totals ${sym}${finalTotal.toFixed(2)}. Set a budget to cap cost.`;
}

/** A `gameChangerLimit` under bracket 4/5's Game Changer ceiling silently caps the deck. */
export function buildGameChangerBracketConflictNote(
  targetBracket: TargetBracket | undefined,
  maxGameChangers: number
): string | undefined {
  if (targetBracket !== 4 && targetBracket !== 5) return undefined;
  const allowance = bracketCeilings(targetBracket).gameChangers;
  if (maxGameChangers >= allowance) return undefined;
  const limitText = maxGameChangers === 0 ? 'zero' : `${maxGameChangers}`;
  return `Bracket ${targetBracket} allows ${allowance === Infinity ? 'unlimited' : `up to ${allowance}`} Game Changers, but your Game Changer limit caps this deck at ${limitText}. Raise it under Customize.`;
}

/**
 * Disclosure for the E109 board-centric wipe-asymmetry treatment — mirrors
 * the buildPriceSanityNote idiom (one terse note, not per-card spam).
 * Undefined when the deck's plan wasn't board-centric (isBoardCentricPlan),
 * so neither half of the treatment ever fired.
 *
 * `oneSidedWipeCount`/`totalWipeCount` MUST be counted over the FINAL
 * shipped deck (see the caller — nonLandCards, after every trim/repair/
 * convergence pass), never from the pick-time tie-break's `decided` set:
 * that set only records which pairs the SORT happened to compare during a
 * type pass, not which of those cards actually survived to the deck (a
 * later pass can cut one). Composing from the final deck is what makes this
 * note honest by construction — it can only ever claim credit for a wipe
 * that's actually still there.
 */
export function buildWipeAsymmetryNote(
  targetShaved: boolean,
  oneSidedWipeCount: number,
  totalWipeCount: number
): string | undefined {
  if (!targetShaved && oneSidedWipeCount <= 0) return undefined;
  const clauses: string[] = [];
  if (targetShaved) clauses.push('it runs one fewer board wipe');
  if (oneSidedWipeCount > 0) {
    clauses.push(
      oneSidedWipeCount < totalWipeCount
        ? `${oneSidedWipeCount} of its ${totalWipeCount} wipes ${oneSidedWipeCount === 1 ? 'spares' : 'spare'} your own board`
        : totalWipeCount === 1
          ? 'its wipe spares your own board'
          : `all ${totalWipeCount} of its wipes spare your own board`
    );
  }
  return `This deck builds a board, so ${clauses.join(' and ')}.`;
}

/**
 * Counts one-sided vs total boardwipe-role cards over the FINAL shipped
 * deck (see buildWipeAsymmetryNote's doc for why this must be post-hoc, not
 * derived from the pick-time tie-break's `decided` set — a card the
 * comparator preferred can still get cut by a later trim/repair/convergence
 * pass; `decided` says nothing about survival). `preferAsymmetricWipes`
 * gates the one-sided count to 0 when the preference was never active for
 * this generation — a one-sided wipe that made the deck through ordinary
 * EDHREC inclusion (not because of this treatment) shouldn't be credited as
 * "preferred".
 */
export function countFinalWipeAsymmetry(
  finalNonLandCards: ScryfallCard[],
  preferAsymmetricWipes: boolean
): { oneSidedCount: number; totalCount: number } {
  const wipes = finalNonLandCards.filter((c) => countedRoleOf(c) === 'boardwipe');
  return {
    oneSidedCount: preferAsymmetricWipes ? wipes.filter((c) => isOneSidedWipe(c)).length : 0,
    totalCount: wipes.length,
  };
}

/**
 * Disclosure for the E111 qualified-payoff pick-time gate's escape hatch —
 * mirrors the buildRoleCapOverflowNote idiom. A qualified ETB/death payoff
 * (Ayara, First of Locthwain-style: "another black creature") the deck can't
 * feed is normally skipped in favor of an unqualified equivalent already
 * available; this counts the rarer case where the hatch seated it anyway
 * because nothing else was left to fill the slot. Undefined when the hatch
 * never actually fired.
 */
export function buildQualifiedPayoffGateNote(overflowCount: number): string | undefined {
  if (overflowCount <= 0) return undefined;
  return `Kept ${overflowCount} payoff${overflowCount === 1 ? '' : 's'} the deck can't fully feed yet.`;
}

/**
 * E82 fix-round: phaseLandSqueezeReconcile.ts's `cut`/`wildcardsKept` are
 * correct as of the moment that phase runs, but combo audit / coherence
 * repair / budget convergence / bracket convergence all run AFTER it and can
 * still cut a wildcard it just kept, or (far rarer) re-add a name it just
 * cut — those phases have their own disclosure (coherenceRepairs,
 * surplusConversions, …) for whatever THEY change, so this note must not
 * keep naming a card that no longer reflects the truth. Reconciles the
 * phase's own lists to the actual FINAL deck: a "kept" wildcard is only
 * disclosed if it's still in the deck; a "cut" incumbent is only disclosed
 * if it never came back. Guarantees every name buildLandSqueezeTrimNote
 * receives is on the correct side of `finalNonLandNames` — the property a
 * differ audit (E82 attempt 6 fix-round) caught missing: a misattributed
 * "kept" wildcard that was actually an unchanged holdover, and a "cut"
 * incumbent that was never in the deck at all (both symptoms of composing
 * straight from the phase's own intermediate lists instead of the final
 * state).
 */
export function reconcileLandSqueezeDisclosure(
  cut: readonly string[],
  wildcardsKept: readonly string[],
  finalNonLandNames: ReadonlySet<string>
): { cut: string[]; wildcardsKept: string[] } {
  return {
    cut: cut.filter((name) => !finalNonLandNames.has(name)),
    wildcardsKept: wildcardsKept.filter((name) => finalNonLandNames.has(name)),
  };
}

/**
 * E88 + E82 attempt 6 disclosure (E94 fix-round: cause-honest wording) —
 * names the cards phaseLandSqueezeReconcile.ts cut to bring the deck back to
 * size after auto-tuning land count, plus (independently) any leftover cards
 * its wildcard scan added that outscored an incumbent. Composed POST-HOC from
 * the phase's own `cut`/`wildcardsKept` lists (never from inside a sort
 * comparator — see buildComboUpsideNotes's doc for why comparator-side
 * collection is structurally unreliable) — callers MUST run them through
 * `reconcileLandSqueezeDisclosure` first so both lists already agree with the
 * final deck. Undefined when neither the squeeze cut nor the wildcard scan
 * did anything (the common case).
 *
 * The combined `cutNames` list is ONE sort/cut over both the land-delta's own
 * casualties and the wildcard scan's incumbent displacements (not N
 * independent swaps — see phaseLandSqueezeReconcile.ts's header), so there's
 * no per-cut attribution to whether a wildcard "caused" it. The one honest
 * split available is aggregate: `landDriven = cutNames.length -
 * wildcardsKept.length` is the count the land-count raise alone would have
 * required even with zero wildcard activity; anything beyond that is the
 * wildcard scan's own doing. When `landDriven <= 0` the land-count raise (if
 * any) needed no casualties at all — every cut is wildcard-driven, so the
 * note names ONLY the wildcard cause, never blaming the land count for cuts
 * it didn't need (this previously misfired on an exactly-37 resolve, which
 * took zero slots of its own, and could even go negative for a
 * land-count-lowering tune).
 *
 * `finalLandCount` must be the squeeze's own intended target
 * (`resolvedLandCount`), NOT whatever `categories.lands.length` ends up as
 * after later phases run — a downstream pool-exhaustion pad (see
 * buildPoolExhaustionNote) can inflate the deck's actual land count well
 * past what this squeeze ever asked for, and reporting that inflated number
 * here misattributes the exhaustion pad to this deliberate raise
 * (LIVE-CONFIRMED: "Raising lands to 98 cost 2 spell slots" when the squeeze
 * itself only ever targeted ~38).
 */
export function buildLandSqueezeTrimNote(
  cutNames: readonly string[],
  wildcardsKept: readonly string[],
  finalLandCount: number
): string | undefined {
  if (cutNames.length === 0 && wildcardsKept.length === 0) return undefined;

  const wildcardCount = wildcardsKept.length;
  const landDriven = cutNames.length - wildcardCount;
  const cutList = cutNames.join(', ');
  const wildcardList = wildcardsKept.join(', ');

  if (landDriven > 0 && wildcardCount > 0) {
    return `Raising lands to ${finalLandCount} cost ${landDriven} spell slot${landDriven === 1 ? '' : 's'}. ${wildcardCount} stronger card${wildcardCount === 1 ? '' : 's'} (${wildcardList}) bumped ${cutNames.length} weaker pick${cutNames.length === 1 ? '' : 's'}: ${cutList}.`;
  }
  if (landDriven > 0) {
    return `Raising lands to ${finalLandCount} cost ${landDriven} spell slot${landDriven === 1 ? '' : 's'}. Cut the ${cutNames.length === 1 ? 'lowest-value pick' : 'lowest-value picks'}: ${cutList}.`;
  }
  // landDriven <= 0 (including the defensive negative case — wildcardsKept
  // can't exceed cutNames.length without landDriven going negative, which
  // still belongs here: the land count isn't the cause either way): every
  // cut is the wildcard scan's own doing, so no land-count blame at all.
  if (cutNames.length === 0) {
    // Only reachable post-reconcileLandSqueezeDisclosure: a downstream repair
    // restored every originally-cut incumbent while the kept wildcards stayed
    // genuine adds — nothing left to name as "displaced".
    return `${wildcardCount} stronger card${wildcardCount === 1 ? '' : 's'} (${wildcardList}) added, nothing needed to be cut.`;
  }
  return `${wildcardCount} stronger card${wildcardCount === 1 ? '' : 's'} (${wildcardList}) replaced ${cutNames.length === 1 ? 'the lowest-value pick' : 'the lowest-value picks'}: ${cutList}.`;
}

/**
 * Combo-upside price disclosure: priceSanityTieBreak (cardPicking.ts)
 * deliberately never fights a live combo-assembly boost — an expensive combo
 * piece SHOULD beat a cheap same-role staple when it's genuinely 2-of-3
 * toward an engine. Correct, but silent: the user pays the premium without
 * being told why.
 *
 * This is deliberately a POST-HOC search, not a comparator-collector: an
 * earlier version tried to record evidence from inside the sort comparator
 * (priceSanityTieBreak), but a live Kozilek run proved that structurally
 * dead — Array.sort() only makes O(n log n) comparisons, and a deep-pool
 * combo piece (Grim Monolith, 22% inclusion) is never directly compared
 * against the pool's actual cheap staple (Mind Stone, 86% inclusion); their
 * relative order is inferred transitively through other comparisons instead.
 * The evidence map stayed empty all generation despite 4 incomplete combos
 * and a picked expensive piece. So instead of trying to catch the moment
 * price-sanity stands down, this scans the FINAL deck directly: for every
 * shipped card carrying a live combo boost whose combo(s) are all still
 * incomplete, it searches the whole EDHREC candidate pool (the same
 * batch-fetched map picking actually drew from) for a same-role,
 * higher-or-equal-inclusion, dramatically-cheaper card that never made the
 * deck — deterministic, independent of sort/comparator internals.
 */
export function buildComboUpsideNotes(
  finalDeckCards: readonly ScryfallCard[],
  staticComboBoosts: ReadonlyMap<string, number>,
  detectedCombos: DetectedCombo[] | undefined,
  edhrecData: EDHRECCommanderData | null | undefined,
  poolCardMap: ReadonlyMap<string, ScryfallCard>,
  currency: 'USD' | 'EUR'
): ComboUpsideNote[] | undefined {
  if (!detectedCombos || detectedCombos.length === 0 || !edhrecData || poolCardMap.size === 0) {
    return undefined;
  }

  const inclusionIndex = buildInclusionIndex(edhrecData);
  const finalNames = new Set(finalDeckCards.map((c) => c.name));
  const notes: ComboUpsideNote[] = [];

  for (const card of finalDeckCards) {
    if ((staticComboBoosts.get(card.name) ?? 0) <= 0) continue;

    // Nearest-to-complete incomplete combo this card belongs to (fewest
    // missing pieces first) — the most informative one to name. A card
    // whose every combo went on to complete already paid for itself.
    const incomplete = detectedCombos
      .filter((dc) => !dc.isComplete && dc.cards.includes(card.name))
      .sort(
        (a, b) => a.missingCards.length - b.missingCards.length || a.cards.length - b.cards.length
      );
    const dc = incomplete[0];
    if (!dc) continue;

    const price = parseFloat(getCardPrice(card, currency) ?? '');
    if (!isFinite(price) || price <= 0) continue;

    const role = validateCardRole(card);
    if (!role) continue; // same role-gate the picker's price-sanity tie-break uses

    const cardInclusion = inclusionIndex.get(card.name) ?? 0;

    // Cheapest same-role, higher-or-equal-inclusion, dramatically-cheaper
    // alternative that never made the final deck.
    let cheapest: { name: string; price: number } | undefined;
    for (const [altName, altCard] of poolCardMap) {
      if (altName === card.name || finalNames.has(altName)) continue;
      if ((inclusionIndex.get(altName) ?? 0) < cardInclusion) continue;
      if (validateCardRole(altCard) !== role) continue;
      const altPrice = parseFloat(getCardPrice(altCard, currency) ?? '');
      if (!isFinite(altPrice) || altPrice <= 0) continue;
      if (price / altPrice < PRICE_SANITY_RATIO) continue;
      if (!cheapest || altPrice < cheapest.price) cheapest = { name: altName, price: altPrice };
    }
    if (!cheapest) continue;

    notes.push({
      name: card.name,
      price: formatMoney(price, { currency, wholeDollars: true }),
      produces: dc.results.join(', ') || 'a combo',
      missingCards: dc.missingCards,
      ownedPieces: dc.cards.length - dc.missingCards.length,
      totalPieces: dc.cards.length,
      comparedName: cheapest.name,
      comparedPrice: formatMoney(cheapest.price, { currency, wholeDollars: true }),
    });
  }
  return notes.length > 0 ? notes : undefined;
}

/**
 * Per-card pick provenance (S2 — "every generated card can answer 'why is
 * this here'"). Assembled over the FINAL non-land deck so it reflects
 * whatever survived every mutating phase — reuses fields/lists already
 * computed for other disclosures (isMustInclude/isStapleRock/
 * isThemeSynergyCard are persisted on the card; wildcardsKept and
 * boostProvenance are populated during type-pass picking) rather than
 * threading new plumbing through each individual pick site. Priority order
 * (first matching bucket wins): must-include > combo-floor add > staple rock
 * > wildcard flex slot > theme-synergy list > a live package/lift/visibility
 * boost > plain EDHREC signal > Scryfall shortfall fill. Repair/converge/
 * rebalance swaps (coherenceRepairs, budgetRepairs, surplusConversions,
 * flagshipSeatings) are layered on top of this at report-assembly time
 * (buildReport.ts), since those arrays are only finalized after generation.
 */
export const THIN_POOL_FILL_LABEL = 'Filled by a broader card search';

/**
 * E282: narrow the similar-commander pool injections to what actually shipped
 * (mirrors summarizeSeatedBlend) and compose the disclosure + provenance label.
 */
export function summarizeSeatedSimilarPool(
  injectedNames: readonly string[],
  commanders: readonly string[],
  finalDeck: readonly { name: string }[],
  ownedOnPage?: number
): { names: string[] | undefined; note: string | undefined; provenance: string | undefined } {
  if (injectedNames.length === 0 || commanders.length === 0)
    return { names: undefined, note: undefined, provenance: undefined };
  const inDeck = new Set(finalDeck.map((c) => c.name.toLowerCase()));
  const names = injectedNames.filter((n) => inDeck.has(n.toLowerCase()));
  if (names.length === 0) return { names: undefined, note: undefined, provenance: undefined };
  const who = commanders.join(', ');
  return {
    names,
    note:
      `${names.length} card${names.length === 1 ? '' : 's'} you own came from similar commanders' decks (${who})` +
      (ownedOnPage != null
        ? `. Only ${ownedOnPage} of your cards are on this commander's page.`
        : '.'),
    provenance: `From similar commanders' decks (${who})`,
  };
}

/**
 * E282: owned-only thin-pool disclosure. Names the nonland slots the
 * commander's own EDHREC data couldn't fill from the collection (provenance
 * = the broader-search label), weakest first — no lift link to the deck,
 * then globally least-played — so the user knows which cards to eye for a
 * swap. Undefined when every slot came from the commander's data.
 */
export function buildThinPoolFillNote(params: {
  nonLandCards: readonly ScryfallCard[];
  cardProvenance: Record<string, string>;
  liftScoreOf: (name: string) => number;
}): string | undefined {
  const fills = params.nonLandCards.filter(
    (c) => params.cardProvenance[c.name] === THIN_POOL_FILL_LABEL
  );
  if (fills.length === 0) return undefined;
  const rank = (c: ScryfallCard) => c.edhrec_rank ?? 1_000_000;
  const weakest = [...fills]
    .sort((a, b) => params.liftScoreOf(a.name) - params.liftScoreOf(b.name) || rank(b) - rank(a))
    .slice(0, 5)
    .map((c) => c.name);
  const slots = fills.length === 1 ? '1 slot' : `${fills.length} slots`;
  return `${slots} came from your collection outside this commander's EDHREC data. Weakest first: ${weakest.join(', ')}. Coach can suggest swaps.`;
}

export function assembleCardProvenance(params: {
  nonLandCards: readonly ScryfallCard[];
  cardInclusionMap: Record<string, number> | undefined;
  boostProvenance: ReadonlyMap<string, string>;
  wildcardsKept: readonly string[];
  comboFloorAdd: { name: string; reason: string } | null;
  /** Selected EDHREC theme names, for the "From your X theme" label. Empty
   *  when no theme was selected (isThemeSynergyCard can still be true — it
   *  also flags EDHREC's own topcards/gamechangers lists). */
  themeNames: readonly string[];
  /** Why each Staples/Synergy dial seed (phaseDialSeed.ts) or card a take kept is here. */
  seedReasons?: ReadonlyMap<string, string>;
}): Record<string, string> {
  const themeProvenanceLabel =
    params.themeNames.length > 0
      ? `From your ${params.themeNames.join(', ')} theme`
      : 'High-synergy pick for this commander';
  const wildcardNames = new Set(params.wildcardsKept);
  const cardProvenance: Record<string, string> = {};
  for (const card of params.nonLandCards) {
    if (card.isMustInclude && ['dial', 'take'].includes(card.mustIncludeSource ?? '')) {
      cardProvenance[card.name] =
        params.seedReasons?.get(card.name) ?? 'Placed by your Staples/Synergy setting';
    } else if (card.isMustInclude) {
      cardProvenance[card.name] = 'You required this card';
    } else if (params.comboFloorAdd && params.comboFloorAdd.name === card.name) {
      cardProvenance[card.name] = params.comboFloorAdd.reason;
    } else if (card.isStapleRock || STAPLE_ROCK_NAMES.has(card.name)) {
      // E532: a type pass now seats Sol Ring and Arcane Signet first as
      // staples, before the auto-include runs, and they read as lift picks.
      cardProvenance[card.name] = 'Auto-included staple mana rock';
    } else if (wildcardNames.has(card.name)) {
      cardProvenance[card.name] = 'A wildcard pick for its overall power';
    } else if (card.isThemeSynergyCard) {
      cardProvenance[card.name] = themeProvenanceLabel;
    } else if (params.boostProvenance.has(card.name)) {
      cardProvenance[card.name] = params.boostProvenance.get(card.name)!;
    } else if ((params.cardInclusionMap?.[card.name] ?? 0) > 0) {
      cardProvenance[card.name] = 'EDHREC staple for this commander';
    } else {
      cardProvenance[card.name] = THIN_POOL_FILL_LABEL;
    }
  }
  return cardProvenance;
}

// ── Smart Trim resistance constants (priority-aware, role-aware, combo-aware) ──
// Live in deckGeneration/trimResistanceConstants.ts (E88, imported up top) so
// phaseLandSqueezeReconcile.ts can reuse them without a circular import back
// into this file.

// E89 (iter-7 Slice E) — a commander-side "wants untap" signal distinct from
// isUntapProducer. Urianger Augurelt's real oracle text (verified against
// Scryfall) has no untap wording at all — his Draw/Play Arcanum abilities
// are both plain "{T}: ..." activated abilities, so what he "wants" is extra
// activations of his OWN ability, not producing untaps for others. Excludes
// bare mana abilities ("{T}: Add ...") so a mana-dork commander alone
// doesn't trip this — module-scope so it's a pure, unit-testable function
// independent of generateDeck's closure (see computeTrimResistance above).
const REUSABLE_TAP_ABILITY = /\{T\}:(?!\s*Add\b)/i;
export function hasReusableTapAbility(card: ScryfallCard): boolean {
  const text = card.oracle_text ?? card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ?? '';
  return REUSABLE_TAP_ABILITY.test(text);
}

// iter-8 Slice B — a commander-side "wants exile-matters" signal distinct
// from isExileProducer. Urianger Augurelt's own text is real-verified as a
// non-match for isExileProducer (his "exile" clause is never immediately
// followed by "the top ... cards of your library" — that phrase belongs to
// the prior clause describing what was looked at), but his top-line ability
// ("Whenever you play a land from exile or cast a spell from exile, you gain
// 2 life") is a genuine cast-from-exile payoff identity — module-scope so
// it's a pure, unit-testable function, same placement reasoning as
// hasReusableTapAbility above.
const EXILE_PAYOFF = /\bwhenever you (?:play|cast)\b[\s\S]{0,20}?\bfrom exile\b/i;
export function hasExilePayoffIdentity(card: ScryfallCard): boolean {
  const text = card.oracle_text ?? card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ?? '';
  return EXILE_PAYOFF.test(text);
}

/**
 * Public entry point. For the default EDHREC mode this is a passthrough. For the
 * alternative generators it forces all card fetches to the live API for the
 * duration of the build (the offline query parser can't evaluate otag:/art:/year<=).
 * The mode constraint itself is appended to `scryfallQuery` INSIDE generateDeckInner,
 * after the pool is built — so it reflects the pool's *effective* constraint (e.g.
 * a historical year that was relaxed to find enough cards), keeping the strict
 * printing-upgrade and fallback fills in lockstep with what was actually fetched.
 */
export async function generateDeck(context: GenerationContext): Promise<GeneratedDeck> {
  // E530: an illegal commander refuses to build, naming why, before any fetch.
  // A previewed one builds, and the deck says it isn't legal until it releases.
  if (context.customization.mtgFormat === 'paupercommander') await loadPdhRarity();
  assertCommandersEligible(context);
  const deck = await generateDeckForMode({
    ...context,
    customization: buildAround.asMustIncludes(context.customization),
    collectionNames: withFrontFaces(context.collectionNames),
  });
  const previewNote = commanderPreviewNote(
    context.commander,
    context.partnerCommander,
    context.customization.mtgFormat
  );
  return previewNote ? { ...deck, commanderPreviewNote: previewNote } : deck;
}

async function generateDeckForMode(context: GenerationContext): Promise<GeneratedDeck> {
  const mode = context.customization.generationMode ?? 'edhrec';
  // PDH always sources from the Scryfall alt-pool (EDHREC has no data for
  // non-legendary uncommon commanders), so it takes the force-live path even
  // in the default mode — the offline parser can't evaluate f:paupercommander.
  const isPdh = (context.customization.mtgFormat ?? 'commander') === 'paupercommander';
  if (mode === 'edhrec' && !isPdh) return generateDeckInner(context);

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(
      isPdh
        ? 'Pauper Commander builds need an internet connection. Reconnect and try again.'
        : 'Alternative modes need an internet connection. Reconnect, or switch to Standard (EDHREC) mode.'
    );
  }

  setForceLiveSearch(true);
  try {
    return await generateDeckInner(context);
  } finally {
    setForceLiveSearch(false);
  }
}

// Main deck generation function
async function generateDeckInner(context: GenerationContext): Promise<GeneratedDeck> {
  const { commander, partnerCommander, colorIdentity, customization, onProgress } = context;
  const mode = customization.generationMode ?? 'edhrec';
  // Captured from the alternative-pool build so the finished deck can report how
  // it was made (e.g. a relaxed historical year). Null on EDHREC mode.
  let altPool: AlternatePoolResult | null = null;

  const state = createState(context);
  const {
    usedNames,
    bannedCards,
    categories,
    currentCurveCounts,
    currentRoleCounts,
    currentSubtypeCounts,
    staticComboBoosts,
    comboCardNames,
    gameChangerCount,
    mustIncludeNames,
    mustIncludeSources,
  } = state;
  const {
    format,
    maxCardPrice,
    budgetOption,
    targetBracket,
    maxRarity,
    maxCmc,
    arenaOnly,
    preferredSet,
    maxGameChangers,
    deckBudget,
    currency,
    ignoreOwnedBudget,
    ignoreOwnedRarity,
    collectionStrategy,
    collectionOwnedPercent,
    comboCountSetting,
    selectedThemesWithSlugs,
  } = state.cfg;
  // Reassignable: the alternative generators append their (post-relaxation)
  // constraint to this after the pool is built, so the strict printing upgrade
  // and Scryfall fallback fills enforce exactly the pool's effective filter.
  let scryfallQuery = state.cfg.scryfallQuery;
  // Up-front, unbatched syntax + pool-size check — before any pool work — so
  // an invalid or over-narrow filter fails loudly instead of silently starving
  // every downstream fill into a basics pile (LIVE-CONFIRMED: the batched
  // upgrade-search's own check doesn't reliably surface it, and `garbage((` is
  // a valid Scryfall name search; see validateScryfallFilter's doc).
  await validateScryfallFilter(scryfallQuery, state.context.colorIdentity);
  const markUsed = (name: string) => stMarkUsed(state, name);
  const addMustInclude = (name: string, source: 'user' | 'deck' | 'combo') =>
    stAddMustInclude(state, name, source);
  const getComboBoosts = () => stGetComboBoosts(state);
  const userLists = loadUserLists();
  applyBans(state, userLists);
  logger.debug(
    `[DeckGen] Budget settings: deckBudget=${deckBudget}, maxCardPrice=${maxCardPrice}, budgetOption=${budgetOption}, currency=${currency}${ignoreOwnedBudget ? ', ignoring owned for budget' : ''}${ignoreOwnedRarity ? ', ignoring owned for rarity' : ''}`
  );

  // Log banned cards if any
  if (bannedCards.size > 0) {
    logger.debug(`[DeckGen] Excluding ${bannedCards.size} banned cards:`, [...bannedCards]);
  }

  // Log collection mode
  if (context.collectionNames) {
    logger.debug(
      `[DeckGen] Collection mode (${collectionStrategy}${collectionStrategy === 'partial' ? `, ${collectionOwnedPercent}%` : ''}): ${constrainsToCollection(collectionStrategy) ? 'restricting to' : 'prioritizing'} ${context.collectionNames.size} owned cards`
    );
  }

  // Add commander(s) to used names
  markUsed(commander.name);
  if (partnerCommander) {
    markUsed(partnerCommander.name);
  }
  const commanderNames = [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])];

  // --- Phase A: Data Acquisition (skippable via generation cache) ---
  // See deckGeneration/dataAcquisition.ts for the cache-check/prefetch-battery
  // implementation (moved verbatim, E68 mechanical split).
  const acquireDataResult = await acquireCommanderDataPhase(state);
  const integrityNotes = acquireDataResult.integrityNotes;

  // Balanced roles tracking — declared at outer scope so return statement can access them
  let roleTargets: Record<RoleKey, number> | null = null;
  let roleTargetBreakdown: Record<RoleKey, RoleTargetBreakdown> | undefined;
  // Which precedence tier decided detectedArchetype — persisted onto the
  // build report (S3) so the archetype label the user sees always names
  // where it came from instead of just asserting a value.
  let detectedArchetypeProvenance: ArchetypeProvenance = 'oracle-text';
  // resolvedPacing is set after edhrecData is available; detectedPacing mirrors it for the return value
  let resolvedPacing: Pacing = 'balanced';
  let detectedPacing: Pacing = 'balanced';
  let swapCandidates: Record<string, ScryfallCard[]> | undefined;
  // Per-card pick provenance (S2 — "why is this here"). `boostProvenance`
  // records, per candidate name, which live package/lift/visibility boost
  // (if any) drove a type-pass pick — populated inside withPackageBoosts
  // below, read back in the final cardProvenance pass near the return so it
  // survives every mutating phase in between. `comboFloorAdd` captures the
  // one card (if any) the combo-floor phase seeds, so its distinct "completes
  // the combo" reason can override the generic EDHREC/boost bucket that same
  // name would otherwise land in.
  const boostProvenance = new Map<string, string>();
  let comboFloorAdd: { name: string; reason: string } | null = null;
  // Land count: resolved once (flat default or archetype-aware auto-tune) so
  // the actual generation math and the post-generation grader agree on the
  // same target — see computeGradeAndBracket call below.
  let resolvedLandCount = customization.landCount;
  let landCountNote: string | undefined;
  // Whether the auto-tune actually changed the land count (decided early,
  // needs EDHREC pool data before any card is picked) — the note *text* is
  // composed later from final state (see landCountNote assembly near the
  // return) so it never disagrees with what actually shipped.
  let landCountAutoTuned = false;
  let edhrecRampCountForNote: number | undefined;
  // E109: whether the board-centric wipe-target shave actually fired (see
  // the balancedRoles branch below) — the note text is composed later from
  // final state, same "decide early, compose late" split as landCountNote.
  let wipeAsymmetryTargetShaved = false;
  // E109: whether the wipe-asymmetry selection preference was active for
  // this generation (isBoardCentricPlan). Declared here (not as a
  // block-scoped const at its assignment site) because the final-deck note
  // composition needs it, and that runs after the EDHREC-data branch that
  // assigns it has already closed.
  let preferAsymmetricWipes = false;
  // E80 product ruling: price-sanity ships as the DEFAULT (see
  // resolvePriceSanity). Hoisted here (not block-scoped at its original
  // pick-time site) for the same reason as preferAsymmetricWipes above — the
  // E126 post-hoc price-sanity note composed at the end of generateDeck()
  // needs this same value, and it depends only on `customization`, already
  // in scope this early.
  const priceSanity = resolvePriceSanity(customization);
  // E231 mana-philosophy wheel — null (the shipped default) leaves generateLands
  // byte-identical. Hoisted here for the same reason as priceSanity above: both
  // generateLands call sites below need it.
  const manaPhilosophy = resolveManaPhilosophy(customization);
  // True when detectedArchetype came only from the oracle-text keyword-vote
  // heuristic (commanderProfile.primaryArchetype) — neither the user's own
  // theme picks nor EDHREC's own ranked commander-page themes resolved to a
  // real archetype. Softens landCountNote's copy in that low-confidence case.
  let archetypeIsLowConfidence = false;
  // Combo-completion budget disclosure: how many combo-audit/combo-floor
  // candidates were skipped for exceeding the budget cap (see budgetNote below).
  let comboBudgetSkipCount = 0;
  // E104: combo-audit adds auditAdd() blocked at the target-bracket ceiling after a
  // weak card was already evicted (the rare running-count race; comboBracketRule.ts).
  let comboAuditBracketBlockCount = 0;
  // Explicit user/deck must-includes that intake couldn't seat (off-color, not
  // legal in the format, capped, not on Arena, or unresolvable) — surfaced in
  // the build report so a forced pick never vanishes silently. Combo-sourced
  // picks are excluded: their skips are by design (owned-only, legality).
  const skippedMustIncludes: { name: string; reason: string }[] = [];
  // E1148: forced previews seated (their set isn't out yet), with the date.
  const seatedForcedPreviews: ScryfallCard[] = [];
  // Explicit must-includes seated OVER the game-changer limit or max card
  // price — must-includes are forced (never dropped for these two reasons),
  // but seating one silently past a limit the user set is its own gap
  // (LIVE-CONFIRMED: a $0.25 maxCardPrice with a must-include over that price
  // shipped with no word it happened). Separate from skippedMustIncludes
  // (those cards never made the deck) so the combo-seed "fully assembled"
  // banner in BuildReportPanel, which keys off mustIncludeSkippedNote, is
  // never told a seated card was dropped.
  const overriddenMustIncludes: { name: string; reason: string }[] = [];
  let mustIncludeOverrideNote: string | undefined;

  // Process must-include cards FIRST — they get priority over all other selections
  // Track where each must-include came from (first source wins)

  // Locked cards (deck-locks) first: the 'deck' source survives an owned-only build.
  for (const name of customization.lockedCards || []) addMustInclude(name, 'deck');
  // Persistent user must-includes
  for (const name of customization.mustIncludeCards || []) {
    addMustInclude(name, 'user');
  }
  // Applied include user lists
  for (const ref of customization.appliedIncludeLists || []) {
    if (ref.enabled) {
      const list = userLists.find((l) => l.id === ref.listId);
      if (list) {
        for (const name of list.cards) {
          addMustInclude(name, 'user');
        }
      }
    }
  }
  // Optimization deck cards (from build-from-deck flow)
  if (context.optimizeDeckCards && context.optimizeDeckCards.length > 0) {
    for (const name of context.optimizeDeckCards) {
      addMustInclude(name, 'deck');
    }
  }
  // Temporary must-include cards (from combo panel)
  const tempIncludes = customization.tempMustIncludeCards ?? [];
  if (tempIncludes.length > 0) {
    logger.debug(`[DeckGen] Temp must-include cards:`, tempIncludes);
    for (const name of tempIncludes) {
      addMustInclude(name, 'combo');
    }
  }

  // A must-include that's also on the ban list silently no-ops inside
  // addMustInclude (deckGeneration/state.ts) — route it through the same
  // skip-note channel as every other dropped forced pick (LIVE-CONFIRMED:
  // Lathril + "Elvish Archdruid" in both lists shipped neither the card nor
  // any note).
  for (const name of state.mustIncludeBanConflicts) {
    skippedMustIncludes.push({ name, reason: 'also on your ban list' });
  }

  if (mustIncludeNames.length > 0) {
    onProgress?.('Adding your picks…', 3);
    logger.debug(
      `[DeckGen] Processing ${mustIncludeNames.length} must-include cards:`,
      mustIncludeNames
    );

    const mustIncludeMap = await getCardsByNames(mustIncludeNames, undefined, preferredSet, {
      arenaOnly,
    });
    // getCardsByNames keys results by Scryfall's CANONICAL card name, but
    // Scryfall fuzzy-resolves punctuation/case differences (e.g. a stored
    // "Comet Stellar Pup" → "Comet, Stellar Pup"). A direct .get(requestedName)
    // would then MISS a card Scryfall actually found and silently drop the
    // user's forced pick. Index the results by a normalized name so the lookup
    // survives that mismatch.
    const normalizeName = (n: string) =>
      n
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const mustIncludeByNormalized = new Map<string, ScryfallCard>();
    for (const c of mustIncludeMap.values()) {
      mustIncludeByNormalized.set(normalizeName(c.name), c);
      const front = c.name.split(' // ')[0];
      if (front !== c.name) mustIncludeByNormalized.set(normalizeName(front), c);
    }
    // Record an explicit (user/deck) pick intake couldn't seat, for the report.
    const noteSkip = (name: string, reason: string) => {
      const source = mustIncludeSources.get(name);
      if (source === 'user' || source === 'deck') skippedMustIncludes.push({ name, reason });
    };
    let addedCount = 0;
    // Local tally of game-changer must-includes seated so far THIS loop — the
    // shared gameChangerCount isn't bumped until the cross-reference pass
    // below runs over every category, so it can't tell "is the limit already
    // met" while we're still seating must-includes.
    let seatedGameChangerCount = 0;
    let seatedFastManaGameChangers = 0;

    for (const name of mustIncludeNames) {
      const card = mustIncludeMap.get(name) ?? mustIncludeByNormalized.get(normalizeName(name));
      if (!card) {
        logger.warn(`[DeckGen] Must-include card not found: "${name}"`);
        noteSkip(name, 'card not found');
        continue;
      }

      // Collection-constrained modes scope must-includes to the card pool.
      // 'deck'-sourced picks (build-from-deck) keep their bypass — the source
      // deck's own committed copies aren't in the 'available' pool but are
      // legitimately part of the rebuild.
      // E1143: a player's pick named here stays out of every later phase.
      const unowned = forcedPicks.unowned(
        name,
        collectionStrategy,
        mustIncludeSources.get(name),
        context.collectionNames
      );
      if (unowned) {
        noteSkip(name, unowned.reason);
        if (unowned.veto) markBanned(state, card.name);
        continue;
      }

      // Skip cards that don't fit the commander's color identity
      if (!fitsColorIdentity(card, colorIdentity)) {
        logger.debug(`[DeckGen] Must-include card "${name}" skipped (color identity mismatch)`);
        noteSkip(name, "outside the commander's color identity");
        continue;
      }

      // Format legality (E1148, rule in forcedPicks.ts): a forced card the
      // format doesn't allow is never seated, since the app's gate would refuse
      // the deck. A player's pick is named in the skip note, a combo-sourced
      // one skips silently; a player's preview is kept and disclosed.
      const legality = forcedPicks.legality(card, state.cfg, mustIncludeSources.get(name));
      if (legality === 'preview') seatedForcedPreviews.push(card);
      else if (legality !== 'legal') {
        logger.debug(`[DeckGen] Must-include card "${name}" skipped (not legal in the format)`);
        noteSkip(name, legality.reason);
        continue;
      }

      // Skip cards that exceed the max rarity limit
      if (!isOwnedRarityExempt(name, context.collectionNames, ignoreOwnedRarity)) {
        if (exceedsMaxRarity(card, maxRarity)) {
          logger.warn(
            `[DeckGen] Must-include card "${name}" skipped (rarity "${card.rarity}" exceeds max "${maxRarity}")`
          );
          noteSkip(name, `rarity ${card.rarity} is over your max rarity`);
          continue;
        }
      }

      // Skip non-land cards that exceed the CMC cap (Tiny Leaders)
      if (exceedsCmcCap(card, maxCmc)) {
        logger.warn(
          `[DeckGen] Must-include card "${name}" skipped (CMC ${card.cmc} exceeds max ${maxCmc})`
        );
        noteSkip(name, `mana value ${card.cmc} is over the ${maxCmc} cap`);
        continue;
      }

      // Skip cards not available on Arena when arena-only mode is enabled
      if (notOnArena(card, arenaOnly)) {
        logger.warn(`[DeckGen] Must-include card "${name}" skipped (not available on Arena)`);
        noteSkip(name, 'not available on Arena');
        continue;
      }

      // Only an explicit USER/deck pick is truly forced — never dropped for
      // the game-changer limit or max card price, but disclosed when it
      // overrides either (LIVE-CONFIRMED: a $0.25 maxCardPrice let one ship
      // over price with no word it happened). An AUTO-sourced must-include
      // (a temp or auto combo must-include) is a candidate like any other pick
      // and respects the same caps, the bracket's Game Changer ceiling included
      // (Karumonix, B1), as the rarity/CMC/Arena skips above do.
      const isUserSource =
        mustIncludeSources.get(name) === 'user' || mustIncludeSources.get(name) === 'deck';
      const isGameChanger = state.gameChangerNames.has(card.name);
      const overGameChangerLimit = isGameChanger && seatedGameChangerCount >= maxGameChangers;
      const overMaxPrice = exceedsMaxPrice(card, maxCardPrice, currency);
      const isFastManaGc = isGameChanger && isPermanentFastManaGameChanger(card.name);
      const ceil = bracketCeilings(targetBracket);
      const overCeiling =
        (isGameChanger && seatedGameChangerCount >= ceil.gameChangers) ||
        (isFastManaGc && seatedFastManaGameChangers >= ceil.fastManaGameChangers);
      const cap = overGameChangerLimit ? 'GC limit' : overCeiling ? 'GC ceiling' : 'max price';
      if (!isUserSource && (overGameChangerLimit || overCeiling || overMaxPrice)) {
        logger.debug(`[DeckGen] Must-include combo card "${name}" skipped (over the ${cap})`);
        continue;
      }

      const overrideReasons: string[] = [];
      if (isGameChanger) {
        if (overGameChangerLimit) overrideReasons.push('kept despite your Game Changer limit');
        seatedGameChangerCount++;
        if (isFastManaGc) seatedFastManaGameChangers++;
      }
      if (overMaxPrice) {
        overrideReasons.push('kept despite your max card price');
      }
      if (overrideReasons.length > 0) {
        overriddenMustIncludes.push({ name: card.name, reason: overrideReasons.join(', ') });
      }

      markUsed(card.name);
      card.isMustInclude = true;
      card.mustIncludeSource = mustIncludeSources.get(name) ?? 'user';
      addedCount++;

      // Categorize by front face type (handles MDFCs like "Instant // Land")
      const typeLine = getFrontFaceTypeLine(card).toLowerCase();
      if (typeLine.includes('land')) {
        categories.lands.push(card);
      } else if (typeLine.includes('creature')) {
        categories.creatures.push(card);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else if (typeLine.includes('instant')) {
        categorizeCards([card], categories);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else if (typeLine.includes('sorcery')) {
        categorizeCards([card], categories);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else if (typeLine.includes('artifact')) {
        categorizeCards([card], categories);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else if (typeLine.includes('enchantment')) {
        categorizeCards([card], categories);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else if (typeLine.includes('planeswalker')) {
        categories.utility.push(card);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      } else {
        // Battle or other types
        categories.synergy.push(card);
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      }
    }

    logger.debug(`[DeckGen] Added ${addedCount} must-include cards to deck`);

    // Cross-reference must-include cards with Scryfall game changer list
    const allAdded = Object.values(categories).flat();
    for (const card of allAdded) {
      if (card.isMustInclude && state.gameChangerNames.has(card.name)) {
        card.isGameChanger = true;
        gameChangerCount.value++;
      }
    }
    if (gameChangerCount.value > 0) {
      logger.debug(`[DeckGen] ${gameChangerCount.value} must-include card(s) are game changers`);
    }
  }

  // Disclosure: any explicit must-include intake couldn't seat. Named with the
  // reason so a forced pick that gets dropped (off-color, not legal in the
  // format, capped, not on Arena, unresolvable) is never silent, one headline
  // per place the player chose it (forcedPicks.ts) — see BuildReportPanel.
  const mustIncludeSkippedNote = forcedPicks.skippedNote(
    skippedMustIncludes,
    forcedPicks.sourcesOf(customization, context.optimizeDeckCards)
  );

  // Disclosure: an explicit must-include seated OVER the game-changer limit
  // or max card price (forced picks are never dropped for either). Kept
  // separate from mustIncludeSkippedNote so BuildReportPanel's combo-seed
  // "fully assembled" banner, which keys off that field being empty, is never
  // told a seated card was dropped.
  if (overriddenMustIncludes.length > 0) {
    const headline = `Kept ${overriddenMustIncludes.length} must-include ${
      overriddenMustIncludes.length === 1 ? 'card' : 'cards'
    } over your limits.`;
    const perCard = overriddenMustIncludes.map((o) => `${o.name}: ${o.reason}.`).join(' ');
    mustIncludeOverrideNote = `${headline} ${perCard}`;
  }

  // Emergent combo-completion disclosure baseline: snapshot combo
  // completeness right here, after must-includes are seeded but before the
  // main picking loop runs. Diffed later (near refreshComboCompleteness)
  // against the truly-final detectedCombos so the report can single out
  // combos the algorithm's OWN picks completed, not ones the user's
  // must-includes already brought.
  state.baselineDetectedCombos = detectCombosPhase(state);

  // Candidate-pool fetch ladder (alt-pool synthesis, or EDHREC theme/base
  // pages with the E93 thinness fallback). See deckGeneration/dataAcquisition.ts
  // for the implementation (moved verbatim, E68 mechanical split).
  const acquirePoolResult = await acquireCardPoolPhase(state, {
    ...acquireDataResult,
    scryfallQuery,
  });
  altPool = acquirePoolResult.altPool;
  scryfallQuery = acquirePoolResult.scryfallQuery;
  const landScryfallQuery = acquirePoolResult.landScryfallQuery;
  // "Many" only (comboManyBoost.ts); after the pool, which it ranks combos by (E1142).
  // Returns the top combos the target bracket kept out, for the combo line.
  const manyHeldForBracket = boostManyCombos(state, format, bannedCards);
  // permanents-only is the mode's own rule: a spell // land MDFC fronted by an
  // instant or sorcery is not a permanent, so it cannot take a land slot there.
  const landAllowed =
    customization.generationMode === 'oracle-role' && customization.permanentsOnly
      ? (card: ScryfallCard) => !/\b(Instant|Sorcery)\b/.test(getFrontFaceTypeLine(card))
      : undefined;

  if (!altPool && customization.mtgFormat !== 'paupercommander') {
    const coverageNote = buildEdhrecCoverageNote(
      partnerCommander ? `${commander.name} and ${partnerCommander.name}` : commander.name,
      state.noEdhrecReason === 'no-decks'
        ? 0
        : state.dataSource === 'scryfall'
          ? null
          : (state.edhrecData?.stats.numDecks ?? 0)
    );
    if (coverageNote) integrityNotes.unshift(coverageNote);
  }

  // ── Salt tolerance: filter or boost based on EDHREC salt scores ──
  // EDHREC's cardlist payloads don't carry per-card salt, so we fetch the
  // top-100 saltiest cards from `top/salt.json` and use that as the index.
  // Cards not in the index are treated as ~0 salt (not salty enough to matter).
  let saltIndex: Map<string, number> = new Map();
  const saltTolerance = customization.saltTolerance ?? 2;
  // 0 = unsalted (strict), 1 = low (moderate), 2 = neutral, 3 = extra (boost)
  const saltCap = saltTolerance === 0 ? 0.75 : saltTolerance === 1 ? 2.0 : Infinity;
  // Fetched even with no EDHREC data when a cap is active (soft-fails to an
  // empty map) so the salt gate below still covers Scryfall-only fills.
  if (state.edhrecData || saltCap !== Infinity) {
    saltIndex = await fetchSaltIndex();
  }
  const saltMustInclude = new Set(customization.mustIncludeCards ?? []);
  const saltFor = (name: string): number | undefined => {
    const direct = saltIndex.get(name);
    if (direct !== undefined) return direct;
    if (name.includes(' // ')) return saltIndex.get(frontFaceName(name));
    return undefined;
  };
  // Shared salt hard gate for paths that don't read the (trimmed) EDHREC
  // cardlists — Scryfall fallback fills and lift package picks (E71 controls
  // audit). undefined when no cap is active, so those paths skip the check.
  const isSaltBlocked =
    saltCap === Infinity
      ? undefined
      : (name: string): boolean => {
          if (saltMustInclude.has(name)) return false;
          const salt = saltFor(name);
          return salt !== undefined && salt > saltCap;
        };
  await takeProtect.startTake(state, isSaltBlocked); // E1116 Another take, off the page this build reads

  // Combo seeding at Normal / A few extra (E1128) reads the loaded page as it is
  // here, before the salt view, so a first build and a Regenerate seed the same
  // combos (rules: comboSeeding.ts). Nothing before the picks reads it: the
  // seeds are chosen and completed as the last composition step, below.
  const seedInput: Omit<ComboSeedInput, 'pieceFeasible'> | null =
    comboCountSetting > 0 && comboCountSetting < MANY_COMBOS
      ? {
          ...{ combos: state.combos, edhrecData: state.edhrecData, dataSource: state.dataSource },
          ...{ gameChangerNames: state.gameChangerNames, maxGameChangers, commanderNames },
          ...{ seatedNames: new SeatedNames(usedNames), bannedCards: new Set(bannedCards) },
          ...{ comboCount: comboCountSetting, targetBracket, deckSize: format },
        }
      : null;
  // What the combo setting would have added that the bracket kept out, by combo id
  // (the Many boost's here, the audit's and the seeding's below).
  const combosHeldForBracket = new Set<string>(manyHeldForBracket);
  if (state.edhrecData) {
    const salted = saltedPool(state.edhrecData, saltTolerance, saltFor, isSaltBlocked);
    state.edhrecData = salted.page;
    logger.debug(`[DeckGen] Salt tolerance ${saltTolerance}: trimmed ${salted.trimmed} card slots`);
  }

  // Resolve pacing: user override > auto-detect from EDHREC stats > fallback
  if (!customization.tempoAutoDetect) {
    resolvedPacing = customization.tempoPacing;
  } else if (state.edhrecData?.stats?.manaCurve) {
    resolvedPacing = estimatePacingFromStats(state.edhrecData.stats.manaCurve);
  }
  detectedPacing = resolvedPacing;

  // Commander profile (archetype/tribes/abilities from oracle text): the theme-inference
  // fallback and the archetype-aware land count input, computed once for every commander.
  // A theme page has no themes, so the Voltron veto reads the base page (E1002).
  const commanderProfile = buildCommanderProfile(commander, partnerCommander, {
    edhrecThemes: await pageThemesFor(state.edhrecData, commander, partnerCommander),
  });

  // E89 (iter-7 Slice E): untap-theme visibility. commanderWantsUntap is
  // near-inert for most decks — true only when the commander (or partner)
  // either untaps things itself (isUntapProducer, e.g. Tezzeret, Cruel
  // Captain's loyalty ability) or has its own reusable {T} ability worth
  // extra activations (hasReusableTapAbility above — Urianger Augurelt's
  // Draw/Play Arcanum has no untap text at all, so the "wants untap"
  // signal for him is that his own ability is worth reusing, not that he
  // produces untaps). Hoisted to function scope (E103) — E103's flagship
  // seating phase needs commanderWantsExtraCombat outside the EDHREC-pool
  // picking block these were previously scoped to.
  const commanderWantsUntap =
    isUntapProducer(commander) ||
    hasReusableTapAbility(commander) ||
    (!!partnerCommander &&
      (isUntapProducer(partnerCommander) || hasReusableTapAbility(partnerCommander)));

  // iter-8 Slice B: blink/flicker theme visibility. Single-clause gate —
  // both named blink commanders (Brago, Aminatou) are themselves blink
  // producers, no second helper needed (unlike untap's Urianger case).
  // Accepted miss, documented not fixed: Yarok, the Desecrated (an
  // ETB-doubler, not itself a producer) doesn't trip this — see
  // isBlinkProducer's doc comment in tagger/client.ts.
  const commanderWantsBlink =
    isBlinkProducer(commander) || (!!partnerCommander && isBlinkProducer(partnerCommander));

  // iter-8 Slice B: exile-matters (impulse draw) theme visibility.
  // Two-clause gate — producer OR payoff-identity — because the payoff
  // signal (hasExilePayoffIdentity above) is what catches Urianger
  // Augurelt, whose own text never matches isExileProducer. Prosper,
  // Tome-Bound is caught by both clauses independently.
  const commanderWantsExile =
    isExileProducer(commander) ||
    hasExilePayoffIdentity(commander) ||
    (!!partnerCommander &&
      (isExileProducer(partnerCommander) || hasExilePayoffIdentity(partnerCommander)));

  // E102 (iter-11 Slice C): extra-combat theme visibility. Two-clause gate,
  // same shape as commanderWantsExile — a producer clause (the commander's
  // own text grants an extra combat: Aurelia, Karlach) OR a payoff-identity
  // clause. Unlike exile's hasExilePayoffIdentity (a bespoke text check),
  // the payoff signal here is commanderProfile's existing 'attack-trigger'
  // detector (iter-9/#1032, commanderProfile.ts) — an attack-trigger
  // commander (Isshin, Wulfgar) wants extra swings even though its own text
  // never grants one, exactly the gap that left Helm of the Host and
  // Aggravated Assault unused in Isshin decks. commanderProfile already
  // merges partner oracle text, so this one check covers both slots. Read
  // again in E103's flagship-seating call (deckGeneration/phaseFlagshipSeating.ts)
  // as the reserved-seat gate, same boolean the +15 visibility boost already uses.
  const commanderWantsExtraCombat = wantsExtraCombat(
    partnerCommander ? [commander, partnerCommander] : [commander],
    commanderProfile
  );

  // E511: the build's archetype comes from the cards (the commander's EDHREC
  // pool weighted by inclusion), with EDHREC's themes as a hint; precedence
  // lives in decideBuildArchetype. Fetched with the pool fetch's arena
  // option, so the later batch fetch reads these cards from the cache.
  const archetypeDecision = decideBuildArchetype({
    selectedThemes: context.selectedThemes,
    edhrecThemes: state.edhrecData?.themes,
    cardEvidence: await loadCardEvidence({
      commanders: partnerCommander ? [commander, partnerCommander] : [commander],
      data: state.edhrecData,
      source: state.dataSource,
      fetchCards: (names) => getCardsByNames(names, undefined, undefined, { arenaOnly }),
    }),
    oracleTextArchetype: commanderProfile.primaryArchetype,
  });
  const archetypeFallback = archetypeDecision.fallback;
  archetypeIsLowConfidence = archetypeDecision.isLowConfidence;
  const detectedArchetype: Archetype = archetypeDecision.archetype;
  detectedArchetypeProvenance = archetypeDecision.provenance;

  // The build plan: role targets (blended EDHREC + archetype-model slots),
  // pacing, the Karsten auto land count and the type/curve targets, derived
  // once. The analysis of a saved generated deck reads the same plan
  // (deckGeneration/buildPlan.ts), so a deck keeps its grade after generation.
  // Computed unconditionally: the land count needs the ramp target before the
  // balancedRoles gate below is known.
  const plan = resolveBuildPlan({
    format,
    customization,
    selectedThemes: context.selectedThemes,
    edhrecData: state.edhrecData,
    archetypeFallback,
    hasPartner: !!partnerCommander,
    commanderWantsExtraCombat,
    edhrecIsStandIn: !!state.noEdhrecReason,
  });
  resolvedLandCount = plan.resolvedLandCount;
  landCountAutoTuned = plan.landCountAutoTuned;
  if (landCountAutoTuned) edhrecRampCountForNote = plan.plannedRampCount;
  // The land budget the type passes are sized against (E88 + E94:
  // phaseLandSqueezeReconcile reconciles the surplus down to the real count).
  const typeTargetLandCount = plan.typeTargetLandCount;

  // E100: scale the nonbasic land budget with the auto-tune raise so it
  // never lands entirely as basics — see computeEffectiveNonBasicLandCount's
  // doc for the full mechanism (targetCounts.ts). No-op (verbatim
  // customization.nonBasicLandCount) whenever landCountAutoTuned is false.
  const effectiveNonBasicLandCount = takeProtect.takeNonbasicCap(
    state,
    computeEffectiveNonBasicLandCount(
      customization.nonBasicLandCount,
      landCountAutoTuned,
      resolvedLandCount,
      typeTargetLandCount,
      colorIdentity.length
    )
  );

  const { composition: targets, typeTargets, curveTargets } = plan;

  // Compress curve targets for Tiny Leaders (CMC cap at 3)
  if (maxCmc !== null) {
    const totalNonLand = Object.values(curveTargets).reduce((s, v) => s + v, 0);
    // Redistribute all slots into 0..maxCmc buckets
    const compressed: Record<number, number> = {};
    for (let i = 0; i <= maxCmc; i++) compressed[i] = 0;
    // Keep existing counts for buckets within cap
    for (const [cmcStr, count] of Object.entries(curveTargets)) {
      const cmc = parseInt(cmcStr);
      if (cmc <= maxCmc) {
        compressed[cmc] = count;
      }
    }
    // Redistribute overflow into the capped buckets proportionally
    const kept = Object.values(compressed).reduce((s, v) => s + v, 0);
    const overflow = totalNonLand - kept;
    if (overflow > 0) {
      // Weight toward the top of the range (CMC 2-3 for Tiny Leaders)
      const weights: Record<number, number> = {};
      for (let i = 0; i <= maxCmc; i++) weights[i] = i === 0 ? 0.05 : i / maxCmc;
      const totalWeight = Object.values(weights).reduce((s, v) => s + v, 0);
      let distributed = 0;
      for (let i = 0; i <= maxCmc; i++) {
        const extra = Math.round(overflow * (weights[i] / totalWeight));
        compressed[i] += extra;
        distributed += extra;
      }
      // Fix rounding by adjusting the top bucket
      compressed[maxCmc] += overflow - distributed;
    }
    // Replace curve targets
    for (const key of Object.keys(curveTargets)) delete curveTargets[parseInt(key)];
    Object.assign(curveTargets, compressed);
    logger.debug(
      '[DeckGen] Tiny Leaders: compressed curve targets to CMC <=',
      maxCmc,
      curveTargets
    );
  }

  // Debug: Log expected card counts
  const totalTypeTargets = Object.values(typeTargets).reduce((sum, v) => sum + v, 0);
  logger.debug('[DeckGen] Target type counts:', typeTargets);
  logger.debug(
    '[DeckGen] Total non-land target:',
    totalTypeTargets,
    '(should be ~',
    format === 99 ? 99 - targets.lands : format - 1 - targets.lands,
    ')'
  );
  logger.debug('[DeckGen] Target curve:', curveTargets);
  logger.debug('[DeckGen] Land target:', targets.lands);

  // Create budget tracker if deck budget is set
  const mustIncludeCards = Object.values(categories).flat();
  const nonLandSlotsTotal =
    totalTypeTargets -
    mustIncludeCards.filter((c) => !getFrontFaceTypeLine(c).toLowerCase().includes('land')).length;
  const keptLands = takeProtect.takeSeatedNonbasics(state); // E1116: paid for above, no hold
  const nonbasicSlots = Math.max(
    0,
    // A take's land base holds the last build's nonbasic count, no more.
    takeProtect.takeNonbasicCap(state, customization.nonBasicLandCount ?? 15) - keptLands
  );
  const budgetTracker =
    deckBudget !== null
      ? new BudgetTracker(deckBudget, nonLandSlotsTotal + nonbasicSlots, currency)
      : null;

  // Deduct must-include costs from budget (commander cost is excluded from budget)
  if (budgetTracker && mustIncludeCards.length > 0) {
    const cardsToDeduct = ignoreOwnedBudget
      ? mustIncludeCards.filter((c) => !isOwnedBudgetExempt(c.name, context.collectionNames, true))
      : mustIncludeCards;
    if (cardsToDeduct.length > 0)
      budgetTracker.deductMustIncludes(
        takeProtect.chargeSeated(state, budgetTracker, cardsToDeduct, nonbasicSlots)
      );
  }
  if (budgetTracker)
    await reserveLandBudget(state, budgetTracker, effectiveNonBasicLandCount - keptLands);

  // Hoisted so fixup pass can access the Scryfall card map after generation
  let scryfallCardMap: Map<string, ScryfallCard> = new Map();
  // Unpicked fixing nonbasics from the land pass, for the coherence repair's refill.
  const landSpares: ScryfallCard[] = [];
  const landsFor = (
    edhrecLands: EDHRECCard[],
    count: number,
    basicCount: number,
    nonLandCards: ScryfallCard[]
  ) =>
    generateLands(
      edhrecLands,
      colorIdentity,
      count,
      usedNames,
      basicCount,
      format,
      nonLandCards,
      onProgress,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      // 'none' (no collection, or an empty one) gates nothing: no names to gate on.
      collectionStrategy === 'none' ? undefined : context.collectionNames,
      context.collectionAvailableCounts,
      currency,
      arenaOnly,
      landScryfallQuery,
      // The player's set filter is part of the filter the lands skip.
      undefined,
      storedStrategyFor(collectionStrategy),
      collectionOwnedPercent,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      resolvedPacing,
      undefined,
      context.collectionBasicPrintings,
      fillGates,
      manaPhilosophy,
      state.cfg.mtgFormat,
      landAllowed,
      landSpares,
      isTribalProfile(commanderProfile, colorIdentity),
      state.failedBasics
    );
  const dependencySupportCards = () => [
    commander,
    ...(partnerCommander ? [partnerCommander] : []),
    ...Object.values(categories).flat(),
  ];
  const dependencyCommanderCount = partnerCommander ? 2 : 1;
  // The `cardAllowed` gate threaded through every pick path (type passes,
  // Scryfall fills, converge/rebalance swap-ins). Format-keyed legality check
  // (commander/PDH/brawl) — EDHREC/lift candidates aren't pre-scoped to the
  // format-legal pool the way the Scryfall searches are, so every phase reusing
  // this gate (coherence repair, flagship seating, bracket/budget convergence,
  // role-surplus rebalance) gets the check for free.
  // Owned cards by collection name, resolved by printing id and verified to be
  // the card the collection names (ownedCardResolution.ts). A name spelled
  // another way (front face, another language) joins the owned-name set.
  const resolveOwned = async (names: string[]): Promise<Map<string, ScryfallCard>> => {
    const pool = new Map((context.collectionPool ?? []).map((e) => [e.name, e]));
    const entries = names.map((n) => pool.get(n) ?? { name: n, colorIdentity: [] });
    const { byName, aliases } = await resolveOwnedCards(entries, {
      arenaOnly,
      ownedNames: context.collectionNames,
    });
    for (const alias of aliases) context.collectionNames?.add(alias);
    return byName;
  };
  // E532: the card's inclusion on this commander's page exempts a staple.
  const pageInclusion = state.edhrecData ? buildInclusionIndex(state.edhrecData) : new Map();
  const isCardAllowedBySynergyDependencies = (card: ScryfallCard) =>
    !notLegalForFormat(card, state.cfg.mtgFormat, state.cfg.allowPreviewCards) &&
    !isUnsupportedSynergyPayoff(
      card,
      dependencySupportCards(),
      dependencyCommanderCount,
      lookupInclusion(pageInclusion, card.name)
    );

  // EDHREC lift pools (E71 slice 2): fetch intent-anchored seeds once, before
  // any card is picked, so every re-rank/tie-break point below (EDHREC picks,
  // Scryfall fallback fill, no-EDHREC fallback) shares the same data.
  // Soft-fails to no data (bails without state.edhrecData, or on a fetch
  // error) — picking below is then byte-identical to pre-lift output.
  await ensureLiftPools(state, collectEarlyLiftSeeds(state));
  const liftIndex = getLiftIndex(state);
  const liftScoreOf = (name: string) => liftIndex.get(name.toLowerCase())?.clusterScore ?? 0;
  const liftTieBreak = new Map([...liftIndex].map(([name, entry]) => [name, entry.clusterScore]));
  // E1116: the player's build-around seeds, with their own lift index. Inert with none.
  const seeds = buildAround.seedLift(state);

  // Bracket band guardrail: cap per-card floor signals (game changers, MLD,
  // extra turns, stax) so the deck lands at/under the target bracket by
  // construction instead of overshooting and being patched post-gen. Hoisted
  // above the EDHREC/Scryfall-only branch so both paths share ONE guard —
  // counts accumulate across picking phases and fallback fills alike.
  // undefined (zero per-pick overhead) when no bracket is targeted or the
  // target is high enough that no ceiling binds.
  const bracketCeil = bracketCeilings(targetBracket);
  const bracketGuard = ceilingsAreOpen(bracketCeil)
    ? undefined
    : new BracketGuard(bracketCeil, state.gameChangerNames);
  takeProtect.recordKeptInGuard(state, bracketGuard); // E1116: kept cards count, as picks do
  // E111: qualified-payoff pick-time gate escape-hatch disclosure — see
  // qualifiedPayoffGateNote below. Undefined-safe like gameChangerCount.
  const qualifiedGateOverflowCount = { value: 0 };
  // Hard gates threaded into every fillWithScryfall call (E71 controls audit):
  // the fallback fill enforces the same salt / game-changer-cap / bracket-
  // ceiling gates as the EDHREC-pool picker, sharing its running counts.
  const fillGates: FillHardGates = {
    demoted: state.takeDemoted,
    isSaltBlocked,
    bracketGuard,
    gameChangerNames: state.gameChangerNames,
    gameChangerCount,
    maxGameChangers,
    // Live snapshot for the E111 qualified-payoff gate — every category
    // mutates `categories` in place, so this always reflects everything
    // seated so far, across every fill call in this generation.
    deckCardsSoFar: () => Object.values(categories).flat(),
    qualifiedGateOverflowCount,
    ownedPool: context.collectionPool,
    boardCentricTargets: () => (preferAsymmetricWipes ? typeTargets : undefined),
  };
  // Aggregate, generation-wide count of role-cap escape-hatch admissions —
  // every gated path (pick loop, Scryfall fallback, shortage backfill, owned
  // substitutes) increments this so ONE build-report note can disclose it
  // (see roleCapOverflowNote below), instead of firing invisibly.
  const roleCapOverflowCounts: Partial<Record<RoleKey, number>> = {};
  const roleCapStapleCounts: Partial<Record<RoleKey, number>> = {};
  const roleCapComboCounts: Partial<Record<RoleKey, number>> = {};
  // E80: unordered name-pairs the price-sanity tie-break actually decided
  // (see pickFromPrefetchedWithCurve's priceSanityDecided doc) — aggregated
  // across every type pass so ONE build-report note can disclose it.
  const priceSanityDecided = new Set<string>();
  // E109: unordered name-pairs the wipe-asymmetry tie-break actually decided
  // (see cardPicking.ts's wipeAsymmetryTieBreak doc) — aggregated across
  // every type pass so ONE build-report note can disclose it.
  const wipeAsymmetryDecided = new Set<string>();
  // Role-cap-augmented gates for the shortage-backfill call sites the brief
  // wants role-aware (E77 iter-4) — evaluated lazily (not baked into the
  // shared `fillGates` object) since `roleTargets` isn't resolved until
  // later, and NOT applied to the no-EDHREC-data / direct-role-bucket fills,
  // which fill a role bucket to its OWN target by construction.
  const fillGatesWithRoleCap = (capOnly?: readonly RoleKey[]): FillHardGates =>
    roleTargets
      ? {
          ...fillGates,
          roleCap: { roleTargets, currentRoleCounts, overflowCounts: roleCapOverflowCounts },
          capOnly,
        }
      : fillGates;

  // ---- Multi-copy card pipeline (self-contained, no impact if nothing found) ----
  if (state.edhrecData) {
    const allEdhrecNames = state.edhrecData.cardlists.allNonLand.map((c) => c.name);
    const firstThemeSlug =
      selectedThemesWithSlugs.length > 0 ? selectedThemesWithSlugs[0].slug : undefined;
    const multiCopyResults = await resolveMultiCopyCards(
      allEdhrecNames,
      commander.name,
      firstThemeSlug,
      usedNames,
      format === 99 ? 100 : format, // EDHREC uses 100-card decks
      bannedCards,
      maxCardPrice,
      maxRarity,
      currency,
      context.collectionNames,
      context.collectionAvailableCounts,
      collectionStrategy,
      ignoreOwnedRarity,
      budgetTracker,
      ignoreOwnedBudget,
      maxCmc,
      arenaOnly,
      state.cfg.mtgFormat
    );

    for (const { card, copies } of multiCopyResults) {
      // Categorize by front-face type (same pattern as must-includes)
      const typeLine = getFrontFaceTypeLine(card).toLowerCase();
      if (typeLine.includes('land')) {
        categories.lands.push(...copies);
      } else if (typeLine.includes('creature')) {
        categories.creatures.push(...copies);
      } else if (typeLine.includes('instant')) {
        categorizeCards(copies, categories);
      } else if (typeLine.includes('sorcery')) {
        categorizeCards(copies, categories);
      } else if (typeLine.includes('artifact')) {
        categorizeCards(copies, categories);
      } else if (typeLine.includes('enchantment')) {
        categorizeCards(copies, categories);
      } else {
        categories.synergy.push(...copies);
      }

      // Update curve counts
      const cmc = Math.min(Math.floor(card.cmc), 7);
      currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + copies.length;

      // Deduct from budget
      if (budgetTracker) {
        for (const copy of copies) {
          budgetTracker.deductCard(copy);
        }
      }

      // Prevent normal selection from picking this card again
      markUsed(card.name);
    }
  }
  // ---- End multi-copy pipeline ----

  // Staples/Synergy dial ends: seat EDHREC's average deck (or its core) or the
  // commander's high-synergy cards before the type passes. No-op at Balanced.
  const dialSeed = await dialSeedPhase(state, {
    colorIdentity,
    budgetTracker,
    bracketGuard,
    isSaltBlocked,
  });

  // Count non-land cards already added (must-includes + multi-copy) by card type
  // so we can reduce type targets and avoid overfilling the deck
  const preFilledTypeCounts: Record<string, number> = {};
  for (const card of Object.values(categories).flat()) {
    const type = getSimpleCardType(getFrontFaceTypeLine(card).toLowerCase());
    if (type) {
      preFilledTypeCounts[type] = (preFilledTypeCounts[type] ?? 0) + 1;
    }
  }
  if (Object.keys(preFilledTypeCounts).length > 0) {
    logger.debug(
      '[DeckGen] Pre-filled type counts (must-include + multi-copy):',
      preFilledTypeCounts
    );
  }

  // If we have EDHREC data, use it as the primary source with CMC-aware selection
  if (state.edhrecData && state.edhrecData.cardlists.allNonLand.length > 0) {
    const { cardlists } = state.edhrecData;

    // Build all pools first — subtract pre-filled cards from targets
    // Use ?? instead of || so that 0 targets (from advanced overrides) are respected
    const originalCreatureTarget = typeTargets.creature ?? targets.creatures;
    const creatureTarget = Math.max(
      0,
      originalCreatureTarget - (preFilledTypeCounts.creature ?? 0)
    );
    const creaturePool = mergeWithAllNonLand(
      cardlists.creatures,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );
    const instantTarget = Math.max(
      0,
      (typeTargets.instant ?? 0) - (preFilledTypeCounts.instant ?? 0)
    );
    const instantPool = mergeWithAllNonLand(
      cardlists.instants,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );
    const sorceryTarget = Math.max(
      0,
      (typeTargets.sorcery ?? 0) - (preFilledTypeCounts.sorcery ?? 0)
    );
    const sorceryPool = mergeWithAllNonLand(
      cardlists.sorceries,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );
    const artifactTarget = Math.max(
      0,
      (typeTargets.artifact ?? 0) - (preFilledTypeCounts.artifact ?? 0)
    );
    const artifactPool = mergeWithAllNonLand(
      cardlists.artifacts,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );
    const enchantmentTarget = Math.max(
      0,
      (typeTargets.enchantment ?? 0) - (preFilledTypeCounts.enchantment ?? 0)
    );
    const enchantmentPool = mergeWithAllNonLand(
      cardlists.enchantments,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );
    const planeswalkerTarget = Math.max(
      0,
      (typeTargets.planeswalker ?? 0) - (preFilledTypeCounts.planeswalker ?? 0)
    );
    const planeswalkerPool = mergeWithAllNonLand(
      cardlists.planeswalkers,
      cardlists.allNonLand,
      state.cfg.brewLevel
    );

    const poolMap: Record<string, EDHRECCard[]> = {
      creature: creaturePool,
      instant: instantPool,
      sorcery: sorceryPool,
      artifact: artifactPool,
      enchantment: enchantmentPool,
      planeswalker: planeswalkerPool,
    };
    // Collect ALL unique card names from all pools for a single batch fetch
    onProgress?.('Searching your library…', 18);
    const allCardNames = new Set<string>();

    // Helper to add names from a pool
    // IMPORTANT: Fetch ALL typed cards first (they're from EDHREC's type-specific lists),
    // then add high synergy Unknown cards. This ensures we actually have cards of the right type.
    // E1003: an owned-only build drops unowned rows BEFORE the cut below.
    const poolOwnedOnly = constrainsToCollection(collectionStrategy) && !!context.collectionNames;
    const addPoolNames = (pool: EDHRECCard[], target: number) => {
      const candidates = pool.filter(
        (c) =>
          !usedNames.has(c.name) &&
          !bannedCards.has(c.name) &&
          !(poolOwnedOnly && notInCollection(c.name, context.collectionNames))
      );

      // A take's demoted cards (E1116) widen the window, so they take no
      // other candidate's place in the fetch.
      const plus = (l: EDHRECCard[]) =>
        anotherTake.demotedCount(
          state,
          l.map((c) => c.name)
        );
      // First, add ALL typed cards (these are confirmed to be the right type by EDHREC)
      const typedCards = candidates.filter((c) => c.primary_type !== 'Unknown');
      for (const card of typedCards.slice(0, Math.max(target * 3 + 15, 35) + plus(typedCards))) {
        allCardNames.add(card.name);
      }

      // Then add high synergy Unknown cards (need type check via Scryfall later)
      const highSynergyUnknown = candidates.filter(
        (c) => c.primary_type === 'Unknown' && isHighSynergyCard(c)
      );
      const window = Math.max(target * 2 + 15, 30) + plus(highSynergyUnknown);
      for (const card of highSynergyUnknown.slice(0, window)) {
        allCardNames.add(card.name);
      }
    };

    addPoolNames(creaturePool, creatureTarget);
    addPoolNames(instantPool, instantTarget);
    addPoolNames(sorceryPool, sorceryTarget);
    addPoolNames(artifactPool, artifactTarget);
    addPoolNames(enchantmentPool, enchantmentTarget);
    addPoolNames(planeswalkerPool, planeswalkerTarget);

    // Ensure combo piece cards are included in the batch fetch
    for (const name of comboCardNames) {
      allCardNames.add(name);
    }
    // E1116: off-page cards that play with the seeds join the same fetch and filters.
    const seedAdmits = buildAround.selectSeedAdmits(seeds.pools, poolMap, [
      usedNames,
      bannedCards,
      comboCardNames,
    ]);
    for (const admit of seedAdmits) allCardNames.add(admit.name);

    logger.debug(`[DeckGen] Batch fetching ${allCardNames.size} unique card names`);

    // SINGLE BATCH FETCH for all non-land cards
    onProgress?.('Scrying the multiverse…', 25);
    const cardMap = await getCardsByNames(
      [...allCardNames],
      (fetched, total) => {
        // Scale progress from 25% to 34% during the batch fetch; 35% is the
        // takeover's next step, and this message names this one.
        onProgress?.('Scrying the multiverse…', 25 + Math.round((fetched / total) * 9));
      },
      preferredSet,
      { arenaOnly }
    );
    // Post-filter: remove cards that don't match the scryfallQuery filter
    if (preferredSet) {
      for (const [name, card] of cardMap) {
        if (card.set !== preferredSet) cardMap.delete(name);
      }
    }
    await upgradeCardPrintings(cardMap, scryfallQuery, true);
    logger.debug(`[DeckGen] Batch fetch returned ${cardMap.size} cards (after filtering)`);
    scryfallCardMap = cardMap;

    // MDFC land boost: prioritize spell/land MDFCs in spell pools.
    // These are strictly better than their spell-only equivalents since they can
    // also be played as lands.
    let mdfcLandCount = 0;
    for (const [name, card] of cardMap) {
      if (isMdfcLand(card)) {
        card.isMdfcLand = true;
        const existing = staticComboBoosts.get(name) ?? 0;
        staticComboBoosts.set(name, existing + MDFC_LAND_BOOST);
        mdfcLandCount++;
      }
    }
    if (mdfcLandCount > 0) {
      logger.debug(
        `[DeckGen] MDFC land boost applied to ${mdfcLandCount} spell/land cards (+${MDFC_LAND_BOOST} priority)`
      );
    }

    // Channel land boost: Kamigawa channel lands are near-auto-includes —
    // enter untapped and offer a free spell mode via discard.
    let channelLandCount = 0;
    for (const [name, card] of cardMap) {
      if (isChannelLand(card)) {
        card.isChannelLand = true;
        const existing = staticComboBoosts.get(name) ?? 0;
        staticComboBoosts.set(name, existing + CHANNEL_LAND_BOOST);
        channelLandCount++;
      }
    }
    if (channelLandCount > 0) {
      logger.debug(
        `[DeckGen] Channel land boost applied to ${channelLandCount} Kamigawa lands (+${CHANNEL_LAND_BOOST} priority)`
      );
    }

    // Inject combo pieces into the correct type pools so they can actually be picked
    if (comboCardNames.size > 0) {
      let injected = 0;
      for (const name of comboCardNames) {
        const scryfallCard = cardMap.get(name);
        if (!scryfallCard) continue;
        const typeLine = getFrontFaceTypeLine(scryfallCard).toLowerCase();
        if (typeLine.includes('land')) continue; // Lands are handled separately
        for (const [type, pool] of Object.entries(poolMap)) {
          if (typeLine.includes(type) && !pool.some((c) => c.name === name)) {
            pool.push({
              name,
              sanitized: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
              primary_type: type.charAt(0).toUpperCase() + type.slice(1),
              inclusion: 50,
              num_decks: 100,
              synergy: 0.5,
              isThemeSynergyCard: false,
              isGameChanger: false,
            });
            injected++;
          }
        }
      }
      if (injected > 0) {
        logger.debug(`[DeckGen] Injected ${injected} combo pieces into type pools`);
      }
    }

    // E1116: seat the admitted cards in a type pool (never `allNonLand`, which feeds
    // the role targets). Every pick-time gate still applies to them.
    buildAround.seatSeedAdmits(
      seedAdmits,
      cardMap,
      poolMap,
      seeds,
      boostProvenance,
      (card) =>
        !(
          !fitsColorIdentity(card, colorIdentity) ||
          notLegalForFormat(card, state.cfg.mtgFormat, state.cfg.allowPreviewCards) ||
          isSaltBlocked?.(card.name) ||
          (poolOwnedOnly && notInCollection(card.name, context.collectionNames))
        )
    );

    // ---- Balanced Roles: pre-compute role map and seed counts ----
    if (customization.balancedRoles) {
      // The plan's targets (computed unconditionally above: the land count
      // needs the ramp target before this gate), with the board-centric wipe
      // shave (E109) already applied. The analysis reads the same plan.
      roleTargets = plan.roleTargets;
      roleTargetBreakdown = plan.roleTargetBreakdown;
      wipeAsymmetryTargetShaved = plan.wipeTargetShaved;
    }
    const cardRoleMap = new Map<string, RoleKey>();
    const cardCmcMap = new Map<string, number>();
    const cardSubtypeMap = new Map<string, string>();

    if (roleTargets) {
      // Pre-compute roles and CMC for all candidates in all pools
      const allPools = [
        creaturePool,
        instantPool,
        sorceryPool,
        artifactPool,
        enchantmentPool,
        planeswalkerPool,
      ];
      for (const pool of allPools) {
        for (const edhrecCard of pool) {
          if (cardRoleMap.has(edhrecCard.name)) continue;
          const scryfallCard = cardMap.get(edhrecCard.name);
          if (!scryfallCard) continue;
          const role = validateCardRole(scryfallCard);
          if (role) {
            cardRoleMap.set(edhrecCard.name, role);
            cardCmcMap.set(edhrecCard.name, scryfallCard.cmc);
            const subtype = getCardSubtype(scryfallCard.name, role);
            if (subtype) cardSubtypeMap.set(edhrecCard.name, subtype);
            // Also store under full Scryfall name for DFCs (e.g. "A // B")
            if (scryfallCard.name !== edhrecCard.name) {
              cardRoleMap.set(scryfallCard.name, role);
              cardCmcMap.set(scryfallCard.name, scryfallCard.cmc);
              if (subtype) cardSubtypeMap.set(scryfallCard.name, subtype);
            }
          }
        }
      }

      // Seed counts from pre-filled cards (must-includes + multi-copy) and stamp roles
      for (const card of Object.values(categories).flat()) {
        const role = validateCardRole(card);
        if (role) {
          currentRoleCounts[role]++;
          card.deckRole = role;
          stampRoleSubtypes(card);
          const subtype = cardSubtypeMap.get(card.name) ?? getCardSubtype(card.name);
          if (subtype) currentSubtypeCounts[subtype] = (currentSubtypeCounts[subtype] ?? 0) + 1;
        }
      }

      logger.debug(
        `[DeckGen] Balanced Roles: ${cardRoleMap.size} candidates mapped, targets:`,
        roleTargets
      );
      logger.debug(`[DeckGen] Balanced Roles: pre-filled counts:`, { ...currentRoleCounts });
    }
    // ---- End balanced roles setup ----

    // E109: board-centric wipe-selection preference — gated on roleTargets
    // existing at all (cardRoleMap, which the tie-break needs to spot
    // boardwipe-role candidates, is only populated then). A no-op for every
    // deck whose plan isn't board-centric (isBoardCentricPlan) or that never
    // resolved role targets at all — see wipeAsymmetryTieBreak. Assigns the
    // outer-scope flag (declared near wipeAsymmetryTargetShaved) rather than
    // shadowing it with a block-scoped const — the final-deck note
    // composition at the end of generateDeck() needs this same value, and
    // that composition runs well after this EDHREC-data branch closes.
    preferAsymmetricWipes =
      !!roleTargets &&
      isBoardCentricPlan(
        detectedArchetype ?? Archetype.GOODSTUFF,
        typeTargets,
        commanderWantsExtraCombat
      );

    // E121: strict curve/role enforcement was only ever driven by the
    // (now-deleted) advancedTargets override — always false without it.
    // Left as named constants rather than inlining `false` at each of the
    // dozen pickFromPrefetchedWithCurve/computeRoleBoosts call sites below.
    const strictCurve = false;
    const strictRoles = false;

    // Package-completion boost (bounded re-rank, cap +30): favors candidates
    // that complete a live engine's scarcer side — the positive counterpart to
    // the synergy-dependency gate. Investment is re-tallied per type pass so a
    // sac outlet picked in creatures raises the pull toward payoffs in spells.
    //
    // Also folds in the lift-pick boost (cap +30, see packageBoost.ts): the
    // validated EDHREC lift clusterScore, previously inert (exact-tie-only
    // tie-break — see liftTieBreak in cardPicking.ts). No-signal decks (empty
    // liftIndex, e.g. every golden fixture) get liftScoreOf(name) === 0 for
    // every candidate, so this is a no-op there.
    //
    // Also folds in the untap-visibility boost (cap +15, see packageBoost.ts):
    // gated on commanderWantsUntap above, so it's an empty map for every deck
    // whose commander doesn't care.
    //
    // Also folds in the blink, exile-matters, and extra-combat visibility
    // boosts (iter-8 Slice B + E102/iter-11 Slice C, cap +15 each, see
    // packageBoost.ts): same shape, each gated on its own commanderWantsX
    // above — empty maps for every deck whose commander doesn't care about
    // that theme.
    const withPackageBoosts = (
      boosts: Map<string, number>,
      pool: EDHRECCard[]
    ): Map<string, number> => {
      const picked = (Object.entries(categories) as [DeckCategory, ScryfallCard[]][])
        .filter(([cat]) => cat !== 'lands')
        .flatMap(([, cards]) => cards);
      const investment = tallyAxisInvestment(
        picked,
        [commander, partnerCommander].filter((c): c is ScryfallCard => !!c)
      );
      // S2 provenance: first boost source to actually move a candidate's score
      // wins the "why" label (package > lift > per-theme visibility, matching
      // the order these are folded in below) — a card touched by more than one
      // keeps its first, most-specific attribution.
      const applyBoost = (map: Map<string, number>, label: string) => {
        for (const [name, b] of map) {
          boosts.set(name, (boosts.get(name) ?? 0) + b);
          if (b > 0 && !boostProvenance.has(name)) boostProvenance.set(name, label);
        }
      };
      const pkg = computePackageBoosts(
        pool.map((c) => c.name),
        cardMap,
        investment
      );
      applyBoost(pkg, 'Synergy package pick');
      // E-arena-leak: see filterLiftEligible's doc (packageBoost.ts) — a
      // lift-boosted candidate must never receive priority it can't legally
      // keep under the user's hard caps.
      const liftEligibleNames = filterLiftEligible(
        pool.map((c) => c.name),
        cardMap,
        state.cfg,
        context.collectionNames
      );
      // E1116: a second lift boost from the player's seeds alone (not dial-scaled).
      if (seeds.pools.size > 0)
        applyBoost(computeLiftPickBoosts(liftEligibleNames, seeds.scoreOf), buildAround.LABEL);
      const lift = computeLiftPickBoosts(liftEligibleNames, liftScoreOf, 2 * state.cfg.brewLevel);
      applyBoost(lift, 'Cluster-lift pick');
      const untap = computeUntapVisibilityBoosts(
        pool.map((c) => c.name),
        cardMap,
        commanderWantsUntap,
        isUntapProducer
      );
      applyBoost(untap, 'Untap-synergy pick');
      const blink = computeBlinkVisibilityBoosts(
        pool.map((c) => c.name),
        cardMap,
        commanderWantsBlink,
        isBlinkProducer
      );
      applyBoost(blink, 'Blink-synergy pick');
      const exile = computeExileVisibilityBoosts(
        pool.map((c) => c.name),
        cardMap,
        commanderWantsExile,
        isExileProducer
      );
      applyBoost(exile, 'Exile-synergy pick');
      const extraCombat = computeExtraCombatVisibilityBoosts(
        pool.map((c) => c.name),
        cardMap,
        commanderWantsExtraCombat,
        isExtraCombatPiece
      );
      applyBoost(extraCombat, 'Extra-combat synergy pick');
      return boosts;
    };

    // Now process each type synchronously using the pre-fetched cards.
    // Shared machinery for the six EDHREC-pool passes below lives in
    // deckGeneration/typePassPick.ts (E68 phase 2, mechanical split) — see
    // that file's header for exactly what stayed here per-pass and why
    // (log/sink/bump ordering is NOT uniform across the six; creature is the
    // one genuine outlier).
    const spellPools = [instantPool, sorceryPool, artifactPool, enchantmentPool, planeswalkerPool];
    const typePools = creaturePool.concat(...spellPools);
    const typePassCtx: TypePassContext = {
      cardMap,
      usedNames,
      colorIdentity,
      curveTargets,
      currentCurveCounts,
      bannedCards,
      maxCardPrice,
      maxGameChangers,
      gameChangerCount,
      maxRarity,
      maxCmc,
      budgetTracker,
      collectionNames: context.collectionNames,
      currency,
      gameChangerNames: state.gameChangerNames,
      arenaOnly,
      mtgFormat: state.cfg.mtgFormat,
      allowPreviewCards: state.cfg.allowPreviewCards,
      take: anotherTake.takeLedger(state),
      strictCurve,
      collectionStrategy,
      collectionOwnedPercent,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      bracketGuard,
      isCardAllowedBySynergyDependencies,
      liftTieBreak,
      priceSanity,
      priceSanityDecided,
      brewLevel: state.cfg.brewLevel,
      roleTargets,
      strictRoles,
      cardRoleMap,
      cardCmcMap,
      cardSubtypeMap,
      currentRoleCounts,
      currentSubtypeCounts,
      roleCapOverflowCounts,
      roleCapStapleCounts,
      roleCapComboCounts,
      protectionAdmits: makeProtectionAdmits(
        commanderMustSurvive([commander, partnerCommander ?? commander], commanderProfile),
        typePools,
        cardMap,
        () => Object.entries(categories).flatMap(([cat, cards]) => (cat === 'lands' ? [] : cards))
      ),
      preferAsymmetricWipes,
      wipeAsymmetryDecided,
      isOneSidedWipe,
      getWipeScope,
      typeTargets,
      getComboBoosts,
      withPackageBoosts,
      onProgress,
    };
    typePassCtx.comboLinePieces = baselineComboSeats(
      typePassCtx,
      [
        ['Creature', creaturePool, creatureTarget],
        ['Instant', instantPool, instantTarget],
        ['Sorcery', sorceryPool, sorceryTarget],
        ['Artifact', artifactPool, artifactTarget],
        ['Enchantment', enchantmentPool, enchantmentTarget],
        ['Planeswalker', planeswalkerPool, planeswalkerTarget],
      ],
      achievableComboPieces(state.combos, typePools, (n) => usedNames.has(n)),
      {
        cardAllowed: (card) =>
          !notLegalForFormat(card, state.cfg.mtgFormat, state.cfg.allowPreviewCards) &&
          !isUnsupportedSynergyPayoff(card, dependencySupportCards(), dependencyCommanderCount),
        seat: (cards) => categories.synergy.push(...cards),
        unseat: (
          (n) => () =>
            categories.synergy.splice(n)
        )(categories.synergy.length),
      }
    );

    // 1. Creatures
    logger.debug(
      `[DeckGen] Creatures: need ${creatureTarget}, pool has ${creaturePool.length} cards`
    );
    const creatures = pickEdhrecTypePass(
      typePassCtx,
      'Creature',
      creaturePool,
      creatureTarget,
      'Summoning creatures…',
      35
    );
    categories.creatures.push(...creatures);
    bumpRoleAndSubtypeCounts(typePassCtx, creatures);
    logger.debug(`[DeckGen] Creatures: got ${creatures.length} from EDHREC`);

    // Fill remaining creatures from Scryfall if needed (use original target since categories include must-includes)
    if (categories.creatures.length < originalCreatureTarget) {
      const needed = originalCreatureTarget - categories.creatures.length;
      logger.debug(`[DeckGen] FALLBACK: Need ${needed} more creatures from Scryfall`);
      const moreCreatures = await fillWithScryfall(
        't:creature',
        colorIdentity,
        needed,
        usedNames,
        bannedCards,
        maxCardPrice,
        maxRarity,
        maxCmc,
        budgetTracker,
        context.collectionNames,
        currency,
        arenaOnly,
        scryfallQuery,
        collectionStrategy,
        ignoreOwnedBudget,
        ignoreOwnedRarity,
        isCardAllowedBySynergyDependencies,
        liftScoreOf,
        fillGatesWithRoleCap(),
        state.cfg.mtgFormat
      );
      categories.creatures.push(...moreCreatures);
      logger.debug(`[DeckGen] FALLBACK: Got ${moreCreatures.length} creatures from Scryfall`);
      for (const card of moreCreatures) {
        const cmc = Math.min(Math.floor(card.cmc), 7);
        currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
      }
    }

    // 2. Instants
    logger.debug(`[DeckGen] Instants: need ${instantTarget}, pool has ${instantPool.length} cards`);
    const instants = pickEdhrecTypePass(
      typePassCtx,
      'Instant',
      instantPool,
      instantTarget,
      'Readying instants…',
      45
    );
    logger.debug(`[DeckGen] Instants: got ${instants.length} from EDHREC`);
    categorizeCards(instants, categories);
    bumpRoleAndSubtypeCounts(typePassCtx, instants);

    // 3. Sorceries
    logger.debug(
      `[DeckGen] Sorceries: need ${sorceryTarget}, pool has ${sorceryPool.length} cards`
    );
    const sorceries = pickEdhrecTypePass(
      typePassCtx,
      'Sorcery',
      sorceryPool,
      sorceryTarget,
      'Inscribing sorceries…',
      55
    );
    logger.debug(`[DeckGen] Sorceries: got ${sorceries.length} from EDHREC`);
    categorizeCards(sorceries, categories);
    bumpRoleAndSubtypeCounts(typePassCtx, sorceries);

    // 4. Artifacts
    logger.debug(
      `[DeckGen] Artifacts: need ${artifactTarget}, pool has ${artifactPool.length} cards`
    );
    const artifacts = pickEdhrecTypePass(
      typePassCtx,
      'Artifact',
      artifactPool,
      artifactTarget,
      'Forging artifacts…',
      62
    );
    logger.debug(`[DeckGen] Artifacts: got ${artifacts.length} from EDHREC`);
    categorizeCards(artifacts, categories);
    bumpRoleAndSubtypeCounts(typePassCtx, artifacts);

    // 5. Enchantments
    logger.debug(
      `[DeckGen] Enchantments: need ${enchantmentTarget}, pool has ${enchantmentPool.length} cards`
    );
    const enchantments = pickEdhrecTypePass(
      typePassCtx,
      'Enchantment',
      enchantmentPool,
      enchantmentTarget,
      'Weaving enchantments…',
      68
    );
    logger.debug(`[DeckGen] Enchantments: got ${enchantments.length} from EDHREC`);
    categorizeCards(enchantments, categories);
    bumpRoleAndSubtypeCounts(typePassCtx, enchantments);

    // 6. Planeswalkers
    logger.debug(
      `[DeckGen] Planeswalkers: need ${planeswalkerTarget}, pool has ${planeswalkerPool.length} cards`
    );
    if (planeswalkerPool.length > 0 && planeswalkerTarget > 0) {
      const planeswalkers = pickEdhrecTypePass(
        typePassCtx,
        'Planeswalker',
        planeswalkerPool,
        planeswalkerTarget,
        'Calling planeswalkers…',
        72
      );
      logger.debug(`[DeckGen] Planeswalkers: got ${planeswalkers.length} from EDHREC`);
      categories.utility.push(...planeswalkers);
      bumpRoleAndSubtypeCounts(typePassCtx, planeswalkers);
    }

    // Log balanced roles result
    if (roleTargets) {
      logger.debug(
        `[DeckGen] Balanced Roles: final counts:`,
        { ...currentRoleCounts },
        'vs targets:',
        roleTargets
      );
    }

    // 7. Lands from EDHREC
    onProgress?.('Tapping the mana base…', 78);
    // Preserve must-include lands added earlier
    const mustIncludeLands = categories.lands.filter((c) => c.isMustInclude);
    const adjustedLandTarget = Math.max(0, targets.lands - mustIncludeLands.length);
    // Must-include lands are almost always non-basic — subtract them from the non-basic budget
    // so the remaining slots respect the user's basic/non-basic split
    const mustIncludeNonBasicCount = mustIncludeLands.filter(
      (c) => !getFrontFaceTypeLine(c).toLowerCase().includes('basic')
    ).length;
    const remainingNonBasicBudget = Math.max(
      0,
      effectiveNonBasicLandCount - mustIncludeNonBasicCount
    );
    const nonbasicTarget = Math.min(remainingNonBasicBudget, adjustedLandTarget);
    const basicCount = Math.max(0, adjustedLandTarget - nonbasicTarget);

    logger.debug('[DeckGen] Land targets (from user preference):', {
      totalLandTarget: targets.lands,
      mustIncludeLands: mustIncludeLands.length,
      adjustedLandTarget,
      nonbasicTarget,
      basicTarget: basicCount,
      edhrecLandsAvailable: cardlists.lands.length,
    });

    if (cardlists.lands.length > 0) {
      logger.debug(
        '[DeckGen] Sample EDHREC lands:',
        cardlists.lands.slice(0, 3).map((l) => l.name)
      );
    }

    const allNonLandCards = [
      ...categories.creatures,
      ...categories.ramp,
      ...categories.cardDraw,
      ...categories.singleRemoval,
      ...categories.boardWipes,
      ...categories.utility,
      ...categories.synergy,
    ];

    categories.lands = [
      ...mustIncludeLands,
      ...(await landsFor(cardlists.lands, adjustedLandTarget, basicCount, allNonLandCards)),
    ];

    // Log category counts after EDHREC selection
    logger.debug('[DeckGen] After EDHREC selection - Category counts:', {
      creatures: categories.creatures.length,
      ramp: categories.ramp.length,
      cardDraw: categories.cardDraw.length,
      singleRemoval: categories.singleRemoval.length,
      boardWipes: categories.boardWipes.length,
      synergy: categories.synergy.length,
      utility: categories.utility.length,
      lands: categories.lands.length,
    });

    // Collect swap candidates from leftover pool cards (role-based + type-based)
    swapCandidates = collectSwapCandidates(
      [creaturePool, instantPool, sorceryPool, artifactPool, enchantmentPool, planeswalkerPool],
      cardMap,
      usedNames,
      colorIdentity,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      context.collectionNames,
      currency,
      arenaOnly,
      collectionStrategy,
      15,
      ignoreOwnedRarity
    );
    logger.debug(
      `[DeckGen] Swap candidates: ${Object.entries(swapCandidates)
        .filter(([, v]) => v.length > 0)
        .map(([k, v]) => `${k}=${v.length}`)
        .join(', ')}`
    );
  } else {
    // Fallback to Scryfall-based generation (no EDHREC data available)
    logger.warn(
      '[DeckGen] FALLBACK: No EDHREC data — using Scryfall-only generation with fallback type targets'
    );
    // No page here to tell a staple from a flexible pick, so a take changes
    // nothing (the compare page says when two decks match).
    onProgress?.('Ramping up…', 20);
    categories.ramp = await fillWithScryfall(
      '(t:artifact o:"add" OR o:"search your library" o:land t:sorcery cmc<=3)',
      colorIdentity,
      targets.ramp,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      context.collectionNames,
      currency,
      arenaOnly,
      scryfallQuery,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      isCardAllowedBySynergyDependencies,
      liftScoreOf,
      fillGates,
      state.cfg.mtgFormat
    );

    onProgress?.('Drawing cards…', 25);
    categories.cardDraw = await fillWithScryfall(
      'o:"draw" (t:instant OR t:sorcery OR t:enchantment)',
      colorIdentity,
      targets.cardDraw,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      context.collectionNames,
      currency,
      arenaOnly,
      scryfallQuery,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      isCardAllowedBySynergyDependencies,
      liftScoreOf,
      fillGates,
      state.cfg.mtgFormat
    );

    onProgress?.('Sharpening removal…', 28);
    categories.singleRemoval = await fillWithScryfall(
      '(o:"destroy target" OR o:"exile target") (t:instant OR t:sorcery)',
      colorIdentity,
      targets.singleRemoval,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      context.collectionNames,
      currency,
      arenaOnly,
      scryfallQuery,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      isCardAllowedBySynergyDependencies,
      liftScoreOf,
      fillGates,
      state.cfg.mtgFormat
    );

    onProgress?.('Preparing board wipes…', 32);
    categories.boardWipes = await fillWithScryfall(
      '(o:"destroy all" OR o:"exile all") (t:instant OR t:sorcery)',
      colorIdentity,
      targets.boardWipes,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      context.collectionNames,
      currency,
      arenaOnly,
      scryfallQuery,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      isCardAllowedBySynergyDependencies,
      liftScoreOf,
      fillGates,
      state.cfg.mtgFormat
    );

    // Use typeTargets for remaining slots to get a balanced type distribution.
    // Shared machinery for the five Scryfall-only type-pass twins below lives
    // in deckGeneration/typePassPick.ts (E68 phase 2 follow-up) — see
    // ScryfallFallbackContext's doc for why this is a narrower context than
    // the EDHREC-pool passes' (no role-boost machinery exists on this
    // no-EDHREC-data path).
    const scryfallFallbackCtx: ScryfallFallbackContext = {
      colorIdentity,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      collectionNames: context.collectionNames,
      currency,
      arenaOnly,
      mtgFormat: state.cfg.mtgFormat,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      isCardAllowedBySynergyDependencies,
      onProgress,
      scryfallQueryFilter: scryfallQuery,
      liftScoreOf,
      fillGates,
    };

    const scryfallCreatureTarget = Math.max(
      0,
      (typeTargets.creature ?? 0) -
        (preFilledTypeCounts.creature ?? 0) -
        categories.creatures.length
    );
    const scryfallCreatures = await scryfallFallbackTypePass(
      scryfallFallbackCtx,
      't:creature',
      scryfallCreatureTarget,
      'Summoning creatures…',
      35
    );
    categories.creatures.push(...scryfallCreatures);

    const scryfallArtifactTarget = Math.max(
      0,
      (typeTargets.artifact ?? 0) - (preFilledTypeCounts.artifact ?? 0)
    );
    const scryfallArtifacts = await scryfallFallbackTypePass(
      scryfallFallbackCtx,
      't:artifact -t:creature',
      scryfallArtifactTarget,
      'Forging artifacts…',
      38
    );
    categorizeCards(scryfallArtifacts, categories);

    const scryfallEnchantmentTarget = Math.max(
      0,
      (typeTargets.enchantment ?? 0) - (preFilledTypeCounts.enchantment ?? 0)
    );
    const scryfallEnchantments = await scryfallFallbackTypePass(
      scryfallFallbackCtx,
      't:enchantment -t:creature',
      scryfallEnchantmentTarget,
      'Weaving enchantments…',
      41
    );
    categorizeCards(scryfallEnchantments, categories);

    const scryfallInstantTarget = Math.max(
      0,
      (typeTargets.instant ?? 0) -
        (preFilledTypeCounts.instant ?? 0) -
        categories.singleRemoval.length -
        categories.boardWipes.length
    );
    if (scryfallInstantTarget > 0) {
      const scryfallInstants = await scryfallFallbackTypePass(
        scryfallFallbackCtx,
        't:instant',
        scryfallInstantTarget,
        'Readying instants…',
        45
      );
      categorizeCards(scryfallInstants, categories);
    }

    const scryfallSorceryTarget = Math.max(
      0,
      (typeTargets.sorcery ?? 0) - (preFilledTypeCounts.sorcery ?? 0)
    );
    if (scryfallSorceryTarget > 0) {
      const scryfallSorceries = await scryfallFallbackTypePass(
        scryfallFallbackCtx,
        't:sorcery',
        scryfallSorceryTarget,
        'Inscribing sorceries…',
        55
      );
      categorizeCards(scryfallSorceries, categories);
    }

    onProgress?.('Tapping the mana base…', 80);
    // Preserve must-include lands added earlier
    const fallbackMustIncludeLands = categories.lands.filter((c) => c.isMustInclude);
    const fallbackAdjustedLandTarget = Math.max(0, targets.lands - fallbackMustIncludeLands.length);
    // Subtract must-include non-basics from the non-basic budget (same logic as EDHREC path)
    const fallbackMustIncludeNonBasicCount = fallbackMustIncludeLands.filter(
      (c) => !getFrontFaceTypeLine(c).toLowerCase().includes('basic')
    ).length;
    const fallbackRemainingNonBasicBudget = Math.max(
      0,
      effectiveNonBasicLandCount - fallbackMustIncludeNonBasicCount
    );
    const fallbackNonbasicTarget = Math.min(
      fallbackRemainingNonBasicBudget,
      fallbackAdjustedLandTarget
    );
    const fallbackBasicCount = Math.max(0, fallbackAdjustedLandTarget - fallbackNonbasicTarget);
    const fallbackNonLandCards = [
      ...categories.creatures,
      ...categories.ramp,
      ...categories.cardDraw,
      ...categories.singleRemoval,
      ...categories.boardWipes,
      ...categories.utility,
      ...categories.synergy,
    ];
    categories.lands = [
      ...fallbackMustIncludeLands,
      ...(await landsFor([], fallbackAdjustedLandTarget, fallbackBasicCount, fallbackNonLandCards)),
    ];
  }

  // ── Auto-include staple mana rocks (like Command Tower for lands) ──
  await stapleManaRocksPhase(state, budgetTracker);

  // Calculate the target deck size (commander(s) are separate)
  // With partner, we need one fewer card since both commanders count toward the total
  const commanderCount = partnerCommander ? 2 : 1;
  const targetDeckSize = format === 99 ? 100 - commanderCount : format - commanderCount;

  // Helper to count all cards
  const countAllCards = () => stCountAllCards(state);

  // ── Superset-pick wildcard candidates (E82 attempt 6) ──
  // See phaseLandSqueezeReconcile.ts's header for the full mechanism. Pulls
  // every leftover EDHREC-pool card that already clears every pick-time gate
  // (the same pickFromPrefetchedWithCurve every type pass above uses), for
  // the reconcile below to re-rank by its own survival score and fold into
  // ONE combined cut alongside the existing incumbents. Gated on
  // wildcardCount so this is fully inert — empty array, zero scan cost — for
  // every non-auto-tuned generation and any auto-tuned deck that lands
  // exactly at the 32-land floor.
  //
  // E94 round 2: anchors to typeTargetLandCount (the legacy sizing anchor),
  // NOT resolvedLandCount (Karsten's delivered count) — squeezeDelta
  // (resolvedLandCount - typeTargetLandCount, computed inside the reconcile
  // phase below) already carries the entire Karsten-vs-anchor delta through
  // the protected reconcile. Reading resolvedLandCount here double-charged
  // that same delta a second time as extra wildcard reach, on top of the
  // squeeze it was already producing — inflating combined churn (squeeze +
  // wildcard cuts) well past pre-Karsten levels and starving
  // phaseRoleSurplusRebalance downstream (measured: meren 3->7, ur-dragon
  // 3->13 vs a 3-cut baseline). Anchoring here to typeTargetLandCount matches
  // pre-Karsten K exactly, whatever Karsten resolves to.
  const { wildcardCount, wildcardCandidates } = wildcardScanPhase(state, {
    landCountAutoTuned,
    typeTargetLandCount,
    scryfallCardMap,
    budgetTracker,
    bracketGuard,
    isCardAllowedBySynergyDependencies,
    liftTieBreak,
    resolvePriceSanity,
    isOverRoleCap,
    roleTargets,
  });

  // ── Land-Squeeze Reconciliation (E88 + E82 attempt 6) ──
  // See phaseLandSqueezeReconcile.ts's header for the full mechanism. Runs
  // immediately before Smart Trim so the deck it hands off is already at (or
  // very near) targetDeckSize in the common case, making Smart Trim's own
  // `currentCount > targetDeckSize` check a no-op right after — zero changes
  // to Smart Trim itself. No-op when the auto-tune never raised land count
  // past baseline AND never produced any wildcard slots (squeezeDelta <= 0
  // && wildcardCount <= 0).
  const landSqueezeDelta = Math.max(0, resolvedLandCount - typeTargetLandCount);
  // Detected-COMPLETE combo pieces earn the same COMBO_TRIM_BOOST protection
  // as EDHREC-boosted combo attempts. `comboCardNames` above is only the
  // "Many" setting's top-N boosted combo list, scored before any card was
  // picked (comboManyBoost.ts) — a combo can complete via unrelated picks
  // (staple inclusion, lift, a Game Changer already in the pool) and never
  // appear there, leaving it invisible to this reconcile's and Smart Trim's
  // COMBO_TRIM_BOOST check (both read `comboCardNames`/`state.comboCardNames`
  // directly). Preview detectCombosPhase against the current pre-reconcile
  // picks — pure, reads state only, no mutation — and fold any complete
  // combo's cards into the SAME set so every existing COMBO_TRIM_BOOST site
  // protects them too. Only when the build seeks combos (seeksCombos, E1142).
  const shielded = seeksCombos(targetBracket, comboCountSetting) ? detectCombosPhase(state) : [];
  for (const dc of shielded ?? []) {
    if (dc.isComplete) for (const name of dc.cards) comboCardNames.add(name);
  }
  const landSqueezeResult = applyLandSqueezeReconcile(state, {
    liftScoreOf,
    roleTargets,
    currentRoleCounts,
    squeezeDelta: landSqueezeDelta,
    wildcardCandidates,
    wildcardCount,
    bracketGuard,
  });

  // Land top-up/backfill (E68 phase 4 split — see deckGeneration/landTopUp.ts
  // for addBasicLands + the two call sites' shared rationale). `landTopUpCtx`
  // is a thin view over the same `colorIdentity`/`categories` this function
  // already mutates by reference, so both call sites below stay in sync with
  // everything else in generateDeckInner.
  //
  // MUST run BEFORE Smart Trim: the top-up is gated purely on land count, so
  // when generateLands under-delivers (e.g. the owned-basics cap in
  // "Available only" collection mode) while the nonland passes overshot,
  // running it after the trim added basics onto an exactly-at-target deck and
  // shipped an over-size deck the generation gate then rejected ("2 cards
  // over the Commander limit"). Topping up first lets the trim reconcile the
  // surplus — its land budget (max(0, lands - landTarget)) still protects the
  // freshly added basics.
  const landTopUpCtx = landTopUpContextFor(
    colorIdentity,
    categories,
    arenaOnly,
    storedStrategyFor(collectionStrategy),
    context.collectionAvailableCounts,
    bannedCards,
    state.failedBasics
  );
  await runLandDeficitTopUp(landTopUpCtx, targets.lands);
  const getBasicLand = basicLandGetter(bannedCards, arenaOnly, state.failedBasics); // never excluded

  // ── Smart Trim: priority-aware, role-aware, combo-aware ──
  // Resistance formula lives in computeTrimResistance (deckGeneration/phaseSmartTrim.ts,
  // unit-tested independently of this orchestration).
  let currentCount = countAllCards();
  smartTrimPhase(state, { targetDeckSize, landTarget: targets.lands, roleTargets });

  // Track how many basic lands are added as filler when collection is too small
  let basicLandFillCount = 0;
  // Names of genuinely-unowned cards pulled in to complete an exhausted owned-only
  // pool (relaxation before basic padding). The surfaced count is derived from how
  // many of these SURVIVE the later combo audit / fixup passes (which can evict
  // them), so it never overstates what actually came from outside the collection.
  const relaxedNames = new Set<string>();
  let collectionRelaxedCount = 0;
  // "Wanted X → used your Y" rows for owned cards substituted in to complete an
  // owned-only deck (the smart relaxation below). Surfaced in the build report.
  const substitutionRows: SubstituteRow[] = [];
  // E282: "owned-only" means the strategy constrains to the collection AND a
  // collection is attached — the customization default strategy is 'full'
  // even when collection mode is off, so the strategy alone is not the gate.
  const ownedOnlyBuild = constrainsToCollection(collectionStrategy) && !!context.collectionNames;
  // Partial mode only: total distinct owned names found in this commander's
  // candidate pool (seated or not) — the honest denominator for the "only N
  // owned cards fit this pool" build-report disclosure (see the partial-mode
  // owned-quota reconciliation below). Undefined outside partial mode.
  let partialOwnedEligibleCount: number | undefined;

  // If we have too few cards, fill shortage — budget is best-effort here,
  // deck size and structure are non-negotiable
  currentCount = countAllCards();
  if (currentCount < targetDeckSize) {
    const shortage = targetDeckSize - currentCount;
    logger.debug(
      `[DeckGen] Deck shortage: need ${shortage} more cards (have ${currentCount}, need ${targetDeckSize})`
    );

    // For shortage fills: use a relaxed per-card cap derived from the budget
    // (5x the budget average) so we don't allow $84 cards in a $25 deck,
    // but still allow more flexibility than the strict budget tracker.
    // Falls back to the user's static maxCardPrice if no budget is set.
    //
    // maxCardPrice, when the user set one, is always a ceiling — never
    // relaxed past it. The old Math.max(relaxed, maxCardPrice) could RAISE
    // the cap above an explicit maxCardPrice (LIVE-CONFIRMED: a $0.25 cap
    // with a $15 deck budget shipped 30+ cards over $0.25, undisclosed).
    const relaxedShortageCap =
      ((deckBudget ?? 0) /
        Math.max(1, nonLandSlotsTotal + (customization.nonBasicLandCount ?? 15))) *
      5;
    const shortagePriceCap =
      deckBudget !== null
        ? maxCardPrice !== null
          ? Math.min(relaxedShortageCap, maxCardPrice)
          : relaxedShortageCap
        : maxCardPrice;
    if (budgetTracker) {
      logger.debug(
        `[DeckGen] Budget exhausted — filling remaining slots with relaxed cap: $${shortagePriceCap?.toFixed(2) ?? 'none'}`
      );
    }

    // Try to fill with remaining EDHREC cards (relaxed budget cap)
    // Respect type distribution targets when filling
    if (state.edhrecData && state.edhrecData.cardlists.allNonLand.length > 0) {
      // E576: an owned-only build takes only owned rows here. The fetch window
      // below is shortage × 3 rows; unfiltered, a Rin and Seri Cats+Dogs build
      // fetched 6 unowned rows, skipped all 6, and never saw its 21 owned
      // on-page cards (Bolt Hound 20%), so the off-page substitute tier seated
      // Welcoming Vampire and Lightning Bolt instead.
      const remainingEdhrecCards = state.edhrecData.cardlists.allNonLand
        .filter(
          (c) =>
            !usedNames.has(c.name) &&
            !bannedCards.has(c.name) &&
            !(ownedOnlyBuild && notInCollection(c.name, context.collectionNames))
        )
        .sort((a, b) => b.inclusion - a.inclusion);

      logger.debug(
        `[DeckGen] Found ${remainingEdhrecCards.length} remaining EDHREC cards to fill shortage`
      );

      const capped =
        [maxCardPrice, maxRarity, maxCmc].some((c) => c !== null) || arenaOnly || ownedOnlyBuild;
      const fillNames = remainingEdhrecCards.map((c) => c.name);
      const fillCardMap = await fetchPassingWindows(
        fillNames,
        capped ? shortage : 0,
        shortage * 3 + anotherTake.demotedCount(state, fillNames),
        windowFetcher(preferredSet, arenaOnly, scryfallQuery),
        (card) =>
          fitsSpellSlot(card) &&
          fitsColorIdentity(card, colorIdentity) &&
          !exceedsMaxPrice(card, shortagePriceCap, currency) &&
          !violatesUserCaps(card, userCapsWithoutPrice(state.cfg), context.collectionNames) &&
          !exceedsFillCeilings(card, fillGates)
      );

      // Calculate current type counts to prioritize types with the largest deficit
      const currentTypeCounts: Record<string, number> = {};
      for (const card of Object.values(categories).flat()) {
        const t = getSimpleCardType(getFrontFaceTypeLine(card).toLowerCase());
        if (t) currentTypeCounts[t] = (currentTypeCounts[t] ?? 0) + 1;
      }

      // Determine which types still need cards
      const typeNeed: Record<string, number> = {};
      for (const type of [
        'creature',
        'instant',
        'sorcery',
        'artifact',
        'enchantment',
        'planeswalker',
      ]) {
        typeNeed[type] = Math.max(0, (typeTargets[type] ?? 0) - (currentTypeCounts[type] ?? 0));
      }
      const totalTypeNeed = Object.values(typeNeed).reduce((s, v) => s + v, 0);

      // Role-cap gate for this backfill (E77 iter-4 round 2): this loop had no
      // role awareness at all — it could pad an already-surplus role forever
      // since it never even read currentRoleCounts. Same cap+escape-hatch
      // shape as the primary pick loop / Scryfall fallback (isOverRoleCap /
      // bumpRoleCapCount above), using validateCardRole directly (this loop
      // already has the full ScryfallCard in hand, no pre-built cardRoleMap
      // needed).
      const capSkippedNames = new Set<string>();
      const capSkipped: {
        edhrecCard: (typeof remainingEdhrecCards)[number];
        scryfallCard: ScryfallCard;
      }[] = [];

      let filled = 0;
      // Fetched in rate order; a take's demoted cards are tried last in every pass (E1116).
      const fillOrder = [...remainingEdhrecCards].sort(anotherTake.takeLast(state));
      for (const edhrecCard of fillOrder) {
        if (filled >= shortage) break;

        const scryfallCard = fillCardMap.get(edhrecCard.name);
        if (!scryfallCard || !fitsSpellSlot(scryfallCard)) continue; // E525: allNonLand holds lands

        if (!isCardAllowedBySynergyDependencies(scryfallCard)) continue;
        if (!fitsColorIdentity(scryfallCard, colorIdentity)) continue;
        if (
          constrainsToCollection(collectionStrategy) &&
          notInCollection(edhrecCard.name, context.collectionNames)
        )
          continue;
        if (exceedsMaxPrice(scryfallCard, shortagePriceCap, currency)) continue;
        // Rarity / CMC / Arena / format legality via the shared gate (price is
        // the relaxed shortage cap above). LIVE-CONFIRMED this fill was the
        // last arenaOnly leak: it checked rarity and CMC inline but never Arena.
        if (
          violatesUserCaps(scryfallCard, userCapsWithoutPrice(state.cfg), context.collectionNames)
        )
          continue;
        // E576: the bracket and Game Changer ceilings too. Once this fill
        // reached owned rows, it seated Mana Vault and Opposition Agent (from
        // the similar-commander pool) in a bracket-2 Atraxa build.
        if (exceedsFillCeilings(scryfallCard, fillGates)) continue;

        // Prioritize cards that fill type deficits — bind type targets here too
        // (previously only did this when the user set explicit type
        // percentages, so a default-settings deck could silently pad this
        // shortage fill with whatever's popular regardless of type, skewing
        // spell density; e.g. Talrand ramp/instant balance). The second,
        // type-blind pass right below is still the disclosed escape hatch
        // when deficits can't be filled from what's left.
        if (totalTypeNeed > 0) {
          const cardType = getSimpleCardType(getFrontFaceTypeLine(scryfallCard).toLowerCase());
          // Skip cards of types the user set to 0 (or already at target)
          if (cardType && typeNeed[cardType] <= 0) continue;
          // Track the fill
          if (cardType && typeNeed[cardType] > 0) typeNeed[cardType]--;
        }

        if (isOverRoleCap(scryfallCard, roleTargets, currentRoleCounts)) {
          if (!capSkippedNames.has(edhrecCard.name)) {
            capSkippedNames.add(edhrecCard.name);
            capSkipped.push({ edhrecCard, scryfallCard });
          }
          continue;
        }

        routeCardByType(scryfallCard, categories);
        recordFillSeat(scryfallCard, fillGates);
        usedNames.add(edhrecCard.name);
        if (scryfallCard.name !== edhrecCard.name) usedNames.add(scryfallCard.name);
        bumpRoleCapCount(
          scryfallCard,
          roleTargets,
          currentRoleCounts,
          roleCapOverflowCounts,
          false
        );
        filled++;
      }

      // If we still have shortage after type-respecting fill, do a second pass without type filter
      if (filled < shortage) {
        for (const edhrecCard of fillOrder) {
          if (filled >= shortage) break;
          if (usedNames.has(edhrecCard.name)) continue;

          const scryfallCard = fillCardMap.get(edhrecCard.name);
          if (!scryfallCard || !fitsSpellSlot(scryfallCard)) continue;

          if (!isCardAllowedBySynergyDependencies(scryfallCard)) continue;
          if (!fitsColorIdentity(scryfallCard, colorIdentity)) continue;
          if (
            constrainsToCollection(collectionStrategy) &&
            notInCollection(edhrecCard.name, context.collectionNames)
          )
            continue;
          if (exceedsMaxPrice(scryfallCard, shortagePriceCap, currency)) continue;
          if (
            violatesUserCaps(scryfallCard, userCapsWithoutPrice(state.cfg), context.collectionNames)
          )
            continue;
          if (exceedsFillCeilings(scryfallCard, fillGates)) continue;

          if (isOverRoleCap(scryfallCard, roleTargets, currentRoleCounts)) {
            if (!capSkippedNames.has(edhrecCard.name)) {
              capSkippedNames.add(edhrecCard.name);
              capSkipped.push({ edhrecCard, scryfallCard });
            }
            continue;
          }

          routeCardByType(scryfallCard, categories);
          recordFillSeat(scryfallCard, fillGates);
          usedNames.add(edhrecCard.name);
          if (scryfallCard.name !== edhrecCard.name) usedNames.add(scryfallCard.name);
          bumpRoleCapCount(
            scryfallCard,
            roleTargets,
            currentRoleCounts,
            roleCapOverflowCounts,
            false
          );
          filled++;
        }
      }

      // Escape hatch: never ship short over a soft role target — admit the
      // least-over-target cap-skipped candidates (every other gate above
      // already applied when they were first considered).
      if (filled < shortage && capSkipped.length > 0) {
        capSkipped
          .sort(
            (a, b) =>
              roleCapOverage(a.scryfallCard, roleTargets, currentRoleCounts) -
              roleCapOverage(b.scryfallCard, roleTargets, currentRoleCounts)
          )
          .sort(anotherTake.takeLast(state, (c) => c.edhrecCard.name));
        let admitted = 0;
        for (const { edhrecCard, scryfallCard } of capSkipped) {
          if (filled >= shortage) break;
          if (admitted >= ROLE_CAP_HATCH_MAX_PER_PASS) break;
          if (usedNames.has(edhrecCard.name)) continue;
          if (exceedsFillCeilings(scryfallCard, fillGates)) continue;
          routeCardByType(scryfallCard, categories);
          recordFillSeat(scryfallCard, fillGates);
          usedNames.add(edhrecCard.name);
          if (scryfallCard.name !== edhrecCard.name) usedNames.add(scryfallCard.name);
          bumpRoleCapCount(
            scryfallCard,
            roleTargets,
            currentRoleCounts,
            roleCapOverflowCounts,
            true
          );
          filled++;
          admitted++;
        }
      }

      logger.debug(`[DeckGen] Filled ${filled} cards from remaining EDHREC suggestions`);
    }

    // E282: owned-only modes run the owned-substitute tier BEFORE the typed
    // Scryfall fill below. That fill ranks by global EDHREC rank inside a type
    // quota and knows nothing about this commander; the substitute tier starts
    // from the most-wanted UNOWNED staples and finds the closest owned card by
    // role + similarity. First means a thin owned pool is filled by what the
    // deck wants, and the typed fill only balances what's left. The helper and
    // the cap-skip stash are shared with the relax tiers further down.
    // Add a fetched card to the right category + role count (mirrors fixupAddCard).
    // Callers dedupe before calling (Tier 1 pre-checks usedNames; fillWithScryfall
    // already skips used names), so no guard here — and fillWithScryfall pre-adds
    // its results to usedNames, so a guard here would wrongly drop every Tier 2/3
    // card and leave the deck padded with basics instead.
    //
    // Role-cap gate (E77 iter-4 round 2): this helper used to add every card
    // unconditionally — a role-capped card could keep landing here and the
    // deck would fall through to BASIC-LAND padding instead (worse than an
    // over-cap spell). Returns false and stashes the card for the shared
    // escape hatch below rather than silently over-filling the role.
    const ownedCapSkipped: ScryfallCard[] = [];
    // Tier 1 substitutes bypass fillWithScryfall's gates, so addOwnedCard applies
    // the bracket/Game Changer ceilings to them (and counts them once seated).
    const ungatedSubs = new Set<string>();
    const addOwnedCard = (card: ScryfallCard, allowCapOverflow = false): boolean => {
      if (!fitsSpellSlot(card)) return false; // E525: these fill spell slots
      const ungated = ungatedSubs.has(card.name);
      if (ungated && exceedsFillCeilings(card, fillGates)) return false;
      // E1005: a Tier 1 substitute never went through fillWithScryfall's price,
      // rarity, Arena and CMC checks. The static caps, as trySeatOwned uses.
      if (ungated && violatesUserCaps(card, state.cfg, context.collectionNames)) return false;
      if (!allowCapOverflow && isOverRoleCap(card, roleTargets, currentRoleCounts)) {
        ownedCapSkipped.push(card);
        return false;
      }
      if (ungated) recordFillSeat(card, fillGates);
      stampRoleSubtypes(card);
      routeCardByType(card, categories);
      usedNames.add(card.name);
      bumpRoleCapCount(
        card,
        roleTargets,
        currentRoleCounts,
        roleCapOverflowCounts,
        allowCapOverflow
      );
      return true;
    };

    currentCount = countAllCards();
    if (currentCount < targetDeckSize && ownedOnlyBuild) {
      // ── Tier 1: closest owned substitutes for the most-wanted unowned staples ──
      const ownedPool = context.collectionPool ?? [];
      if (ownedPool.length > 0 && state.edhrecData) {
        const need = targetDeckSize - currentCount;
        const inclusionByName = new Map<string, number>();
        const missingStaples: GapAnalysisCard[] = [];
        for (const edhrecCard of state.edhrecData.cardlists.allNonLand) {
          inclusionByName.set(edhrecCard.name, edhrecCard.inclusion);
          if (usedNames.has(edhrecCard.name) || bannedCards.has(edhrecCard.name)) continue;
          if (!notInCollection(edhrecCard.name, context.collectionNames)) continue; // want UNOWNED staples
          const role = getCardRole(edhrecCard.name);
          if (!role) continue; // only role-classified staples have owned substitutes
          const sc = scryfallCardMap.get(edhrecCard.name);
          missingStaples.push({
            name: edhrecCard.name,
            price: null,
            inclusion: edhrecCard.inclusion,
            synergy: edhrecCard.synergy ?? 0,
            typeLine: sc ? getFrontFaceTypeLine(sc) : (edhrecCard.primary_type ?? ''),
            cmc: sc?.cmc ?? edhrecCard.cmc,
            role,
          });
        }
        // Most-wanted first; cap the search to keep the similarity pass bounded —
        // 4× the deficit leaves headroom for staples with no owned match.
        missingStaples.sort((a, b) => b.inclusion - a.inclusion);
        const candidates = missingStaples.slice(0, Math.max(need * 4, 40));

        const deckNames = new Set(
          Object.values(categories)
            .flat()
            .map((c) => c.name)
        );
        const plan = buildSubstitutionPlan(candidates, ownedPool, deckNames, colorIdentity, {
          inclusionByName,
        });
        const chosen = plan.rows.slice(0, need);
        if (chosen.length > 0) {
          const fetched = await resolveOwned(chosen.map((r) => r.usedName));
          for (const row of chosen) {
            const card = fetched.get(row.usedName);
            if (!card || usedNames.has(card.name)) continue;
            if (!isCardAllowedBySynergyDependencies(card)) continue;
            if (isDeadInIdentity(card, colorIdentity)) continue; // E282
            // A role-capped substitute defers to the escape hatch
            // below rather than recording provenance here — it still gets
            // added to the deck, just without a "Wanted X → used your Y" row.
            ungatedSubs.add(card.name);
            if (addOwnedCard(card)) substitutionRows.push(row);
          }
          logger.debug(
            `[DeckGen] Substituted ${substitutionRows.length} owned card(s) for staples`
          );
        }
      }
    }

    // If still short after EDHREC, use Scryfall — fill by type to stay balanced
    currentCount = countAllCards();
    if (currentCount < targetDeckSize) {
      const stillNeeded = targetDeckSize - currentCount;
      logger.debug(`[DeckGen] Still need ${stillNeeded} more cards, using Scryfall fallback`);

      // Calculate current type counts to figure out which types are most under-target
      const currentTypeCounts: Record<string, number> = {};
      for (const card of Object.values(categories).flat()) {
        const tl = getFrontFaceTypeLine(card).toLowerCase();
        if (tl.includes('land')) continue;
        const t = tl.includes('creature')
          ? 'creature'
          : tl.includes('instant')
            ? 'instant'
            : tl.includes('sorcery')
              ? 'sorcery'
              : tl.includes('artifact')
                ? 'artifact'
                : tl.includes('enchantment')
                  ? 'enchantment'
                  : null;
        if (t) currentTypeCounts[t] = (currentTypeCounts[t] ?? 0) + 1;
      }

      // Build a list of (type, deficit) sorted by largest deficit first
      const typeDeficits: { type: string; query: string; deficit: number }[] = [
        {
          type: 'creature',
          query: 't:creature',
          deficit: (typeTargets.creature ?? 0) - (currentTypeCounts.creature ?? 0),
        },
        {
          type: 'instant',
          query: 't:instant',
          deficit: (typeTargets.instant ?? 0) - (currentTypeCounts.instant ?? 0),
        },
        {
          type: 'sorcery',
          query: 't:sorcery',
          deficit: (typeTargets.sorcery ?? 0) - (currentTypeCounts.sorcery ?? 0),
        },
        {
          type: 'artifact',
          query: 't:artifact -t:creature',
          deficit: (typeTargets.artifact ?? 0) - (currentTypeCounts.artifact ?? 0),
        },
        {
          type: 'enchantment',
          query: 't:enchantment -t:creature',
          deficit: (typeTargets.enchantment ?? 0) - (currentTypeCounts.enchantment ?? 0),
        },
      ]
        .filter((d) => d.deficit > 0)
        .sort((a, b) => b.deficit - a.deficit);

      logger.debug(
        '[DeckGen] Shortfall type deficits:',
        typeDeficits.map((d) => `${d.type}: ${d.deficit}`).join(', ') || 'none'
      );

      let filled = 0;
      for (const { type, query, deficit } of typeDeficits) {
        if (filled >= stillNeeded) break;
        const toFill = Math.min(deficit, stillNeeded - filled);
        const cards = await fillWithScryfall(
          query,
          colorIdentity,
          toFill,
          usedNames,
          bannedCards,
          shortagePriceCap,
          maxRarity,
          maxCmc,
          null,
          context.collectionNames,
          currency,
          arenaOnly,
          scryfallQuery,
          collectionStrategy,
          ignoreOwnedBudget,
          ignoreOwnedRarity,
          isCardAllowedBySynergyDependencies,
          liftScoreOf,
          fillGatesWithRoleCap(),
          state.cfg.mtgFormat
        );
        if (type === 'creature') categories.creatures.push(...cards);
        else if (type === 'instant') categorizeCards(cards, categories);
        else if (type === 'sorcery') categorizeCards(cards, categories);
        else if (type === 'artifact') categorizeCards(cards, categories);
        else if (type === 'enchantment') categorizeCards(cards, categories);
        filled += cards.length;
      }

      // If still short after typed fills, use generic query as absolute last resort
      if (filled < stillNeeded) {
        const remaining = stillNeeded - filled;
        logger.warn(
          `[DeckGen] FALLBACK: Typed shortfall fills not enough (got ${filled}/${stillNeeded}), using generic query for ${remaining} remaining`
        );
        const moreCards = await fillWithScryfall(
          '(t:artifact OR t:enchantment OR t:creature)',
          colorIdentity,
          remaining,
          usedNames,
          bannedCards,
          shortagePriceCap,
          maxRarity,
          maxCmc,
          null,
          context.collectionNames,
          currency,
          arenaOnly,
          scryfallQuery,
          collectionStrategy,
          ignoreOwnedBudget,
          ignoreOwnedRarity,
          isCardAllowedBySynergyDependencies,
          liftScoreOf,
          fillGatesWithRoleCap(),
          state.cfg.mtgFormat
        );
        categorizeCards(moreCards, categories);
        filled += moreCards.length;
      }

      logger.debug(`[DeckGen] Filled ${filled} cards from Scryfall shortfall`);
    }

    // Relax an exhausted owned-only pool. In owned-only modes ('full'/'available')
    // the steps above gate every pick to owned cards, so a too-small owned pool
    // would otherwise pad the rest with basic lands. Instead, fill the gap from
    // the collection FIRST — only reaching outside it as a flagged last resort.
    // Two tiers here, each running only if the deck is still short (the
    // owned-substitute tier — "Wanted X → used your Y" — already ran above,
    // ahead of the typed fill; E282):
    //   2. Generic owned backfill — the best owned in-color cards (still hard-
    //      gated to owned by passing the real strategy, not 'prefer').
    //   3. Outside the collection — surfaced loudly in the build report.
    // A build with no collection runs the same tail (runsDeckFitFills): with no
    // owned gate, tier 2 is a generic fill and nothing is flagged as outside.
    currentCount = countAllCards();
    if (currentCount < targetDeckSize && runsDeckFitFills(collectionStrategy)) {
      // An empty collection reads as none: nothing is outside it.
      const ownsAny = collectionStrategy !== 'none';
      // ── Tier 2: generic owned backfill (best owned in-color cards) ──
      currentCount = countAllCards();
      if (currentCount < targetDeckSize) {
        const ownedFill = await fillWithScryfall(
          '(t:creature OR t:instant OR t:sorcery OR t:artifact OR t:enchantment)',
          colorIdentity,
          targetDeckSize - currentCount,
          usedNames,
          bannedCards,
          shortagePriceCap,
          maxRarity,
          maxCmc,
          null,
          context.collectionNames,
          currency,
          arenaOnly,
          scryfallQuery,
          collectionStrategy, // real strategy → HARD-gates to owned cards
          ignoreOwnedBudget,
          ignoreOwnedRarity,
          isCardAllowedBySynergyDependencies,
          liftScoreOf,
          fillGatesWithRoleCap(['boardwipe']),
          state.cfg.mtgFormat
        );
        for (const c of ownedFill) addOwnedCard(c);
        if (ownedFill.length > 0) {
          logger.debug(
            `[DeckGen] Backfilled ${ownedFill.length} owned card(s) from the collection`
          );
        }
      }

      // ── Tier 3: reach outside the collection (flagged) only if still short ──
      currentCount = countAllCards();
      if (currentCount < targetDeckSize) {
        const relaxedCards = await fillWithScryfall(
          '(t:creature OR t:instant OR t:sorcery OR t:artifact OR t:enchantment)',
          colorIdentity,
          targetDeckSize - currentCount,
          usedNames,
          bannedCards,
          shortagePriceCap,
          maxRarity,
          maxCmc,
          null,
          context.collectionNames,
          currency,
          arenaOnly,
          scryfallQuery,
          'prefer', // drops the hard owned gate — last resort
          ignoreOwnedBudget,
          ignoreOwnedRarity,
          isCardAllowedBySynergyDependencies,
          liftScoreOf,
          fillGatesWithRoleCap(['boardwipe']),
          state.cfg.mtgFormat
        );
        for (const c of relaxedCards) {
          if (addOwnedCard(c) && ownsAny && notInCollection(c.name, context.collectionNames)) {
            relaxedNames.add(c.name);
          }
        }
        if (relaxedCards.length > 0) {
          logger.debug(
            `[DeckGen] Collection exhausted — relaxed to ${relaxedCards.length} cards from outside it`
          );
        }
      }

      // Escape hatch: never let a role cap alone push the deck to BASIC-LAND
      // padding when a real (if over-cap) spell was already fetched — admit
      // the least-over-target cap-skipped candidates from any of the 3 tiers
      // above, still gated by everything each tier already checked before
      // deferring them here.
      currentCount = countAllCards();
      if (currentCount < targetDeckSize && ownedCapSkipped.length > 0) {
        ownedCapSkipped.sort(
          (a, b) =>
            roleCapOverage(a, roleTargets, currentRoleCounts) -
            roleCapOverage(b, roleTargets, currentRoleCounts)
        );
        let admitted = 0;
        for (const card of ownedCapSkipped) {
          if (countAllCards() >= targetDeckSize) break;
          if (admitted >= ROLE_CAP_HATCH_MAX_PER_PASS) break;
          if (usedNames.has(card.name)) continue;
          if (addOwnedCard(card, true)) {
            if (ownsAny && notInCollection(card.name, context.collectionNames))
              relaxedNames.add(card.name);
            admitted++;
          }
        }
      }
    }

    // If STILL short, add basic lands as absolute last resort
    currentCount = countAllCards();
    basicLandFillCount = await runLastResortLandFill(landTopUpCtx, targetDeckSize, currentCount);
  }

  // ── Partial-mode owned-quota reconciliation ──
  // Each per-type EDHREC pass (cardPicking.ts's pickFromPrefetchedWithCurve)
  // already tries to hit collectionOwnedPercent WITHIN its own type slot, but
  // a slot's fixed target count caps how many owned cards of THAT type can
  // seat there — an owned collection skewed toward one type (e.g. mostly
  // creatures) can leave eligible owned cards from OTHER types on the table
  // even though the collection had plenty overall (LIVE-CONFIRMED: Lathril
  // partial-100% had 12 owned cards in its candidate pool but shipped only 5;
  // Krenko partial-50% had 22 owned but shipped 18). Deliberately OUTSIDE the
  // "if (currentCount < targetDeckSize)" shortage block above — the per-type
  // picks usually already fill the deck to size, so this must run regardless;
  // it's about OWNERSHIP composition, not deck size. Swap the weakest unowned
  // filler for an owned card until the requested share is met or no more
  // owned candidates / swappable unowned cards remain. Never touches lands
  // (pickFromPrefetched's own partial-mode phase handles those separately)
  // or the deck's size — a straight 1-for-1 swap.
  //
  // E403: owned candidates come in three tiers. EDHREC's pool for this
  // commander alone offered Lathril 9 owned cards from a collection holding
  // 464 that fit, so "100% owned" shipped 13% while "Only my cards" shipped
  // 97-100% from the same collection. Past the pool, the collection's own
  // cards (context.collectionPool) fill the rest, the way owned-only modes do.
  if (collectionStrategy === 'partial' && context.collectionNames && state.edhrecData) {
    const collectionNames = context.collectionNames;
    const edhrecNonLand = state.edhrecData.cardlists.allNonLand;
    const nonLandCats = (Object.keys(categories) as DeckCategory[]).filter(
      (cat) => cat !== 'lands'
    );
    const nonLandNow = (): ScryfallCard[] => nonLandCats.flatMap((cat) => categories[cat]);
    const ownedCountIn = (cards: ScryfallCard[]): number =>
      cards.filter((c) => collectionNames.has(c.name)).length;
    const nonLandTotal = nonLandNow().length;
    const ownedWanted = Math.min(
      nonLandTotal,
      Math.round((nonLandTotal * collectionOwnedPercent) / 100)
    );
    let deficit = ownedWanted - ownedCountIn(nonLandNow());

    // The collection's nonland cards that can legally go in this deck.
    const poolFits = (context.collectionPool ?? []).filter(
      (c) =>
        !c.typeLine?.includes('Land') &&
        !bannedCards.has(c.name) &&
        c.colorIdentity.every((color) => colorIdentity.includes(color))
    );
    // Every owned nonland name that could go in this deck (seated or not):
    // the honest denominator for the report's gap note, computed regardless
    // of whether a swap ends up needed.
    const eligibleOwned = edhrecNonLand.filter((ec) => collectionNames.has(ec.name));
    partialOwnedEligibleCount = new Set([
      ...eligibleOwned.map((ec) => ec.name),
      ...poolFits.map((c) => c.name),
    ]).size;

    const inclusionByName = new Map<string, number>();
    for (const ec of edhrecNonLand) inclusionByName.set(ec.name, ec.inclusion);
    const inclusionOf = pageInclusionOf(inclusionByName);
    const keeps = shareKeeper(state);

    // Swap one owned card in for an unowned one. `preferEvict` names the card
    // it was matched against (an owned substitute's staple); otherwise the
    // weakest unowned card of the same role, then of the same type, then any.
    // Never a must-include. `strictRole` (tier 3, which knows nothing about
    // this commander) lets a role-crossing swap only fill a role still under
    // its target: past the cap's tolerance it seated Blasphemous Act and
    // Nevinyrral's Disk as a third and fourth wipe in a Krenko deck.
    const trySeatOwned = (
      card: ScryfallCard,
      preferEvict?: string,
      strictRole = false
    ): boolean => {
      if (usedNames.has(card.name) || !fitsSpellSlot(card)) return false; // E525
      if (!fitsColorIdentity(card, colorIdentity) || isDeadInIdentity(card, colorIdentity)) {
        return false;
      }
      if (!isCardAllowedBySynergyDependencies(card)) return false;
      // Static caps, not the shortage block's relaxed ones (a composition swap).
      if (violatesUserCaps(card, state.cfg, collectionNames)) return false;
      // E1005: the bracket ceiling / Game Changer limit and the salt cap bind a
      // swap too: this path bypasses cardPicking and fillWithScryfall.
      if (exceedsFillCeilings(card, fillGates) || isSaltBlocked?.(card.name)) return false;
      if (seatsAsNonbo(card, state)) return false;

      const swappable = nonLandNow().filter((c) => !collectionNames.has(c.name) && !keeps(c, card));
      if (swappable.length === 0) return false;
      const wantedRole = validateCardRole(card);
      const matched = preferEvict ? swappable.filter((c) => c.name === preferEvict) : [];
      const sameRole = wantedRole
        ? swappable.filter((c) => validateCardRole(c) === wantedRole)
        : [];
      const sameKind = swappable.filter((c) => sameType(c, card));
      const evictPool =
        matched.length > 0
          ? matched
          : sameRole.length > 0
            ? sameRole
            : sameKind.length > 0
              ? sameKind
              : swappable;
      // Weakest first, a double-faced card by its front face (ownedShareEviction.ts).
      const evictOrder = weakestFirst(evictPool, inclusionOf);
      // Role cap only guards a role-CROSSING swap (same-role is net-zero).
      const target = wantedRole ? (roleTargets?.[wantedRole] ?? 0) : 0;
      const roleFull = strictRole
        ? target > 0 && (currentRoleCounts[wantedRole!] ?? 0) >= target
        : isOverRoleCap(card, roleTargets, currentRoleCounts);
      const evicted = evictOrder.find((c) => validateCardRole(c) === wantedRole || !roleFull);
      if (!evicted) return false;

      // Remove the evicted unowned card (mirrors phaseBudgetConverge's removeCard).
      for (const cat of nonLandCats) {
        const idx = categories[cat].indexOf(evicted);
        if (idx !== -1) {
          categories[cat].splice(idx, 1);
          break;
        }
      }
      usedNames.delete(evicted.name);
      if (evicted.name.includes(' // ')) usedNames.delete(frontFaceName(evicted.name));
      anotherTake.recordTakeCut(state, evicted.name, 'owned');
      const evictedRole = validateCardRole(evicted);
      if (evictedRole && currentRoleCounts[evictedRole] > 0) currentRoleCounts[evictedRole]--;
      const evictedCmc = Math.min(Math.floor(evicted.cmc), 7);
      if (currentCurveCounts[evictedCmc] > 0) currentCurveCounts[evictedCmc]--;

      // Seat the owned card in its place.
      recordFillSeat(card, fillGates);
      stampRoleSubtypes(card);
      routeCardByType(card, categories);
      usedNames.add(card.name);
      if (card.name.includes(' // ')) usedNames.add(frontFaceName(card.name));
      bumpRoleCapCount(card, roleTargets, currentRoleCounts, roleCapOverflowCounts, false);
      const cardCmc = Math.min(Math.floor(card.cmc), 7);
      currentCurveCounts[cardCmc] = (currentCurveCounts[cardCmc] ?? 0) + 1;
      deficit--;
      return true;
    };

    // Tier 1: owned cards EDHREC suggests for this commander, most-played first.
    if (deficit > 0) {
      const candidates = eligibleOwned
        .filter((ec) => !usedNames.has(ec.name) && !bannedCards.has(ec.name))
        .sort((a, b) => b.inclusion - a.inclusion)
        .sort(anotherTake.takeLast(state));
      for (const ec of candidates) {
        if (deficit <= 0) break;
        const card = scryfallCardMap.get(ec.name);
        if (card) trySeatOwned(card);
      }
    }

    // Tier 2: an owned card that does the same job as an unowned card in the
    // deck, weakest unowned first (the owned-only modes' substitute finder).
    // A surviving swap shows in the report as "Wanted X, used your Y".
    const unseated = (): SubstituteCandidate[] => poolFits.filter((c) => !usedNames.has(c.name));
    if (deficit > 0 && poolFits.length > 0) {
      const unownedWithRole: GapAnalysisCard[] = [];
      for (const c of nonLandNow()) {
        if (collectionNames.has(c.name) || keeps(c)) continue;
        const role = getCardRole(c.name);
        if (!role) continue;
        unownedWithRole.push({
          name: c.name,
          price: null,
          inclusion: Math.max(0, inclusionOf(c.name)),
          synergy: 0,
          typeLine: getFrontFaceTypeLine(c),
          cmc: c.cmc,
          role,
        });
      }
      unownedWithRole.sort((a, b) => a.inclusion - b.inclusion);
      const deckNames = new Set(nonLandNow().map((c) => c.name));
      const plan = buildSubstitutionPlan(unownedWithRole, unseated(), deckNames, colorIdentity, {
        inclusionByName,
      });
      if (plan.rows.length > 0) {
        const fetched = await resolveOwned(plan.rows.map((r) => r.usedName));
        for (const row of plan.rows) {
          if (deficit <= 0) break;
          const card = fetched.get(row.usedName);
          if (card && trySeatOwned(card, row.wantedName)) substitutionRows.push(row);
        }
      }
    }

    // Tier 3: the rest of the collection, most-played across Commander first.
    // Fetches every remaining owned card that fits (a few Scryfall
    // batches for a large collection); pre-rank by type need if it gets slow.
    if (deficit > 0) {
      const rest = unseated();
      if (rest.length > 0) {
        const fetched = await resolveOwned(rest.map((c) => c.name));
        const ranked = [...new Set(fetched.values())].sort(
          (a, b) => (a.edhrec_rank ?? Infinity) - (b.edhrec_rank ?? Infinity)
        );
        for (const card of ranked) {
          if (deficit <= 0) break;
          trySeatOwned(card, undefined, true);
        }
      }
    }
  }

  // Final verification - log warning if still wrong
  const finalCount = countAllCards();
  if (finalCount !== targetDeckSize) {
    logger.warn(
      `[DeckGen] Final deck size mismatch: got ${finalCount}, expected ${targetDeckSize}`
    );
  }

  // Log budget tracker summary
  if (budgetTracker) {
    const allDeckCards = Object.values(categories).flat();
    const totalSpent = allDeckCards.reduce((sum, c) => {
      const p = getCardPrice(c, currency);
      return sum + (p ? parseFloat(p) || 0 : 0);
    }, 0);
    const sym = currency === 'EUR' ? '€' : '$';
    logger.debug(
      `[BudgetTracker] Final: deck cards ${sym}${totalSpent.toFixed(2)} (budget: ${sym}${deckBudget}, excludes commander cost)`
    );
    logger.debug(
      `[BudgetTracker] Remaining: $${budgetTracker.remainingBudget.toFixed(2)}, cards left: ${budgetTracker.cardsRemaining}`
    );
  }

  // Get the theme names that were actually used
  const usedThemes =
    selectedThemesWithSlugs.length > 0 ? selectedThemesWithSlugs.map((t) => t.name) : undefined;

  // Gap analysis: find top unowned cards that would improve the deck
  const gapAnalysis = await gapAnalysisPhase(state, { effectiveScryfallQuery: scryfallQuery });

  // Snapshot pre-swap deck membership: the combo audit / fixup / coherence
  // repair / bracket convergence passes below can still cut cards, and a card
  // they cut shouldn't immediately resurface as a "hidden synergy" package
  // pick (e.g. Yuriko-bracket4 re-suggesting the Kaito Shizuki this very pass
  // just cut). Diffed against the post-swap usedNames right before lift picks
  // run, further down — after every mutating phase, not before them.
  const preSwapUsedNames = new SeatedNames(usedNames);

  // Detect combos present in the generated deck
  let detectedCombos = detectCombosPhase(state);

  // Swaps the Combo Integrity Audit below applies — merged into
  // coherenceRepairs further down (T37 ethos: nothing moves silently, every
  // auto-fix is disclosed). Was previously logger.debug-only.
  const comboAuditRepairs: CoherenceRepair[] = [];
  // The cards those swaps seated as combo pieces (completions and the floor's seed).
  const comboPieces: string[] = [];

  // ── Combo Integrity Audit ──
  // See deckGeneration/phaseComboAudit.ts for the implementation (moved
  // verbatim, E68 mechanical split).
  const comboAuditResult = comboIntegrityAuditPhase(state, {
    detectedCombos,
    scryfallCardMap,
    budgetTracker,
    bracketGuard,
    isSaltBlocked,
  });
  detectedCombos = comboAuditResult.detectedCombos;
  comboAuditRepairs.push(...comboAuditResult.repairs);
  comboPieces.push(...(comboAuditResult.completed ?? []));
  comboBudgetSkipCount += comboAuditResult.budgetSkipped;
  comboAuditBracketBlockCount += comboAuditResult.bracketBlocked;
  for (const id of comboAuditResult.heldForBracket ?? []) combosHeldForBracket.add(id);

  // ── Combo Floor ──
  // If the deck has zero complete 2-card combos and bracket allows it,
  // seed the single best available 2-card combo (1-card-missing).
  {
    const mustIncludeSet = protectedMustIncludeNames(state);
    const floorResult = applyComboFloor(state, {
      detectedCombos,
      scryfallCardMap,
      mustIncludeNames: mustIncludeSet,
      targetBracket,
      budgetTracker,
      maxCardPrice,
      currency,
      ignoreOwnedBudget,
      isSaltBlocked,
    });
    detectedCombos = floorResult.detectedCombos;
    comboBudgetSkipCount += floorResult.budgetSkipped;
    // Nothing moves silently (T37 ethos): fold the floor's swap into the same
    // disclosure list every sibling swap phase feeds (coherenceRepairs below),
    // and record its own distinct per-card "why" (S2) — overrides the generic
    // repair-derived reason buildReport.ts assigns for the rest of this list.
    if (floorResult.repair) {
      comboAuditRepairs.push(floorResult.repair);
      comboPieces.push(floorResult.repair.added);
      comboFloorAdd = { name: floorResult.repair.added, reason: floorResult.repair.reason };
    }
  }

  // Disclose combo-completion candidates that were available but skipped for
  // exceeding the budget — the audit/combo-floor above now honor the same
  // budget gate cardPicking/scryfallFill/coherenceRepair enforce, instead of
  // silently blowing the cap (see BudgetTracker). Overwritten near the return
  // with the honest final-total/over-budget message when the shipped deck
  // actually landed over budget (mutating passes run after this point).
  let budgetNote: string | undefined;
  if (budgetTracker && comboBudgetSkipCount > 0) {
    const sym = currency === 'EUR' ? '€' : '$';
    // Count tallies per-candidate loop skips, not user-meaningful upgrades — keep the note qualitative
    budgetNote = `Some combo upgrades were skipped to honor your ${sym}${deckBudget} budget`;
  }

  // ── Post-Generation Fixup Pass (light touch) ──
  // See deckGeneration/phasePostGenFixup.ts for the implementation (moved
  // verbatim, E68 mechanical split). Only fixes critical gaps: roles ≤50% of
  // target, dead CMC 1/2 slots.
  // repairAddedNames (E167): protects the combo audit's and combo floor's OWN
  // fresh adds from this pass's position-based weakness metric — a freshly
  // added card is last-in-array by construction, so it reads as "weakest"
  // and was getting cut the same generation it was added. comboAuditRepairs
  // already holds BOTH sources here (audit pushed at line ~3610, floor
  // pushed at ~3639) — nothing later merges into it before this point.
  const repairAddedNames = new Set<string>();
  for (const r of comboAuditRepairs) repairAddedNames.add(r.added);
  const fixupResult = postGenFixupPhase(state, {
    roleTargets,
    swapCandidates,
    scryfallCardMap,
    repairAddedNames,
  });
  const fixupRepairs = fixupResult.fixupRepairs;

  // ── Coherence Repair (E78 phase 3) ──
  // Run the coherence audit while the deck can still be mutated and repair a
  // bounded number of findings, so convergence/scoring/the final audit all see
  // the repaired list and the report shows only what repair couldn't fix.
  let coherenceRepairs: CoherenceRepair[] = [];
  {
    const repairMustInclude = protectedMustIncludeNames(state);
    const repairLiftIndex = getLiftIndex(state);
    const repairResult = await applyCoherenceRepair(state, {
      scryfallCardMap,
      detectedCombos,
      mustIncludeNames: repairMustInclude,
      cardAllowed: isCardAllowedBySynergyDependencies,
      liftedByOf: (n) => repairLiftIndex.get(n)?.liftedBy,
      isSaltBlocked,
      bracketGuard,
      gameChangerCount,
      maxGameChangers,
      budgetTracker,
      maxCardPrice,
      maxRarity,
      maxCmc,
      arenaOnly,
      currency,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      getBasicLand,
      landSpares,
      nonBasicTarget: effectiveNonBasicLandCount,
    });
    coherenceRepairs = [...comboAuditRepairs, ...repairResult.repairs];
    // A repair add can complete a tracked combo — refresh completeness against
    // the live deck (mirrors the combo-audit / convergence refresh idiom).
    if (coherenceRepairs.length > 0 && detectedCombos) {
      const liveNames = new Set<string>();
      for (const c of Object.values(categories).flat()) {
        liveNames.add(c.name);
        if (c.name.includes(' // ')) liveNames.add(frontFaceName(c.name));
      }
      if (commander) liveNames.add(commander.name);
      if (partnerCommander) liveNames.add(partnerCommander.name);
      detectedCombos = detectedCombos
        .map((dc) => {
          const missing = dc.cards.filter((n) => !liveNames.has(n));
          return { ...dc, isComplete: missing.length === 0, missingCards: missing };
        })
        .filter((dc) => dc.isComplete || dc.missingCards.length <= 2);
      if (detectedCombos.length === 0) detectedCombos = undefined;
    }
  }

  // ── Flagship Theme/Axis Seating (E103) ──
  // See phaseFlagshipSeating.ts's header for the full mechanism: a flat
  // commanderWantsX visibility boost (packageBoost.ts) can't close a 20+
  // inclusion-point gap, so the taxonomy's own flagship cards (Helm of the
  // Host / Aggravated Assault on an Isshin build) never seat. Reserves up to
  // FLAGSHIP_SEAT_MAX slots for the top gated candidates, displacing the
  // single lowest-survival-score incumbent per seat. Runs right after
  // Coherence Repair (deck composition is settled) and before Bracket/Budget
  // Convergence, so those passes' own safety nets still catch any overshoot
  // the seat introduces — the same reliance Coherence Repair's own adds
  // already have. Structural no-op whenever commanderWantsExtraCombat is
  // false (the overwhelming majority of decks).
  const flagshipResult = applyFlagshipSeating(state, {
    gateFires: commanderWantsExtraCombat,
    isFlagshipCandidate: isExtraCombatPiece,
    themeLabel: 'extra combats',
    scryfallCardMap,
    colorIdentity,
    liftScoreOf,
    roleTargets,
    isSaltBlocked,
    cardAllowed: isCardAllowedBySynergyDependencies,
    bracketGuard,
    gameChangerCount,
    maxGameChangers,
    budgetTracker,
    maxCardPrice,
    maxRarity,
    maxCmc,
    arenaOnly,
    currency,
    ignoreOwnedBudget,
    ignoreOwnedRarity,
    collectionNames: context.collectionNames,
    ownedOnly: constrainsToCollection(collectionStrategy),
  });
  const flagshipSeatings = flagshipResult.seated;

  // ── Bracket Convergence ──
  // Close the loop on the target bracket: the pick-time guard caps hard-floor
  // signals, but the estimator's soft score (fast mana/tutors/low curve) can
  // still bump the deck one bracket above target. Re-run the real estimator and
  // swap soft-signal cards for neutral filler until the deck lands in-band.
  // Runs before scoring/relevancy/grade so they all see the converged deck.
  const bracketRepairs: CoherenceRepair[] = []; // E1145: its swaps, for the report
  {
    const convergeMustInclude = protectedMustIncludeNames(state);
    const converge = applyBracketConvergence(state, {
      scryfallCardMap,
      detectedCombos,
      mustIncludeNames: convergeMustInclude,
      cardAllowed: isCardAllowedBySynergyDependencies,
      roleTargets,
      budgetTracker,
      maxCardPrice,
      currency,
      ignoreOwnedBudget,
      record: bracketRepairs,
    });
    // Convergence can cut a combo piece (target <= 2 breaks incidental combos).
    // Refresh combo completeness against the live deck so the final bracket
    // estimate + report don't keep a now-broken combo's floor (mirrors the
    // combo-audit refresh above).
    if (converge.applied > 0) detectedCombos = refreshComboCompleteness(detectedCombos, state);
  }

  // ── Budget Convergence (E79) ──
  // BudgetTracker's per-pick cap is a soft greedy heuristic — nothing before
  // this point ever re-checks the ACCUMULATED total against `deckBudget`. If
  // the deck (after every prior mutating phase, including bracket convergence
  // above) is still over budget, swap expensive cards for cheaper same-role/
  // same-function alternatives until it lands at or under, or no legal swap
  // remains. Runs after bracket convergence (which can itself add a pricey
  // Game Changer) so this pass sees whatever that left behind.
  let budgetRepairs: CoherenceRepair[] = [];
  let budgetConvergedSwaps = 0;
  let budgetResidualReason: string | undefined;
  let budgetConvergeCtx: BudgetConvergeContext | null = null;
  if (deckBudget !== null) {
    const budgetMustInclude = protectedMustIncludeNames(state, { take: false }); // E1116: the budget wins
    const budgetLiftIndex = getLiftIndex(state);
    budgetConvergeCtx = budgetPass.fetchBudgetPageOnce(state, {
      scryfallCardMap,
      detectedCombos,
      comboAdds: new Set(comboPieces),
      mustIncludeNames: budgetMustInclude,
      cardAllowed: isCardAllowedBySynergyDependencies,
      liftedByOf: (n) => budgetLiftIndex.get(n)?.liftedBy,
      isSaltBlocked,
      bracketGuard,
      gameChangerCount,
      maxGameChangers,
      budgetTracker,
      maxRarity,
      maxCmc,
      arenaOnly,
      currency,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      roleTargets,
      deckBudget,
      getBasicLand,
      landSpares, // E1147: the land stage's cheaper nonbasic
      // E79 round 4: the standard pool's leftover tail skews expensive (it's
      // what generation already picked FROM), so merge in the commander's
      // real EDHREC budget-deck pool for cheaper same-role alternatives.
      // Soft-fails to null on any error — never breaks generation.
      fetchBudgetPool: async () => {
        try {
          const budgetPoolData = await fetchCommanderData(commander.name, 'budget', targetBracket);
          const unresolvedNames = budgetPoolData.cardlists.allNonLand
            .map((c) => c.name)
            .filter((n) => !scryfallCardMap.has(n));
          const resolved =
            unresolvedNames.length > 0
              ? await getCardsByNames(unresolvedNames, undefined, preferredSet, { arenaOnly })
              : new Map<string, ScryfallCard>();
          // The player's filter holds here as it does for every other spell source.
          await holdSpellsToFilter(resolved, preferredSet, scryfallQuery);
          return { pool: budgetPoolData.cardlists.allNonLand, scryfallMap: resolved };
        } catch {
          return null;
        }
      },
    });
    const budgetResult = await budgetPass.convergeBudget(state, budgetConvergeCtx); // a take's, in order
    budgetRepairs = budgetResult.repairs;
    budgetConvergedSwaps = budgetResult.applied;
    budgetResidualReason = budgetResult.residualReason;
    // Mirrors the combo-refresh idiom above: a swap can break a tracked combo.
    if (budgetRepairs.length > 0) detectedCombos = refreshComboCompleteness(detectedCombos, state);
  }

  // ── Role-Surplus → Payoff Conversion (E87) ──
  // Post-fill role caps still overshoot (E119: Combo Integrity Audit's
  // auditAdd/auditRemove now keep currentRoleCounts in sync, but they're
  // still uncapped — nothing in the audit checks the role cap before
  // swapping; coherence-repair/bracket-convergence/the role-cap escape hatch
  // all admit over-cap fillers without a later pass pulling them back). This
  // bounded pass converts the worst of that surplus into an actual payoff
  // pick. Runs after every
  // mutating phase above (its fresh recount sees what actually shipped) and
  // before lift picks (so a converted-out card is excluded from resurfacing
  // as a "hidden synergy" suggestion via preSwapUsedNames below). Never
  // touches a must-include/combo-piece/staple, so — unlike budget/bracket
  // convergence — it can't break a tracked combo and needs no completeness
  // refresh after it runs.
  const surplusResult = applyRoleSurplusRebalance(state, {
    scryfallCardMap,
    roleTargets,
    detectedCombos,
    mustIncludeNames: protectedMustIncludeNames(state),
    cardAllowed: isCardAllowedBySynergyDependencies,
    liftScoreOf,
    isSaltBlocked,
    bracketGuard,
    gameChangerCount,
    maxGameChangers,
    budgetTracker,
    maxCardPrice,
    maxRarity,
    maxCmc,
    arenaOnly,
    currency,
    ignoreOwnedBudget,
    ignoreOwnedRarity,
    deckBudget,
    deckTypeTargets: typeTargets,
    // E113 follow-up: reuse the ALREADY-computed isBoardCentricPlan result
    // (preferAsymmetricWipes, set from the same detectedArchetype/typeTargets/
    // commanderWantsExtraCombat inputs at the wipe-asymmetry tie-break above)
    // rather than recompute it here with different inputs — see
    // phaseRoleSurplusRebalance.ts's isBoardCentricPlan doc.
    isBoardCentricPlan: preferAsymmetricWipes,
  });
  const surplusConversions = surplusResult.conversions;

  // ── Final combo-state reconciliation ──
  // Every mutating phase above (reconcile, combo audit, coherence repair,
  // bracket/budget convergence, role-surplus rebalance) already has its OWN
  // conditional isComplete/missingCards refresh gated on "did THIS phase
  // change anything" — easy to miss on a new pass (role-surplus-rebalance's
  // own comment above claims it "can't break a tracked combo," which is only
  // as true as every one of its skip conditions holding). Rather than trust
  // N scattered gated refreshes to all fire correctly, do ONE unconditional
  // recompute here against the truly-final `state.categories`, right before
  // detectedCombos feeds cardRelevancyPhase/computeGradeAndBracket/the report
  // below — a stale isComplete:true (and the bracketEstimation
  // twoCardComboCount/multiCardComboCount it drives) can no longer survive a
  // cut piece, no matter which upstream phase caused it. No-op — byte-
  // identical — whenever nothing actually changed completeness.
  detectedCombos = refreshComboCompleteness(detectedCombos, state);

  // ── Post-refresh convergence re-entry (E105) ──
  // Bracket convergence ran ABOVE, before this refresh — so an emergent combo
  // completion from an ordinary pick/fill/swap/rebalance (anything other than
  // the combo-audit's own adds, already fenced against the ceiling by E101)
  // was invisible to it. Re-enter the same convergence phase now that the
  // combo floor is finally accurate; it reuses applyBracketConvergence
  // wholesale (which itself no-ops with 0 applied when no bracket ceiling was
  // asked, or the estimate is already in-band, so this is a structural no-op
  // for every ungated generation). Bounded because a cut here can itself
  // complete or break a different combo, which needs one more refresh to stay
  // honest — cap the ping-pong rather than let it loop forever. Nothing after
  // this point mutates deck contents (liftPicksPhase below only suggests), so
  // this is the true last word on combo membership feeding the disclosure
  // below and the final bracket estimate/grade.
  const postRefreshMustInclude = protectedMustIncludeNames(state);
  reconvergeUntilStable(
    () =>
      applyBracketConvergence(state, {
        scryfallCardMap,
        detectedCombos,
        mustIncludeNames: postRefreshMustInclude,
        cardAllowed: isCardAllowedBySynergyDependencies,
        roleTargets,
        budgetTracker,
        maxCardPrice,
        currency,
        ignoreOwnedBudget,
        record: bracketRepairs,
      }),
    () => {
      detectedCombos = refreshComboCompleteness(detectedCombos, state);
    }
  );

  detectedCombos = await wholeDeckSearch.run(state, {
    roleTargets,
    pacing: resolvedPacing,
    detectedCombos,
    scryfallCardMap,
    isSaltBlocked,
    cardAllowed: isCardAllowedBySynergyDependencies,
    maxCmc,
    resolveOwned,
  });
  state.roleTargets = roleTargets; // read by the build-around role restore (E1116)
  detectedCombos = await guaranteeStaples(state, budgetTracker, detectedCombos, coherenceRepairs);
  // E1044: the budget last resort, once every pass that can move the total has run.
  const budgetTally = await budgetPass.runBudgetLastResort(state, budgetConvergeCtx, {
    ...{ detectedCombos, budgetRepairs, budgetConvergedSwaps, budgetResidualReason },
    lastResortSwaps: 0,
  });
  ({ detectedCombos, budgetRepairs, budgetConvergedSwaps, budgetResidualReason } = budgetTally);
  // E1128: the seeds, chosen and completed as the last composition step
  // (phaseSeedCompletion.ts). Their pieces come from a fetch of their own, with the
  // batch fetch's filters, so no earlier pass reads a card only a seed asked for.
  // A failed fetch skips seeding; the deck as built still ships.
  const fetchSeedCards = async (names: string[]) => {
    const fetched = await getCardsByNames(names, undefined, preferredSet, { arenaOnly });
    if (preferredSet) for (const [n, c] of fetched) if (c.set !== preferredSet) fetched.delete(n);
    await upgradeCardPrintings(fetched, scryfallQuery, true);
    return fetched;
  };
  const chosen =
    seedInput &&
    (await chooseSeeds(state, seedInput, scryfallCardMap, fetchSeedCards, isSaltBlocked).catch(
      (err: unknown) => {
        logger.warn('[DeckGen] Combo seeding skipped: the seed pieces did not load', err);
        return null;
      }
    ));
  const seedsLeftOut: CoherenceFinding[] = []; // E1131: a seed slot no fallback filled
  for (const id of chosen?.heldForBracket ?? []) combosHeldForBracket.add(id);
  if (chosen) {
    anotherTake.keepSeeded(
      state,
      chosen.seeds.flatMap((s) => s.combo.cards.map((c) => c.name))
    );
    const seedResult = seedCompletionPhase(state, {
      ...{ candidates: [...chosen.seeds, ...chosen.fallbacks].map((s) => s.combo), detectedCombos },
      ...{ slots: chosen.seeds.length, seedCards: chosen.seedCards, budgetTracker, bracketGuard },
      ...{ isSaltBlocked, unsaltedPage: seedInput?.edhrecData },
    });
    seedsLeftOut.push(...seedResult.leftOut);
    detectedCombos = seedResult.detectedCombos;
    coherenceRepairs.push(...seedResult.repairs);
    comboBudgetSkipCount += seedResult.budgetSkipped;
    comboAuditBracketBlockCount += seedResult.bracketBlocked;
    if (budgetTracker && seedResult.budgetSkipped > 0)
      budgetNote ??= `Some combo upgrades were skipped to honor your ${currency === 'EUR' ? '€' : '$'}${deckBudget} budget`;
  }
  // E1145: a combo add no whole combo holds goes back to the card it replaced.
  const reverted = revertBrokenComboAdds(state, {
    repairs: coherenceRepairs,
    detectedCombos,
    ...{ scryfallCardMap, budgetTracker, bracketGuard, isSaltBlocked },
    cardAllowed: isCardAllowedBySynergyDependencies,
  });
  const heldPieces = comboPieces.filter((n) => !reverted.includes(n));
  const recorded = [coherenceRepairs, fixupRepairs, surplusConversions, flagshipSeatings];
  const overBudget = !!budgetResidualReason;
  verifyTake(state, budgetRepairs, landSqueezeResult.cut, recorded, overBudget, heldPieces);
  // After the take's line, which names a bracket cut by its own cause.
  coherenceRepairs.push(...bracketRepairs);
  // An owned-only build ships no unowned land the report doesn't name (ownedLandSweep.ts).
  // Before the stats and notes, so they read the deck that ships (E1142: the budget note).
  if (ownedOnlyBuild)
    await sweepUnownedLands(state, context.collectionNames, relaxedNames, landSpares, landTopUpCtx);
  // E1142: every color the spells need gets a source while a land that fits can make it.
  const wholePieces = new Set(
    (detectedCombos ?? []).filter((d) => d.isComplete).flatMap((d) => d.cards)
  );
  const colorFloor = await floorColorSourcesPhase(state, landSpares, ownedOnlyBuild, wholePieces);
  coherenceRepairs.push(...colorFloor.repairs);
  // E1135: every page combo the final deck holds whole, seeding or not.
  detectedCombos = finalComboList(detectedCombos, state);
  // Composed after the last pass that changes combo membership, land passes included.
  const comboCompletionNotes = newlyCompletedComboNotes(state, detectedCombos);

  // Hidden-synergy "package picks": EDHREC lift candidates not in the pool
  // for this commander but strongly co-played with cards already in the
  // deck. Suggestions only — never added to the deck. Runs here, AFTER every
  // mutating phase (combo audit, fixup, coherence repair, bracket
  // convergence), so its exclusion set reflects the deck that actually
  // shipped — not a pre-swap snapshot that can suggest a card the deck no
  // longer runs, or re-suggest a card those very phases just cut.
  const liftPicks = await liftPicksPhase(state, {
    effectiveScryfallQuery: scryfallQuery,
    isSaltBlocked,
    extraExcludeNames: new Set([...preSwapUsedNames].filter((name) => !usedNames.has(name))),
  });

  // Build deck score from EDHREC inclusion percentages
  const { deckScore, cardInclusionMap } = deckScorePhase(state, swapCandidates, gapAnalysis);

  // Build per-card relevancy scores (composite: synergy + inclusion + role deficit + curve fit + type balance)
  const cardRelevancyMap = cardRelevancyPhase(
    state,
    roleTargets,
    curveTargets,
    typeTargets,
    swapCandidates,
    gapAnalysis,
    detectedCombos
  );

  // ── Grade + bracket ──
  const allDeckCardNames = Object.values(categories)
    .flat()
    .map((c) => c.name);
  if (commander) allDeckCardNames.push(commander.name);
  if (partnerCommander) allDeckCardNames.push(partnerCommander.name);
  // Final stats, computed HERE (after the combo-floor / fixup / coherence-
  // repair / bracket-convergence swap passes) rather than at deck-assembly
  // time — a stats snapshot taken before those passes goes stale the moment
  // any of them mutate the deck (convergence in particular systematically
  // removes 0-cmc fast mana), producing a persisted `stats.averageCmc` that
  // disagrees with the bracket estimate's own independently-fresh recompute,
  // plus a manaCurve/typeDistribution that can miss a swap's add or cut
  // entirely. This is the single source now — nothing downstream recomputes
  // it again.
  const nonLandCards = (Object.entries(categories) as [DeckCategory, ScryfallCard[]][])
    .filter(([cat]) => cat !== 'lands')
    .flatMap(([, cards]) => cards);
  // Single source for the SHIPPED role counts: recount from the final card set
  // via the same shared computeRoleCounts() the manual-deck/edit path uses,
  // rather than trusting the ad-hoc `currentRoleCounts` incremental tally
  // (which several backfill/fixup call sites bump even for lands routed into
  // categories.lands, drifting from the per-card role fields it's supposed to
  // mirror). `currentRoleCounts` itself stays untouched — it's still the live
  // counter driving in-flight picking/fixup decisions during generation.
  // The whole mainboard, lands included: a spell-land MDFC seated as a land
  // slot is still a removal/draw spell to every other reader (countedRoleOf
  // reads its front face; a real land is null).
  const finalRoleRecount = computeRoleCounts(Object.values(categories).flat());
  const finalRoleCounts = finalRoleRecount.roleCounts;
  const stats = await finalStatsPhase(state, saltIndex);
  const { bracketEstimation, deckGrade } = computeGradeAndBracket({
    allCardNames: allDeckCardNames,
    detectedCombos,
    averageCmc: stats.averageCmc,
    deckScore,
    bracketRoleCounts: roleTargets ? finalRoleCounts : undefined,
    gameChangerNames: state.gameChangerNames,
    commanderNames: [commander?.name, partnerCommander?.name].filter((n): n is string => !!n),
    allCards: Object.values(categories).flat(),
    roleCounts: finalRoleCounts,
    roleTargets,
    edhrecData: state.edhrecData,
    deckSize: format,
    cardInclusionMap,
    colorIdentity: context.colorIdentity,
    // Grade against the SAME land-count target the generator actually built
    // to (flat default or archetype-aware auto-tune) — otherwise the grader
    // computes its own independent "ideal" and contradicts its own generator.
    overrideLandTarget: resolvedLandCount,
    overridePacing: resolvedPacing,
  });
  logger.debug(
    `[DeckGen] Bracket estimation: ${bracketEstimation.bracket} (${bracketEstimation.label}), soft score: ${bracketEstimation.softScore}`
  );

  // Pool-exhaustion disclosure (see buildPoolExhaustionNote's doc): compare
  // the FINAL land count against the pre-generation PLAN (targets.lands,
  // fixed once and never mutated) rather than trusting any one fill phase's
  // own count — catches the excess regardless of which phase absorbed the
  // shortfall into extra lands.
  const poolExhaustionNote = buildPoolExhaustionNote({
    plannedLandCount: targets.lands,
    finalLandCount: categories.lands.length,
    finalNonLandCount: nonLandCards.length,
    hasScryfallQuery: !!scryfallQuery,
    // Only an owned-only strategy is limited by the collection; under prefer
    // and partial the build reaches past it, so it can't be what ran dry.
    hasCollectionNames: constrainsToCollection(collectionStrategy) && !!context.collectionNames,
  });

  // landCountNote, composed HERE (not at auto-tune decision time) from the
  // same final `categories`/`stats` everything else above now single-sources:
  // the decision to note at all was made early (before any card was picked),
  // but coherence-repair/bracket-convergence can still change the delivered
  // land count and curve afterward — composing the string this late is the
  // only way its numbers can't go stale relative to what actually shipped.
  if (landCountAutoTuned) {
    landCountNote = buildLandCountNote({
      resolvedLandCount,
      finalLandCount: categories.lands.length,
      archetype: detectedArchetype ?? Archetype.GOODSTUFF,
      isLowConfidence: archetypeIsLowConfidence,
      edhrecRampCount: edhrecRampCountForNote ?? 0,
      finalAvgCmc: stats.averageCmc,
      nonBasicLandCount: customization.nonBasicLandCount,
      effectiveNonBasicLandCount,
      deliveredByPoolExhaustion: !!poolExhaustionNote,
    });
  } else {
    const averageLands = state.edhrecData?.stats.landDistribution?.total;
    landCountNote = buildLandCountClampNote(
      customization.landCount,
      targets.lands,
      categories.lands.length,
      averageLands
        ? {
            label: partnerCommander
              ? `${commander.name} and ${partnerCommander.name}`
              : commander.name,
            averageLands,
          }
        : undefined
    );
  }

  let budgetSpend = 0;
  for (const c of [...nonLandCards, ...categories.lands]) {
    if (isOwnedBudgetExempt(c.name, context.collectionNames, ignoreOwnedBudget)) continue;
    const p = getCardPrice(c, currency);
    budgetSpend += p ? parseFloat(p) || 0 : 0;
  }
  // E1147: a budget clause holds only when no fitting land left out still fits.
  const landFacts = deckLandPriceFacts(state, {
    lands: categories.lands,
    spares: landSpares,
    currency,
    ignoreOwnedBudget,
    isSaltBlocked,
    budgetTracker,
  });
  landCountNote = withNonbasicShortfall(
    landCountNote,
    categories.lands,
    effectiveNonBasicLandCount,
    customization,
    constrainsToCollection(collectionStrategy) && !!context.collectionNames,
    { repairs: coherenceRepairs, spend: budgetSpend, facts: landFacts, currency }
  );

  // Budget honesty: recompute the real final total over the FINAL deck (post
  // combo-floor/fixup/coherence-repair/bracket-convergence swaps) — the early
  // budgetTracker log above runs before those mutating passes and only ever
  // disclosed a skip count, never a total, so it can't say whether the deck
  // actually landed over budget. Overwrite budgetNote with the honest number
  // when it did, folding in the skip disclosure as a secondary clause.
  // E281: with "owned cards don't count" on, the budget is the cards you'd
  // BUY — the same isOwnedBudgetExempt predicate phaseBudgetConverge's
  // totalNow() sums by, or the note contradicts the phase that honored it.
  // finalTotal stays the sticker price for the E110 disclosure below.
  let finalTotal = 0;
  let budgetTotal = 0;
  for (const c of [...nonLandCards, ...categories.lands]) {
    const p = getCardPrice(c, currency);
    const n = p ? parseFloat(p) || 0 : 0;
    finalTotal += n;
    if (!isOwnedBudgetExempt(c.name, context.collectionNames, ignoreOwnedBudget)) budgetTotal += n;
  }
  if (deckBudget !== null) {
    budgetNote =
      buildOverBudgetNote({
        finalTotal: budgetTotal,
        ownedExcluded: budgetTotal !== finalTotal,
        deckBudget,
        currency,
        comboBudgetSkipCount,
        convergedSwapCount: budgetPass.standingBudgetSwaps(state, budgetTally),
        residualReason: budgetResidualReason,
        skippedWithTotal: isTake(state),
      }) ?? budgetNote;
  }

  // E110 disclosure: a casual-bracket ask with no budget can still ship an
  // expensive deck (bracket caps power, not price). Note-only — the total is
  // already final above; this just explains it. Undefined off the casual end,
  // when a budget is set, or below the threshold.
  const bracketPriceDisclosureNote = buildBracketPriceDisclosureNote({
    targetBracket,
    deckBudget,
    finalTotal,
    currency,
  });

  // E1011: a card seated on a printing with no price is priced at its cheapest priced
  // printing (client.ts), so say so.
  const printingPriceNote = buildPrintingPriceNote(
    [...nonLandCards, ...categories.lands],
    currency
  );

  // Settings-conflict disclosure: bracket 4/5 implies unlimited Game
  // Changers, but a finite gameChangerLimit still caps the deck below that.
  // Undefined off bracket 4/5, or when the limit is already unlimited.
  const gameChangerBracketConflictNote = buildGameChangerBracketConflictNote(
    targetBracket,
    maxGameChangers
  );

  // E1142: after the sweep, the last phase that changes the land count.
  const { facts: basicFacts, report: basicShortfall } = readBasicShortfall(state, {
    plannedLands: targets.lands,
    size: targetDeckSize,
    landCountNote,
  });
  if (basicShortfall) landCountNote = basicShortfall.note;
  if (colorFloor.note) landCountNote = [landCountNote, colorFloor.note].filter(Boolean).join(' ');

  // Surfaced relaxation count = relaxed cards that SURVIVED the combo audit /
  // fixup passes above (they can evict cards added to categories.synergy), so
  // the report never overstates what actually came from outside the collection.
  const finalNames = new Set(
    Object.values(categories)
      .flat()
      .map((c) => c.name)
  );
  // The actual names behind the count — a bare number doesn't tell the user
  // WHICH cards came from outside their collection.
  const collectionRelaxedNamesList = [...relaxedNames].filter((n) => finalNames.has(n));
  collectionRelaxedCount = collectionRelaxedNamesList.length;
  // Substitutions and gaps against the final deck (finalDeckDisclosure.ts).
  const inFinalDeck = finalDeckMembership(finalNames);
  const survivingSubstitutions = survivingSubstitutionRows(substitutionRows, inFinalDeck);
  const finalGaps = gapsOutsideDeck(gapAnalysis, inFinalDeck);
  const unownedLeftOutNote =
    ownedOnlyBuild && (collectionStrategy === 'full' || collectionStrategy === 'available')
      ? buildUnownedLeftOutNote(finalGaps, collectionStrategy)
      : undefined;
  const priceCapLeftOutNote = buildPriceCapLeftOutNote(
    findPriceCapLeftOut(state, scryfallCardMap, inFinalDeck),
    maxCardPrice,
    currency
  );

  // Bounded to the final deck (not the whole lift index) so the build report
  // only explains cards actually in the deck.
  const finalLiftIndex = getLiftIndex(state);
  const liftedByMap: Record<string, string[]> = {};
  for (const name of finalNames) {
    const entry = finalLiftIndex.get(name.toLowerCase());
    if (entry) liftedByMap[name.toLowerCase()] = entry.liftedBy;
  }

  // Manabase self-explanation over the FINAL deck (post trim/audit/padding):
  // sources built vs castability-weighted targets per color.
  const manabase = buildManabaseSummary(
    categories.lands,
    nonLandCards,
    new Set(colorIdentity),
    isTribalProfile(commanderProfile, colorIdentity)
  );

  // Role-cap escape-hatch disclosure (E77 iter-4 round 2) — aggregated across
  // every gated path over the whole generation; undefined when the cap was
  // never actually breached.
  const searchSwaps = wholeDeckSearch.reportFields(state).wholeDeckSearchSwaps;
  const roleCapOverflowNote = withoutDanglingPointer(
    buildFinalRoleCapOverflowNote(
      roleTargets ?? undefined,
      Object.values(categories).flat(),
      (name) => cardInclusionMap?.[name] ?? 0,
      new Set(
        (detectedCombos ?? []).flatMap((c) => c.cards.map((n) => frontFaceName(n).toLowerCase()))
      ),
      [...budgetRepairs, ...(searchSwaps ?? [])]
    ),
    roleTargets ?? undefined,
    finalRoleCounts
  );

  // Pick-time displacement disclosure (E160) — the deficit-direction
  // counterpart to roleCapOverflowNote above. Runs AFTER every composition
  // phase (role-surplus rebalance's Phase 3 backfill included), over the
  // FINAL nonLandCards/roleTargets, so it only names a role backfill didn't
  // (or couldn't) close — surplusConversions above already discloses
  // whatever backfill DID fix. Undefined when every reactive role met target.
  const roleDeficitNotes = buildRoleDeficitNotes(
    Object.values(categories).flat(),
    roleTargets,
    state.edhrecData?.cardlists.allNonLand,
    { bannedCards, isSaltBlocked, keeperBlocked: state.keeperBlocked, budgetRepairs, searchSwaps }
  );

  // Price-sanity disclosure (E80, honesty fix E126) — composed from the
  // FINAL deck (nonLandCards) + the same batch-fetched EDHREC pool picking
  // drew from, NOT from priceSanityDecided (see countFinalPriceSanityPicks's
  // doc for why the pick-time collector is dishonest at disclosure altitude:
  // it counts comparator firings, not surviving picks). Undefined when zero
  // shipped cards actually won their slot over a premium near-equivalent.
  const priceSanityNote = buildPriceSanityNote(
    countFinalPriceSanityPicks(
      nonLandCards,
      state.edhrecData,
      scryfallCardMap,
      currency,
      priceSanity
    )
  );

  // Board-centric wipe-asymmetry disclosure (E109) — composed from the FINAL
  // deck (nonLandCards, above), NOT from wipeAsymmetryDecided. The tie-break's
  // `decided` set only records pairs the SORT happened to compare during a
  // type pass — it says nothing about whether either card actually survived
  // to the shipped deck (a later trim/repair/convergence pass can cut it).
  // Live-panel evidence: lathril's report claimed "preferred 1 one-sided
  // wipe" while its only surviving boardwipe-role card was the symmetric
  // Golgari Charm — a stale-disclosure bug (notes must be derivable from the
  // shipped deck, never from a pick-time side signal). countFinalWipeAsymmetry
  // returns 0 for the one-sided count whenever `preferAsymmetricWipes` was
  // false, so the note only ever claims credit for cards the preference
  // could plausibly have kept.
  const { oneSidedCount: finalOneSidedWipeCount, totalCount: finalWipeCount } =
    countFinalWipeAsymmetry(nonLandCards, preferAsymmetricWipes);
  const wipeAsymmetryNote = buildWipeAsymmetryNote(
    wipeAsymmetryTargetShaved,
    finalOneSidedWipeCount,
    finalWipeCount
  );
  // Qualified-payoff gate escape-hatch disclosure (E111) — undefined in the
  // common case (the hatch only fires when nothing else could fill the slot).
  const qualifiedPayoffGateNote = buildQualifiedPayoffGateNote(qualifiedGateOverflowCount.value);

  // The combo line's bracket disclosure (E104, E1142; buildComboAuditBracketBlockNote).
  const comboAuditBracketBlockNote = buildComboAuditBracketBlockNote(
    comboAuditBracketBlockCount,
    combosHeldForBracket.size,
    targetBracket,
    (detectedCombos ?? []).filter((d) => d.isComplete)
  );

  // Land-squeeze reconciliation disclosure (E88 + E82 attempt 6) — undefined
  // when the auto-tune never raised land count past baseline AND the
  // wildcard scan never found a leftover card worth adding (the common
  // case). Reconciled to the final deck first (see
  // reconcileLandSqueezeDisclosure's doc) — everything downstream of the
  // reconcile phase has already run by this point, so `nonLandCards` is the
  // true final set.
  const { cut: finalLandSqueezeCut, wildcardsKept: finalWildcardsKept } =
    reconcileLandSqueezeDisclosure(
      landSqueezeResult.cut,
      landSqueezeResult.wildcardsKept,
      new Set(nonLandCards.map((c) => c.name))
    );
  const landSqueezeTrimNote = buildLandSqueezeTrimNote(
    finalLandSqueezeCut,
    finalWildcardsKept,
    resolvedLandCount
  );

  // Per-card pick provenance (S2 — "why is this here") — see
  // assembleCardProvenance's own doc for the full rationale/priority order.
  const cardProvenance = assembleCardProvenance({
    nonLandCards,
    cardInclusionMap,
    boostProvenance,
    wildcardsKept: finalWildcardsKept,
    comboFloorAdd,
    themeNames: selectedThemesWithSlugs.map((t) => t.name),
    seedReasons: new Map([...dialSeed.reasons, ...takeProtect.takeKeptReasons(state)]),
  });
  wholeDeckSearch.stampProvenance(state, nonLandCards, cardProvenance);
  const thinPoolFillNote = ownedOnlyBuild
    ? buildThinPoolFillNote({ nonLandCards, cardProvenance, liftScoreOf })
    : undefined;

  // Combo-upside price disclosure — post-hoc scan of the FINAL deck against
  // the FINAL detectedCombos (post trim/audit/repair, mutated in place above)
  // and the batch-fetched EDHREC pool, so a card carrying a live combo boost
  // only gets disclosed while its combo is still genuinely incomplete AND a
  // cheaper same-role alternative genuinely existed.
  const comboUpsideNotes = buildComboUpsideNotes(
    nonLandCards,
    staticComboBoosts,
    detectedCombos,
    state.edhrecData,
    scryfallCardMap,
    currency
  );

  // Coherence audit over the FINAL deck (detection only): the pick-time
  // dependency gate can't see support that a later swap pass trimmed away, and
  // some fill paths never route through it — so re-check every shipped card
  // once nothing can mutate the deck anymore.
  const coherenceFindings = auditDeckCoherence({
    nonLandCards,
    commanders: [commander, partnerCommander].filter((c): c is ScryfallCard => c != null),
    cardInclusionMap,
    liftedByMap,
    detectedCombos,
    roleOf: getCardRole,
    lands: categories.lands,
    manabase,
    tribal: isTribalProfile(commanderProfile, colorIdentity),
    format: 'commander', // the deck builder only generates Commander-family decks
    colorIdentity, // enables the answer-coverage matrix (E79)
  }).concat(seedsLeftOut);

  // E221: `state.archetypeBlendNames` is what the blend put in the POOL — up to
  // 15 per category. Only some of those survive the type passes into the final
  // 99, so reporting the pool count would tell the user "Added 93 cards" for a
  // deck that seated a handful. Narrow to what actually shipped: that's both
  // the honest number for the disclosure and the correct set for the misfit
  // exemption (a card that never made the deck can't be flagged as a misfit).
  const archetypeBlendSeated = summarizeSeatedBlend(
    state.archetypeBlendNames,
    [...nonLandCards, ...categories.lands],
    state.archetypeBlendTheme
  );
  // E282: same narrowing for the similar-commander widening, plus provenance
  // for the seated cards so the "why is this here" chip names the lineage.
  const similarPoolSeated = summarizeSeatedSimilarPool(
    state.similarPoolNames,
    state.similarPoolCommanders,
    [...nonLandCards, ...categories.lands],
    state.similarPoolOwnedOnPage
  );
  for (const name of similarPoolSeated.names ?? []) {
    if (name in cardProvenance) cardProvenance[name] = similarPoolSeated.provenance!;
  }

  // E574: how much of a themed deck is on its theme, and the report line for it.
  const themeFidelity = await deckThemeFidelity(
    {
      themes: selectedThemesWithSlugs,
      commanderName: commander.name,
      partnerName: partnerCommander?.name,
      budgetOption: state.cfg.budgetOption,
      targetBracket: state.cfg.targetBracket,
      dataSource: state.dataSource,
    },
    Object.entries(categories).flatMap(([cat, cards]) => (cat === 'lands' ? [] : cards))
  );

  const generated: GeneratedDeck = {
    commander,
    partnerCommander,
    categories,
    stats,
    usedThemes,
    ...takeResult(state),
    ...themeFidelity,
    gapAnalysis: finalGaps,
    packagePicks: liftPicks?.packagePicks,
    liftPicksNote: liftPicks?.liftPicksNote,
    buildAround: buildAround.report(
      state.cfg.buildAround ?? [],
      seeds,
      nonLandCards,
      !state.edhrecData
    ),
    manabase,
    coherenceFindings: coherenceFindings.length > 0 ? coherenceFindings : undefined,
    coherenceRepairs: coherenceRepairs.length > 0 ? coherenceRepairs : undefined,
    ...wholeDeckSearch.reportFields(state),
    fixupRepairs: fixupRepairs.length > 0 ? fixupRepairs : undefined,
    budgetRepairs: budgetRepairs.length > 0 ? budgetRepairs : undefined,
    surplusConversions: surplusConversions.length > 0 ? surplusConversions : undefined,
    flagshipSeatings: flagshipSeatings.length > 0 ? flagshipSeatings : undefined,
    liftedByMap: Object.keys(liftedByMap).length > 0 ? liftedByMap : undefined,
    detectedCombos,
    collectionShortfall:
      context.collectionNames && basicLandFillCount > 0 ? basicLandFillCount : undefined,
    filterShortfall:
      scryfallQuery && !context.collectionNames && basicLandFillCount > 0
        ? basicLandFillCount
        : undefined,
    collectionRelaxedCount: collectionRelaxedCount > 0 ? collectionRelaxedCount : undefined,
    collectionRelaxedNames:
      collectionRelaxedNamesList.length > 0 ? collectionRelaxedNamesList : undefined,
    collectionSubstitutions: survivingSubstitutions.length > 0 ? survivingSubstitutions : undefined,
    partialOwnedEligibleCount,
    partialOwnedHeldCount: ownedShareHeld(state),
    typeTargets,
    composition: targets,
    dataSource: state.dataSource,
    bracketPoolFallbackNote: state.bracketPoolFallbackNote,
    dialSeedNote:
      dialSeed.note ??
      dialSeed.describe?.((name) =>
        Object.values(categories).some((cards) => cards.some((c) => c.name === name))
      ),
    archetypeBlendNote: archetypeBlendSeated.note,
    archetypeBlendNames: archetypeBlendSeated.names,
    similarPoolNote: similarPoolSeated.note,
    similarPoolNames: similarPoolSeated.names,
    integrityNotes: integrityNotes.length > 0 ? integrityNotes : undefined,
    generationMode: mode,
    generationModeDetail: altPool?.detail,
    generationRelaxedNote: altPool?.relaxedNote,
    landCountNote,
    buildRefusal: basicShortfall?.refusal,
    poolExhaustionNote,
    thinPoolFillNote,
    unownedLeftOutNote,
    priceCapLeftOutNote,
    mustIncludeSkippedNote,
    mustIncludeOverrideNote,
    forcedPreviewNote: forcedPicks.previewNote(seatedForcedPreviews),
    budgetNote,
    roleCapOverflowNote,
    roleDeficitNotes,
    priceSanityNote,
    printingPriceNote,
    bracketPriceDisclosureNote,
    gameChangerBracketConflictNote,
    wipeAsymmetryNote,
    qualifiedPayoffGateNote,
    comboAuditBracketBlockNote,
    landSqueezeTrimNote,
    comboUpsideNotes,
    comboCompletionNotes,
    cardProvenance: Object.keys(cardProvenance).length > 0 ? cardProvenance : undefined,
    roleCounts: roleTargets ? { ...finalRoleCounts } : undefined,
    roleTargets: roleTargets ? { ...roleTargets } : undefined,
    roleTargetBreakdown,
    // E528: the subtype breakdowns come from the same recount as roleCounts
    // (computeRoleCounts over the nonland buckets), the one the deck page
    // runs once the tagger loads. They used to tally the pick-time
    // card.*Subtype stamps across every category, lands included, so the
    // stored numbers (card-advantage 22 on Krenko) jumped to the live ones
    // (5) the moment the tagger arrived.
    ...(roleTargets
      ? {
          rampSubtypeCounts: finalRoleRecount.rampSubtypeCounts,
          removalSubtypeCounts: finalRoleRecount.removalSubtypeCounts,
          boardwipeSubtypeCounts: finalRoleRecount.boardwipeSubtypeCounts,
          cardDrawSubtypeCounts: finalRoleRecount.cardDrawSubtypeCounts,
        }
      : {}),
    swapCandidates,
    deckScore,
    cardInclusionMap,
    cardRelevancyMap,
    detectedArchetype,
    archetypeProvenance: detectedArchetypeProvenance,
    archetypeEvidence: archetypeDecision.evidence,
    archetypeIsLowConfidence,
    detectedPacing,
    bracketEstimation,
    gameChangerNames: [...state.gameChangerNames],
    deckGrade,
  };

  // E1006: late and read-only. Nothing above changes for it.
  // E1005: include-list and build-from-deck picks are must-includes the
  // invariants must see, not only the typed list.
  const askedForNames = [
    ...(context.optimizeDeckCards ?? []),
    ...(customization.appliedIncludeLists ?? [])
      .filter((ref) => ref.enabled)
      .flatMap((ref) => userLists.find((l) => l.id === ref.listId)?.cards ?? []),
  ];
  const targetMisses = computeTargetMisses(
    generated,
    { ...context, askedForNames },
    { effectiveNonBasicLandCount, budgetResidualReason, landFacts, bannedCards, ...basicFacts }
  );
  if (targetMisses.length > 0) generated.targetMisses = targetMisses;
  return generated;
}
