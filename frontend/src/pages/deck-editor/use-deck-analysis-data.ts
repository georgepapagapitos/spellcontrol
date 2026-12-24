import { isPartialAnalysis } from '@/lib/deck-analysis/partial-analysis';
import { estimatedBracket, statedBracket } from '@/lib/deck/bracket-scheme';
import { effectiveBracket } from '@/lib/deck/bracket-scheme';
import { useDeferredValue, useMemo, useState } from 'react';
import { useCastability } from '@/components/deck/use-castability';
import { CASTABLE_FLOOR, colorWord } from '@/lib/deck-analysis/castability';
import {
  coachRoleTargets,
  countCounterspells,
  countTaplands,
  TAPPED_CEILING,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import { useDecksStore, type Deck } from '@/store/decks';
import { useBuildTimeNudge } from '@/lib/coach/use-build-time-nudge';
import { buildNextBestMoves } from '@/deck-builder/services/deckBuilder/nextBestMove';
import { fromGapCard, type ChangeOwnership } from '@/lib/coach/deck-change';
import type { GapAnalysisCard } from '@/deck-builder/types';
import { useReplaceCuts } from '@/lib/coach/replace-cuts';
import { onPlanCombos } from '@/lib/coach/coach-changes';
import {
  combosThatFit,
  gapFitBeforePricing,
  gapsThatFit,
  useCoachSettings,
} from '@/lib/coach/deck-settings-fit';
import { analyzeDeck } from '@/lib/deck-analysis/deck-analysis';
import { useTaggerReady } from '@/lib/cards/use-tagger-ready';
import type { CrossDeckMove } from '@/lib/coach/cross-deck-moves';
import { createCrossDeckMovesMemo } from '@/lib/coach/cross-deck-moves-memo';
import { computeRoleCounts } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { useDeckCombos } from '@/lib/deck-analysis/use-deck-combos';
import { useCommanderBracketAnalysis } from '@/lib/deck-analysis/use-commander-bracket-analysis';
import { PARTIAL_SUFFIX } from '@/lib/deck-analysis/partial-analysis';
import { useCardFactsReady } from '@/lib/deck/use-card-facts-ready';
import { buildUpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { deckMainboardSize } from '@/lib/deck/deck-validation';
import { useSuggestGroups } from './use-suggest-groups';
import { ruleBreak } from '@/lib/deck/suggestion-rules';
import { useBanList } from '@/lib/deck/use-ban-list';
import { useRefusedNames } from '@/lib/coach/refused-suggestions';
import { keptFromCuts } from '@/lib/deck/deck-locks';
import type { ComboMatchResponse } from '@/types/combos';
import type { EnrichedCard } from '@spellcontrol/binder-routing';
import type { AllocationInfo } from '@/lib/collection/allocations';
import type { DeckFormatConfig, ScryfallCard } from '@/deck-builder/types';

const NO_MOVES: CrossDeckMove[] = [];

export function useDeckAnalysisData({
  deck,
  zoneComboData,
  mainboardComboData,
  comboData,
  commanderColorIdentity,
  collectionCards,
  printingAllocationMap,
  formatConfig,
  planOpen,
  ownedNames,
  mainboardLimit,
  ownershipFor,
  ownedOnly,
}: {
  deck: Deck;
  /** Every mainboard match; the analysis checks what it needs itself. */
  zoneComboData: ComboMatchResponse | null;
  mainboardComboData: ComboMatchResponse | null;
  comboData: ReturnType<typeof useDeckCombos>;
  commanderColorIdentity: string[];
  collectionCards: EnrichedCard[];
  printingAllocationMap: Map<string, AllocationInfo>;
  formatConfig: DeckFormatConfig | null;
  planOpen: boolean;
  ownedNames: Set<string>;
  mainboardLimit: number;
  ownershipFor: (name: string) => ChangeOwnership;
  ownedOnly: boolean;
}) {
  const updateDeck = useDecksStore((s) => s.updateDeck);
  const decks = useDecksStore((s) => s.decks);

  // Keep grade/bracket live for any commander deck as its cards change —
  // generated and manual alike (the user's bracketOverride layers on top).
  // E162: also surfaces 'error' (EDHREC unreachable / commander not indexed /
  // stalled fetch) + retry() so a permanently failed first analysis doesn't
  // read as an endless skeleton — see analysisState below.
  // Coach shows only moves the deck's saved settings allow (price, budget, rarity, …).
  const coachSettings = useCoachSettings(deck, ownedNames, mainboardLimit);
  // The analysis' "cards to consider" fits those settings before its top-30 cut.
  const gapFit = useMemo(
    () => gapFitBeforePricing(coachSettings.check, ownershipFor),
    [coachSettings.check, ownershipFor]
  );
  // Under a cap or a budget the cut is made again, over priced cards.
  const pricedGapFit = useMemo(() => {
    const { fit, savesMoney } = coachSettings;
    return fit && savesMoney
      ? (gap: GapAnalysisCard) => fit(fromGapCard(gap, ownershipFor(gap.name)))
      : undefined;
  }, [coachSettings, ownershipFor]);
  // Two sizes, never swapped. The format's size (99) keys the role tables and
  // the build plan, as in generation; the mainboard target (98 with a partner)
  // only answers "is the deck full".
  const formatMainboardSize = deck ? DECK_FORMAT_CONFIGS[deck.format].mainboardSize : undefined;
  const mainboardTarget = deck
    ? deckMainboardSize(DECK_FORMAT_CONFIGS[deck.format], deck)
    : undefined;
  const bracketAnalysis = useCommanderBracketAnalysis({
    deck,
    comboData: zoneComboData,
    combosLoading: comboData.loading,
    formatMainboardSize,
    mainboardTarget,
    hasCommander: deck ? DECK_FORMAT_CONFIGS[deck.format].hasCommander : false,
    colorIdentity: commanderColorIdentity,
    updateDeck,
    // The user's target bracket drives the Bracket Fit plan; folding it into the
    // hook recomputes the plan when the target changes, not only when cards do.
    bracketOverride: deck?.bracketOverride,
    gapFit,
    pricedGapFit,
  });

  // Build-time coach nudge (E169 Half B) — surfaces at most one combo/
  // win-condition/bracket signal inside the add-cards sheet the instant a
  // mainboard add produces one. See use-build-time-nudge.ts for the guard.
  const buildTimeNudge = useBuildTimeNudge({
    deckId: deck?.id,
    deck,
    comboData: mainboardComboData,
    mainboardTarget,
  });

  const taggerReady = useTaggerReady();
  const suggestGroups = useSuggestGroups(deck ?? undefined, taggerReady);

  // E90 "Your decks" Coach rows: owned copies idle in a sibling deck that would
  // feed an engine here, each paired with an owned patch for the deck it
  // leaves. taggerReady is a recompute trigger (the replacement search reads
  // the tagger's roles), not read directly.
  // The scan classifies every card of every deck (1.1 s at 4x CPU on 33 decks)
  // and none of it is on screen at first paint, so it reads a deferred copy of
  // its inputs: the first render scans nothing, the real scan runs in a
  // background render after the page commits, and a deck edit's own render
  // never waits on it (E412). The inputs are deferred as ONE value, so the scan
  // never sees this edit's allocations beside the last edit's decks, and never
  // runs twice for one edit (E1209).
  const crossDeckTarget = deck && DECK_FORMAT_CONFIGS[deck.format].hasCommander ? deck.id : null;
  const crossDeckNow = useMemo(
    () => ({
      toDeckId: crossDeckTarget,
      decks,
      collectionCards,
      allocations: printingAllocationMap,
      taggerReady,
    }),
    [crossDeckTarget, decks, collectionCards, printingAllocationMap, taggerReady]
  );
  const crossDeckInput = useDeferredValue(crossDeckNow, null);
  const [findMoves] = useState(createCrossDeckMovesMemo);
  const deferredMoves = useMemo(
    () =>
      crossDeckInput?.toDeckId
        ? findMoves(
            crossDeckInput.decks,
            crossDeckInput.collectionCards,
            crossDeckInput.allocations,
            crossDeckInput.toDeckId,
            crossDeckInput.taggerReady
          )
        : NO_MOVES,
    [crossDeckInput, findMoves]
  );
  // Straight after switching decks the answer is still the last deck's.
  const foundMoves = crossDeckInput?.toDeckId === crossDeckTarget ? deferredMoves : NO_MOVES;
  // A collection's stored card data can predate a ban: the live list drops those
  // moves here, without scanning the decks again when it arrives.
  const bannedNames = useBanList(formatConfig?.legalityKey ?? 'commander');
  const crossDeckMoves = useMemo(
    () =>
      bannedNames?.size
        ? foundMoves.filter(
            (m) => !bannedNames.has(m.cardName) && !bannedNames.has(m.replacementName)
          )
        : foundMoves,
    [foundMoves, bannedNames]
  );

  // Curve-derived land-count advice for the hero — the lands RoleHealth from
  // the same analyzeDeck the Analysis panel renders, so badge and hero agree
  // on both the number and when it applies (Karsten gate lives in there).
  const landAdvice = useMemo(() => {
    if (!deck || !DECK_FORMAT_CONFIGS[deck.format].hasCommander) return undefined;
    const lands = analyzeDeck(
      {
        format: deck.format,
        commander: deck.commander,
        partnerCommander: deck.partnerCommander,
        mainboard: deck.cards,
        bracket: effectiveBracket(deck),
      },
      taggerReady
    ).roles.find((r) => r.key === 'lands');
    // Quiet inside the range the deck's curve and bracket accept.
    return lands?.suggested != null && lands.status !== 'ok'
      ? { count: lands.effective ?? lands.count, suggested: lands.suggested, basis: lands.basis }
      : undefined;
  }, [deck, taggerReady]);

  // The deck's live role counts: the same count DeckDisplay shows in the
  // role chips, the Roles panel and the checks (mainboard, one role per card).
  // A generated deck's stored `roleCounts` is a generation-time snapshot that
  // never moves after an edit, and a manual deck has none (the coach used to
  // see every role at 0 there), so it only stands in until the tagger loads.
  // Keyed on the cards, so the analysis writing back onto the deck doesn't hand
  // everything downstream a new object to recompute from (E1209).
  const deckSlots = deck?.cards;
  const storedRoleCounts = deck?.roleCounts;
  const liveRoleCounts = useMemo(
    () =>
      deckSlots && taggerReady
        ? computeRoleCounts(deckSlots.map((c) => c.card)).roleCounts
        : storedRoleCounts,
    [deckSlots, storedRoleCounts, taggerReady]
  );

  // Tutors find one card; the draw check and the Coach's draw advice leave them out.
  const drawTutors = useMemo(
    () =>
      deckSlots && taggerReady
        ? (computeRoleCounts(deckSlots.map((c) => c.card)).cardDrawSubtypeCounts.tutor ?? 0)
        : 0,
    [deckSlots, taggerReady]
  );

  // E458: the upgrade plan's bracket side. Built only while the plan is open:
  // it runs the estimator, which a closed sheet has no use for.
  const planAvailable = !!deck?.commander && !!formatConfig?.hasCommander;
  const cardFacts = useCardFactsReady(planOpen, true);
  const upgradePlanTools = useMemo(() => {
    if (!planOpen || !deck?.commander || !DECK_FORMAT_CONFIGS[deck.format].hasCommander) {
      return null;
    }
    const tools = buildUpgradePlanTools({
      deckCards: deck.cards.map((c) => c.card),
      kept: keptFromCuts(deck),
      commanderNames: [deck.commander.name, deck.partnerCommander?.name].filter(
        (n): n is string => !!n
      ),
      combos: mainboardComboData,
      roleCounts: liveRoleCounts ?? {},
      // Before the first analysis lands the sheet shows its loading state, so
      // this fallback is never read as the deck's bracket.
      estimate: estimatedBracket(deck) ?? 2,
      stated: statedBracket(deck),
      cardInclusionMap: deck.cardInclusionMap,
      commanders: [deck.commander, deck.partnerCommander ?? []].flat(),
      gaps: deck.gapAnalysis,
      winConditions: deck.winConditions,
      flagged: [...(deck.optimizeSwaps?.removals ?? []), ...(deck.misfits ?? [])],
    });
    return { ...tools, cardFacts };
    // liveRoleCounts is recomputed when the tagger loads, so the protections are too.
  }, [planOpen, deck, mainboardComboData, liveRoleCounts, cardFacts]);

  const replaceCuts = useReplaceCuts(
    deck,
    mainboardComboData,
    coachSettings.cutFits,
    mainboardLimit
  );
  // "Next best move": the highest-leverage change, from the PlanScore, role gaps and near-miss combos.
  const refused = useRefusedNames(deck);
  // The mana the deck checks fail, from the same reads they use.
  const commander = deck?.commander;
  const partnerCommander = deck?.partnerCommander;
  const [simCommanders, simLibrary] = useMemo(
    () => [
      [commander, partnerCommander].filter((c): c is ScryfallCard => !!c),
      commander && deckSlots ? deckSlots.map((c) => c.card) : [],
    ],
    [commander, partnerCommander, deckSlots]
  );
  const castability = useCastability(simCommanders, simLibrary);
  const offColor = useMemo(() => {
    const average = castability?.average;
    if (average == null) return undefined;
    const starved = castability!.starved[0];
    if (!starved && average >= CASTABLE_FLOOR) return undefined;
    const tight = starved ?? castability!.tightSymbol;
    return {
      average,
      color: tight && tight !== 'C' ? colorWord(tight) : undefined,
      starved: !!starved,
    };
  }, [castability]);
  const manaCards = useMemo(() => [...simCommanders, ...simLibrary], [simCommanders, simLibrary]);
  const taplands = useMemo(() => {
    const count = countTaplands(manaCards);
    return count.lands > 0 && count.tapped > count.lands * TAPPED_CEILING ? count : undefined;
  }, [manaCards]);
  const counterspells = useMemo(() => countCounterspells(manaCards), [manaCards]);
  const nextBestMoves = useMemo(() => {
    if (!deck || !DECK_FORMAT_CONFIGS[deck.format].hasCommander) return [];
    const roleCounts = liveRoleCounts ?? {};
    // Banned, or already refused this session: the next move shows instead.
    const unavailable = (name: string) =>
      !!bannedNames?.has(name) || refused.has(name.toLowerCase());
    return buildNextBestMoves({
      // Unscored while lookups are unfinished: no "soft spot" move from it.
      planScore: isPartialAnalysis(deck.gradeBracketSignature) ? undefined : deck.planScore,
      roleCounts,
      roleTargets: coachRoleTargets(deck.roleTargets ?? {}, deck.winConditions),
      drawTutors,
      counterspells,
      offColor,
      taplands,
      // The stored list can still name cards added since it was worked out.
      gapAnalysis: gapsThatFit(deck.gapAnalysis, coachSettings.fit, ownershipFor)?.filter(
        (g) => !unavailable(g.name) && !ruleBreak({ name: g.name }, deck)
      ),
      // Count the commander zone too (incl. a partner) so the total matches
      // the Deck tab's header and the 100-card (deckSize) target — commanders
      // live in their own fields, not in deck.cards.
      cardCount: deck.cards.length + (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0),
      deckTarget: DECK_FORMAT_CONFIGS[deck.format].deckSize,
      oneAwayCombos: onPlanCombos(
        combosThatFit(mainboardComboData?.oneAway, coachSettings.fit, ownershipFor),
        deck.suggestionCards
      )?.filter(
        (m) =>
          !m.combo.cards.some(
            (c) => m.missingOracleIds.includes(c.oracleId) && unavailable(c.cardName)
          )
      ),
      deckPayoffs: coachSettings.deckPayoffs,
      ownedNames,
      winConditions: deck.winConditions,
      bracketFitHasMoves: (deck.bracketFit?.moves.length ?? 0) > 0,
      ownedOnly,
      landAdvice,
    });
  }, [
    deck,
    liveRoleCounts,
    drawTutors,
    counterspells,
    offColor,
    taplands,
    mainboardComboData,
    ownedNames,
    ownedOnly,
    landAdvice,
    coachSettings,
    ownershipFor,
    bannedNames,
    refused,
  ]);

  // UX-310: whether the async commander-deck analysis is still in its first
  // run. `gradeBracketSignature` is only set after a successful analysis
  // completes, so its absence means no result has landed yet. Non-commander
  // decks or decks without a commander skip analysis entirely → 'ready'.
  // E162: once a signature has EVER persisted, a later background re-analysis
  // failing is deliberately silent (stale-but-fine result stays on screen —
  // see the hook's own docs) — 'error' only applies before the FIRST success,
  // which is the case that used to skeleton forever with no way out.
  const analysisState = useMemo<'pending' | 'ready' | 'error'>(() => {
    if (!deck || !DECK_FORMAT_CONFIGS[deck.format].hasCommander || !deck.commander) return 'ready';
    if (deck.gradeBracketSignature) return 'ready';
    return bracketAnalysis.status === 'error' ? 'error' : 'pending';
  }, [deck, bracketAnalysis.status]);

  // Session-scoped reveal key for score animations. Non-null only when analysis
  // is ready and the deck has a gradeBracketSignature. The module-level registry
  // in use-animated-number ensures the reveal fires exactly once per key (even
  // across tab switches and remounts) — no latch state needed here.
  const scoreRevealKey = useMemo<string | null>(() => {
    if (!deck) return null;
    if (analysisState !== 'ready') return null;
    if (!deck.gradeBracketSignature) return null;
    // The score reveal fires once per content: a partial run completing is not new.
    return `${deck.id}:${deck.gradeBracketSignature.replace(PARTIAL_SUFFIX, '')}`;
  }, [deck, analysisState]);

  return {
    liveRoleCounts,
    taggerReady,
    buildTimeNudge,
    analysisState,
    bracketAnalysis,
    replaceCuts,
    crossDeckMoves,
    suggestGroups,
    scoreRevealKey,
    coachSettings,
    planAvailable,
    upgradePlanTools,
    nextBestMoves,
  };
}
