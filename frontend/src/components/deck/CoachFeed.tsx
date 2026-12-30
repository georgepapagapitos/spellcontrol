import '@/styles/deck-builder-analysis.css';
import './CoachFeed.css';
import type { EdhrecGap } from '@/deck-builder/services/edhrec/missing';
import { type JSX, useMemo, useState, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DeckHoverPeek } from './DeckHoverPeek';
import { NextBestMove as NextBestMoveRows, isActionable } from './NextBestMove';
import { UpgradePlanSheet } from './UpgradePlanSheet';
import type { UpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import type { PlanStep } from '@/lib/coach/apply-upgrade-plan';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { BracketFitStrip, CutsLaneStatus, PlanBox } from './CoachFeedStrips';
import { Button } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';
import { Disclosure, SwitchRow } from '@/components/shared/form';
import { LoadError } from '@/components/shared/LoadError';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { isPartialAnalysis } from '@/lib/deck-analysis/partial-analysis';
import { useDeckHoverPeek } from './use-deck-hover-peek';
import { useTouchPeek } from '@/lib/overlays/use-touch-peek';
import { useOwnedCardThumb } from '@/lib/cards/owned-printing';
import { buildCoachChanges, deckGuards } from '@/lib/coach/coach-changes';
import type { Hold } from '@/lib/coach/contention';
import { CutsBuys } from './CutsBuys';
import { isOffMetaChange, type Change, type ChangeOwnership } from '@/lib/coach/deck-change';
import {
  rankCoachMoves,
  type CoachContext,
  dedupeRankedAdds,
  diversifyRankedMoves,
} from '@/lib/coach/coach-rank';
import { cutLane } from '@/lib/coach/coach-cut-swaps';
import { useCutSwaps, type CutSwapSources } from '@/lib/coach/use-cut-swaps';
import { usePlanJudge } from '@/lib/coach/use-plan-judge';
import { useBoundedWait } from '@/lib/coach/use-bounded-wait';
import { deriveLeanThemes, leanRank } from '@/lib/coach/lean-into';
import { shortName, themeWord } from '@/lib/coach/coach-row-copy';
import { useCardDraw } from './use-card-draw';
import { useKeepFocus } from './use-keep-focus';
import { drawsCards } from '@/lib/coach/card-draw';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import { feedSkeletonStatus, useSettledFeed } from './use-settled-feed';
import { useRowLeave } from './use-row-leave';
import { usePlanFeed } from './use-plan-feed';
import { useCoachFeedLabels } from './use-coach-feed-labels';
import { CoachSection, type CoachRowHandlers } from './CoachSection';
import { HiddenSuggestions } from './HiddenSuggestions';
import { useDismissedSuggestions, withoutDismissed } from '@/lib/coach/dismissed-suggestions';
import type { GapAnalysisCard } from '@/deck-builder/types';
import type { OptimizeSwaps } from '@/deck-builder/services/deckBuilder/deckAnalyzer';
import type { SynergySuggestion } from '@/deck-builder/services/synergy/suggest';
import type { SubstituteRow } from '@/deck-builder/services/deckBuilder/substituteFinder';
import type { CostPlan } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import type { BracketFitPlan } from '@/deck-builder/services/deckBuilder/bracketFit';
import type { LandUpgradeMove } from '@/deck-builder/services/deckBuilder/landUpgrades';
import type { ComboMatch } from '@/types/combos';
import type { CommanderProfile } from '@/deck-builder/services/deckBuilder/commanderProfile';
import type { CrossDeckMove } from '@/lib/coach/cross-deck-moves';
import type { PlanScore } from '@/deck-builder/services/deckBuilder/planScore';
import type { MisfitSummary } from '@/deck-builder/services/deckBuilder/cardFit';
import type {
  NextBestMove,
  NextBestMoveFocus,
} from '@/deck-builder/services/deckBuilder/nextBestMove';
import type { DeckView } from '@/lib/deck-analysis/deck-view';
import type { SettingsBreak } from '@/lib/coach/deck-settings-fit';
import type { DeckIntent } from '@/lib/coach/deck-intent';
import { FOCUS_TARGET, settingsEmptyHint } from './coach-feed-filters';

// ── Props ──────────────────────────────────────────────────────────────────

export interface CoachFeedProps {
  // Data sources
  gaps: GapAnalysisCard[];
  optimize?: OptimizeSwaps;
  /** E222: cardFit misfits (deck.misfits) — merged into the Cuts lane. */
  misfits?: MisfitSummary[];
  synergy: SynergySuggestion[];
  substitutes: SubstituteRow[];
  costPlan?: CostPlan;
  bracketFit?: BracketFitPlan;
  landUpgrades?: LandUpgradeMove[];
  oneAwayCombos?: ComboMatch[];
  /** E90: owned copies idle in a sibling deck that would feed an engine here,
   *  each with an owned patch for the deck it leaves. Applied by the page. */
  crossDeckMoves?: CrossDeckMove[];
  // Context for ranking
  planScore?: PlanScore;
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  deckSize: number;
  deckTarget: number;
  bracketOverridePresent: boolean;
  // Ownership
  resolveOwnership: (name: string) => ChangeOwnership;
  /** Other decks holding every copy of a card, with what losing it does there (E1038 4.2). */
  holdsFor?: (name: string) => readonly Hold[];
  ownedNames: Set<string>;
  /**
   * Lowercased names of the cards currently in the deck's mainboard — the
   * ground truth the feed filters against. The persisted analyses (gaps,
   * optimizer, bracket fit, cost plan) do NOT recompute synchronously on an
   * apply, so without this filter an applied row would linger (and an undone
   * apply couldn't bring its row back). Add rows hide once their card is in
   * the deck; swap rows need their outgoing card still present and their
   * incoming card absent; cut rows need their card still present.
   */
  deckNames: Set<string>;
  // Apply dispatch
  /** False when nothing was applied: the row comes back. */
  onApplyMove: (change: Change) => void | Promise<boolean | void>;
  onApplyAllDropIns: (
    swaps: Array<{ removeName: string; addName: string }>
  ) => void | Promise<void>;
  /**
   * Bulk-converge to the target bracket: apply every bracket-fit *swap* move at
   * once (one atomic undo entry). Swap-only — like the budget drop-ins — so the
   * deck stays at its legal size; pure cuts and upshift adds keep their per-row
   * apply (each needs its own size-aware prompt).
   */
  onConvergeBracket: (
    swaps: Array<{ removeName: string; addName: string }>
  ) => void | Promise<void>;
  /**
   * Open the "Will it fit?" audition (CardFitPanel) for an add/swap row.
   * Called with the Change so the page can resolve the incoming card name
   * and, for swap rows, pre-seed the outgoing card as the suggested cut.
   * Omit to suppress the Fit? button on all rows.
   */
  onPreviewFit?: (change: Change) => void;
  // Initial filter (from tuneFocusLane deep-link)
  initialFilter?: string;
  onFilterHandled?: () => void;
  analysisState?: 'pending' | 'ready' | 'error'; // E162: 'error' = first attempt failed/stalled
  /** E162: retries a failed/stalled first analysis. Passed only when analysisState is 'error'. */
  onRetryAnalysis?: () => void;
  /** A retry is being answered. */
  retryingAnalysis?: boolean;
  /** Why the analysis ran without EDHREC (E1174); the skeleton says why. */
  edhrecMissing?: EdhrecGap | null;
  edhrecPair?: boolean; // a partner pair: the no-page note says "these commanders"
  commanderName?: string; // for row copy
  browser?: ReactNode; // EDHREC theme browser
  busyNames?: Set<string>; // actions in flight
  nextBestMoves?: NextBestMove[]; // Next best move data (rendered at top of feed)
  combosLoading?: boolean;
  onNbmNavigate?: (view: DeckView, focus?: NextBestMoveFocus) => void;
  /** Add a card a Next-best-move names, directly from the hero. */
  onNbmApply?: (cardName: string) => void;
  /** Open "Fill the rest" (under-size Commander deck). */
  onNbmFill?: () => void;
  /** "Only cards I own" switch — controlled by the parent so the Next-best-move hero
   *  (built upstream) respects the same filter as the feed. */
  ownedOnly: boolean;
  onOwnedOnlyChange: (ownedOnly: boolean) => void;
  /**
   * E274: the live AI refine reading's picks, incoming-card name → its why.
   * A feed row for the same card gets the "AI agrees" line. Display-only
   * join over output already in the browser — never changes what the model
   * sees, so it costs nothing (see `hashRefineInput`).
   */
  aiAgrees?: ReadonlyMap<string, string>;
  commanderProfile?: CommanderProfile | null; // E260: source of the free theme folds
  /** The saved setting a move breaks, or null (lib/coach/deck-settings-fit.ts). A
   *  move that breaks one is not shown; the empty state names the setting. */
  settingsBreak?: (change: Change) => SettingsBreak | null;
  /** False for an add the replace prompt has no cut for: it ranks last (replace-cuts.ts). */
  hasReplaceCut?: (change: Change) => boolean;
  /** The bracket the deck is held to; a game-ending combo is promoted only where combos count. */
  targetBracket?: number | 'all';
  /** What the deck is for (lib/coach/deck-intent.ts): ranks interaction and speed first for Spike, theme moves first for casual. */
  intent?: DeckIntent;
  /** An add that has a real protected cut, or needs none (replace-cuts.ts `hasProtectedCut`). */
  hasProtectedCut?: (change: Change) => boolean;
  /**
   * What the Cuts lane needs to pair each cut with its best replacement (E540
   * S6): the saved deck and its combos. Omit and the lane shows today's cuts.
   */
  cutSwaps?: CutSwapSources;
  /**
   * E458: the upgrade plan. The feed hosts it because the plan spends a
   * budget over this feed's own ranked list; the page owns the open flag (a
   * `?plan=1` deep link opens it) and the bracket tools. Omit to hide it.
   */
  upgradePlan?: {
    deckId: string;
    /** Null until the plan opens: building them runs the estimator. */
    tools: UpgradePlanTools | null;
    open: boolean;
    /** The land pool is still being fetched: its moves would join a plan already shown. */
    /** The land search or the ban list hasn't answered: the plan waits, briefly. */
    inputsLoading?: boolean;
    onOpenChange: (open: boolean) => void;
    /** Resolves with how many steps landed (0 when none did or the sheet
     *  closed first). `signal` is required so no wrapper can drop it. */
    onApply: (steps: PlanStep[], toCopy: boolean, signal: AbortSignal) => Promise<number>;
  };
}

/** The longest the upgrade plan waits for the fetched lands. */
const INPUTS_WAIT_MS = 5_000;
/** One object, so the plan sheet reads "no roles yet" as unchanged. */
const NO_ROLES: Record<string, number> = {};
const NO_CHANGES: Change[] = [];

// ── Component ──────────────────────────────────────────────────────────────

/** The folds at the bottom, in order, each a view of the ranked list. */
const LANE_FOLDS: Array<{ lane: Change['lane']; title: string }> = [
  { lane: 'budget', title: 'Cheaper versions' },
  { lane: 'collection', title: 'Cards you own that stand in' },
  { lane: 'decks', title: 'From your other decks' },
  { lane: 'combos', title: 'Finishes a combo' },
  { lane: 'bracket-fit', title: 'Fit your bracket' },
];

/** The counts a cut row states: "One of 38 lands.", "One of 12 Forests." */
function mainboardCounts(
  deck: CutSwapSources['deck'] | undefined,
  roleCounts: Record<string, number> | undefined
) {
  const copies = new Map<string, number>();
  let landCount = 0;
  for (const { card } of deck?.cards ?? []) {
    copies.set(card.name, (copies.get(card.name) ?? 0) + 1);
    if (/\bLand\b/.test(card.type_line?.split(' // ')[0] ?? '')) landCount++;
  }
  // "Card draw cards" counts only those that draw, not the searchers the tag
  // also holds.
  const cardDraw = (deck?.cards ?? []).filter(
    ({ card }) => getCardRole(card.name) === 'cardDraw' && drawsCards(card)
  ).length;
  return { copies, landCount, roleCounts: { ...roleCounts, cardDraw } };
}

const count = (n: number): string => `${n} card${n === 1 ? '' : 's'}`;

/**
 * The Coach tab: the one fact-based move, "Cards to try", "Better lands",
 * "Cards you could cut", the upgrade plan, and everything else folded below
 * (STYLE_GUIDE decks appendix, "Suggestion feeds").
 */
export function CoachFeed({
  gaps,
  optimize,
  misfits,
  synergy,
  substitutes,
  costPlan,
  bracketFit,
  landUpgrades,
  oneAwayCombos,
  crossDeckMoves,
  planScore,
  roleCounts,
  roleTargets,
  deckSize,
  deckTarget,
  bracketOverridePresent,
  resolveOwnership,
  holdsFor,
  ownedNames,
  deckNames,
  onApplyMove,
  onApplyAllDropIns,
  onConvergeBracket,
  onPreviewFit,
  initialFilter,
  onFilterHandled,
  analysisState = 'ready',
  onRetryAnalysis,
  retryingAnalysis,
  edhrecMissing = null,
  edhrecPair: pair,
  commanderName,
  browser,
  busyNames,
  nextBestMoves = [],
  combosLoading,
  onNbmNavigate,
  onNbmApply,
  onNbmFill,
  ownedOnly,
  onOwnedOnlyChange,
  aiAgrees,
  commanderProfile = null,
  settingsBreak,
  hasReplaceCut,
  targetBracket,
  intent,
  hasProtectedCut,
  cutSwaps,
  upgradePlan,
}: CoachFeedProps): JSX.Element {
  const busy = busyNames ?? new Set<string>();
  // "Not for this deck" (E580): what the player hid never reaches the feed.
  const hidden = useDismissedSuggestions();
  // "34% of Sram decks": the rows read the commander by its short name.
  const commanderShort = commanderName ? shortName(commanderName) : undefined;
  // Cursor-anchored hover-peek — floats card art beside the pointer on
  // hover-capable viewports. Touch devices keep the tap→preview flow.
  const hoverPeek = useDeckHoverPeek();
  // Full-size peek art resolved via CDN (cached + batched, never the
  // rate-limited API image host).
  const peekUrl = useOwnedCardThumb(hoverPeek.peek?.name, 'normal');
  // Touch parity (E129): long-press a picture for the same glance.
  const touchPeek = useTouchPeek();
  const touchPeekUrl = useOwnedCardThumb(touchPeek.peek?.name, 'normal');

  // Where a `tuneFocusLane` deep link lands: a section scrolls into view, a fold
  // opens first. The lazy initializer covers arriving from another tab; the
  // effect covers a move pressed while already here. The ref resets when the
  // parent clears the prop, so the same link can fire again.
  const [focus, setFocus] = useState<{ target: string; nonce: number } | null>(() =>
    initialFilter && FOCUS_TARGET[initialFilter]
      ? { target: FOCUS_TARGET[initialFilter], nonce: 0 }
      : null
  );
  const ackedFocusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!initialFilter) {
      ackedFocusRef.current = undefined;
      return;
    }
    if (ackedFocusRef.current === initialFilter) return;
    ackedFocusRef.current = initialFilter;
    const target = FOCUS_TARGET[initialFilter];
    if (target) setFocus((prev) => ({ target, nonce: (prev?.nonce ?? 0) + 1 }));
    onFilterHandled?.();
  }, [initialFilter, onFilterHandled]);

  const rootRef = useRef<HTMLDivElement>(null);
  const {
    leavingIds,
    departedIds,
    setDepartedIds,
    handleApplyWithLeave,
    handleLeavingAnimationEnd,
  } = useRowLeave(onApplyMove);

  // ── Build all changes ────────────────────────────────────────────────────
  const unfiltered = useMemo<Change[]>(
    () =>
      buildCoachChanges(
        {
          gaps,
          optimize,
          misfits,
          synergy,
          substitutes,
          costPlan,
          bracketFit,
          landUpgrades,
          oneAwayCombos,
          crossDeckMoves,
          ...deckGuards(cutSwaps?.deck),
        },
        resolveOwnership,
        deckNames,
        undefined,
        settingsBreak && ((c) => settingsBreak(c) === null)
      ),
    [
      gaps,
      optimize,
      misfits,
      synergy,
      substitutes,
      costPlan,
      bracketFit,
      landUpgrades,
      oneAwayCombos,
      crossDeckMoves,
      resolveOwnership,
      deckNames,
      cutSwaps?.deck,
      settingsBreak,
    ]
  );
  // A move that breaks the deck's own settings is not shown (and not planned).
  const [allChanges, hiddenBy] = useMemo(() => {
    const reasons = settingsBreak ? unfiltered.map(settingsBreak) : [];
    const kept = settingsBreak ? unfiltered.filter((_, i) => reasons[i] === null) : unfiltered;
    return [
      withoutDismissed(kept, hidden.list, settingsBreak && ((c) => !settingsBreak(c))),
      reasons.filter((r): r is SettingsBreak => r !== null),
    ] as const;
  }, [unfiltered, settingsBreak, hidden.list]);

  // ── Rank ─────────────────────────────────────────────────────────────────

  const ctx: CoachContext = useMemo(
    () => ({
      planScore,
      roleCounts: roleCounts ?? {},
      roleTargets: roleTargets ?? {},
      deckSize,
      deckTarget,
      bracketOverridePresent,
      ownedNames,
      hasReplaceCut,
      targetBracket,
      hasProtectedCut,
      intent,
    }),
    [
      planScore,
      roleCounts,
      roleTargets,
      deckSize,
      deckTarget,
      bracketOverridePresent,
      ownedNames,
      hasReplaceCut,
      targetBracket,
      hasProtectedCut,
      intent,
    ]
  );

  // Rank, dedupe add rows by card (a winning combo completion takes the slot),
  // then defer a combo's repeats behind "Show all" so the first fold differs.
  const rankedFresh = useMemo(() => {
    const all = rankCoachMoves(allChanges, ctx);
    const deduped = dedupeRankedAdds(all);
    return diversifyRankedMoves(deduped);
  }, [allChanges, ctx]);

  const skeletonStatus = feedSkeletonStatus(analysisState, edhrecMissing);
  // Lookups didn't finish: an empty list is unknown, not "nothing to coach".
  const unfinished = isPartialAnalysis(cutSwaps?.deck.gradeBracketSignature);

  // ── Settle, then never reorder (E627) ─────────────────────────────────────
  const { ranked, holding } = useSettledFeed({
    fresh: rankedFresh,
    deckNames,
    epochExtra: `${ownedOnly}#${targetBracket ?? ''}`,
    analysisBlocked: skeletonStatus !== null,
    combosLoading: !!combosLoading,
  });

  const planFeed = usePlanFeed(ranked, allChanges);

  // ── Separate adds/swaps from cuts ────────────────────────────────────────

  // Release departed ids once the deck update has dropped their rows: after that
  // the id is stale, and a row that returns (the apply was undone) must show.
  // Render-phase adjustment (react.dev "storing information from previous renders"):
  // guarded setState during render, NOT an effect, so no stale frame commits.
  const liveIds = useMemo(() => new Set(ranked.map((r) => r.change.id)), [ranked]);
  if (departedIds.size > 0 && [...departedIds].some((id) => !liveIds.has(id))) {
    setDepartedIds(new Set([...departedIds].filter((id) => liveIds.has(id))));
  }

  const addsAndSwaps = useMemo(
    () =>
      ranked
        .filter((r) => r.change.type !== 'cut' && !departedIds.has(r.change.id))
        .map((r) => r.change),
    [ranked, departedIds]
  );
  const cuts = useMemo(
    () => ranked.filter((r) => r.change.type === 'cut' && !departedIds.has(r.change.id)),
    [ranked, departedIds]
  );

  // ── Cards you could cut: each cut with its best replacement ──────────────
  // Legacy order stays; the pairing adds the replacement (verdicts land in one batch).
  const cutChanges = useMemo(() => cuts.map((r) => r.change), [cuts]);
  const env = { resolveOwnership, settingsBreak, holds: holdsFor };
  // Both read the combos and the analysis: built before either lands, they judged looser.
  const judgeHold = combosLoading || analysisState === 'pending';
  const cutPairing = useCutSwaps(cutChanges, cutSwaps, env, judgeHold);
  const cutsLoading = cutPairing.state.status === 'loading' && cuts.length > 0;
  const planJudge = usePlanJudge(cutSwaps, upgradePlan?.open === true, judgeHold);
  // Apply waits for the lands the plan would take and the ban list, not for ever.
  const awaitingInputs = useBoundedWait(
    !!upgradePlan?.open && !!upgradePlan.inputsLoading,
    INPUTS_WAIT_MS
  );
  // A replacement the player hid counts as unavailable, like one already in the deck.
  const lane = useMemo(
    () =>
      cutLane(
        cuts,
        cutPairing.state,
        hidden.inNames.size ? new Set([...deckNames, ...hidden.inNames]) : deckNames
      ),
    [cuts, cutPairing.state, deckNames, hidden.inNames]
  );
  const cutRows = useMemo(
    () => (cutsLoading ? [] : lane.rows.map((r) => r.change)),
    [cutsLoading, lane]
  );

  // ── Views of the ranked list ─────────────────────────────────────────────
  const visible = useMemo(
    () => (ownedOnly ? addsAndSwaps.filter((c) => c.ownership === 'owned') : addsAndSwaps),
    [addsAndSwaps, ownedOnly]
  );
  const lands = useMemo(() => visible.filter((c) => c.lane === 'lands'), [visible]);
  const allLands = addsAndSwaps.filter((c) => c.lane === 'lands').length;
  // A land with a swap under "Better lands" is not also an add under "Cards to try".
  const { toTry, allToTry } = useMemo(() => {
    const swapped = new Set(addsAndSwaps.filter((c) => c.lane === 'lands').map((c) => c.name));
    const once = (c: Change) => c.lane !== 'lands' && !(c.type === 'add' && swapped.has(c.name));
    return { toTry: visible.filter(once), allToTry: addsAndSwaps.filter(once).length };
  }, [visible, addsAndSwaps]);
  const offMeta = useMemo(() => visible.filter(isOffMetaChange), [visible]);
  // E260: themes the rows serve. A view only: it never reaches the AI refine pool,
  // whose names feed hashRefineInput, so it spends no reading.
  const themes = useMemo(() => {
    const rows = visible.map((change) => ({ change }));
    return deriveLeanThemes(visible, commanderProfile).map((t) => {
      const { notes } = leanRank(rows, t.id, visible, commanderProfile);
      return {
        ...t,
        // "Graveyard / recursion synergy" heads its fold as "Graveyard cards".
        title: `${themeWord(t.label)} cards`,
        rows: visible.flatMap((c) => {
          const leanNote = notes.get(c.id);
          return leanNote ? [{ ...c, leanNote }] : [];
        }),
      };
    });
  }, [visible, commanderProfile]);

  // ── Apply ────────────────────────────────────────────────────────────────
  const planLabels = useCoachFeedLabels('plan', NO_CHANGES, true);
  // The buys under the cuts: labelled as cuts, and applied at once (their rows
  // have no leave animation to wait on).
  const buyLabels = useCoachFeedLabels('cuts', NO_CHANGES, true);
  const applyBuy = (change: Change) => {
    buyLabels.accept(change);
    void onApplyMove(change);
  };
  // The preview applies too: a row off screen (past "Show more") has no
  // animation to wait for, so it applies at once.
  const apply = (change: Change) => {
    const onScreen = [...(rootRef.current?.querySelectorAll('[data-change-id]') ?? [])].some(
      (el) => el.getAttribute('data-change-id') === change.id
    );
    if (onScreen) handleApplyWithLeave(change);
    else void onApplyMove(change);
  };
  const withAi = (c: Change): Change => {
    const aiWhy = c.type === 'cut' || c.pairedCut ? undefined : aiAgrees?.get(c.name);
    return aiWhy ? { ...c, aiWhy } : c;
  };
  const draws = useCardDraw(allChanges);
  const keepFocus = useKeepFocus(rootRef);
  const handlers: CoachRowHandlers = {
    ctx: {
      commander: commanderShort,
      targetBracket,
      commanders: deckGuards(cutSwaps?.deck).commanderNames,
      draws,
      ...mainboardCounts(cutSwaps?.deck, roleCounts),
    },
    leavingIds,
    onLeft: handleLeavingAnimationEnd,
    apply,
    busy: (c) => busy.has(c.name) || (c.inName ? busy.has(c.inName) : false),
    onPreviewFit,
    canDismiss: hidden.canDismiss,
    keepFocus,
  };

  // Swap-only bulk applies keep the deck at its legal size; pure cuts and
  // upshift adds keep their per-row apply and its size-aware prompt.
  const dropIns = visible.filter(
    (c) => c.lane === 'budget' && c.confidence === 'drop-in' && c.inName
  );
  const bracketSwaps = visible.filter(
    (c) => c.lane === 'bracket-fit' && c.type === 'swap' && c.inName
  );
  const swapsOf = (changes: Change[]) =>
    changes.map((c) => ({ removeName: c.inName!, addName: c.name }));

  // E458: the plan box and the plan itself. Both render while the analysis runs,
  // so a deep link opened then shows the plan loading instead of nothing.
  const planBox = upgradePlan && <PlanBox onOpen={() => upgradePlan.onOpenChange(true)} />;
  const planSheet = upgradePlan?.open && upgradePlan.tools && (
    <UpgradePlanSheet
      deckId={upgradePlan.deckId}
      moves={planFeed.moves}
      tierOf={planFeed.tierOf}
      cuts={planFeed.cuts}
      roleCounts={roleCounts ?? NO_ROLES}
      roleTargets={roleTargets ?? NO_ROLES}
      openSlots={Math.max(0, deckTarget - deckSize)}
      tools={upgradePlan.tools}
      deckKey={`${deckSize}#${[...deckNames].sort().join('|')}`}
      commanderName={commanderName}
      // The plan's bracket and judge read the combos too, so it waits for them.
      // A failed analysis wins: nothing it would wait for can mend it.
      analysisState={
        analysisState !== 'error' &&
        (combosLoading || holding || awaitingInputs || planJudge.status === 'loading')
          ? 'pending'
          : analysisState
      }
      judge={planJudge.status === 'ready' ? planJudge.judge : undefined}
      edhrecMissing={edhrecMissing}
      edhrecPair={pair}
      onRetry={onRetryAnalysis}
      onApply={async (steps, toCopy, signal) => {
        // Labelled once the plan has landed: an apply that failed or that the
        // user walked away from accepted nothing.
        const landed = await upgradePlan.onApply(steps, toCopy, signal);
        if (landed > 0) planLabels.acceptPlan(steps);
      }}
      onClose={() => upgradePlan.onOpenChange(false)}
    />
  );

  const actionable = nextBestMoves.filter((m) => isActionable(m, 'tune'));
  const moveProps = {
    onNavigate: onNbmNavigate,
    onApply: onNbmApply,
    onFill: onNbmFill,
    busyNames: busy,
    currentView: 'tune' as DeckView,
  };
  const topMove = <NextBestMoveRows moves={actionable.slice(0, 1)} {...moveProps} />;

  // Scroll to where a deep link points, once it is on screen.
  const ready = !holding && !(skeletonStatus && allChanges.length === 0);
  useEffect(() => {
    if (!focus || !ready) return;
    // A move pressed on this tab also scrolls the page to the tab's top, on the
    // next frame: go after it, or that scroll wins and the press does nothing.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        const at = root?.querySelector(`[data-coach-focus="${focus.target}"]`);
        (at ?? root)?.scrollIntoView?.({ block: 'start' });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, ready]);

  if (!ready) {
    return (
      <div className="coach-feed">
        {topMove}
        <DeckAnalysisSkeleton
          status={skeletonStatus ?? 'pending'}
          onRetry={onRetryAnalysis}
          retrying={retryingAnalysis}
          pair={pair}
        />
        {planBox}
        {planSheet}
      </div>
    );
  }

  const isPending = analysisState === 'pending';
  const none = !isPending && allChanges.length === 0;

  /** What a section says when it has no rows. */
  const emptyNote = (ofAll: number) => {
    if (ownedOnly && ofAll > 0) {
      return (
        <div className="coach-feed-note">
          {/* "Own" means a free copy: a card in another deck is owned, not spare. */}
          <p>
            {ofAll === 1
              ? 'You have no spare copy of the only suggestion.'
              : `You have no spare copy of any of the ${ofAll} suggestions.`}
          </p>
          <Button variant="link" onClick={() => onOwnedOnlyChange(false)}>
            Show all suggestions
          </Button>
        </div>
      );
    }
    if (unfinished) {
      return (
        <LoadError
          tone="partial"
          message="Some card lookups didn't finish, so this list may be short."
          onRetry={onRetryAnalysis}
          retrying={retryingAnalysis}
        />
      );
    }
    // The lands don't need EDHREC, so they paint without it: the empty section
    // says which part is missing instead of claiming there is nothing to add.
    if (edhrecMissing) {
      return (
        <DeckAnalysisSkeleton
          status={edhrecMissing}
          onRetry={onRetryAnalysis}
          retrying={retryingAnalysis}
          pair={pair}
        />
      );
    }
    return <p className="coach-feed-note">No cards to add right now.</p>;
  };

  const section = (id: string, title: string, headerExtra: ReactNode, children: ReactNode) => (
    <section className="coach-section" aria-labelledby={`coach-${id}`} data-coach-focus={id}>
      <SectionHeader
        className="coach-section-head"
        titleClassName="coach-section-title"
        id={`coach-${id}`}
        title={title}
        tools={headerExtra}
      />
      {children}
    </section>
  );

  const fold = (id: string, title: string, summary: string | undefined, children: ReactNode) => (
    <div
      className="coach-fold"
      data-coach-focus={id}
      key={`${id}:${focus?.target === id ? focus.nonce : ''}`}
    >
      <Disclosure title={title} summary={summary} defaultOpen={focus?.target === id}>
        {children}
      </Disclosure>
    </div>
  );

  // The plan sheet is portaled, but React events still bubble to this div, and
  // its rows peek on their own layer above the sheet: the feed's stand down.
  const feedPeekHandlers = upgradePlan?.open
    ? {}
    : { ...hoverPeek.listHandlers, ...touchPeek.listHandlers };

  return (
    <div className="coach-feed" ref={rootRef} {...feedPeekHandlers}>
      {topMove}

      {none ? (
        unfinished ? (
          <LoadError
            tone="partial"
            message="Some card lookups didn't finish, so Coach hasn't checked everything."
            onRetry={onRetryAnalysis}
            retrying={retryingAnalysis}
          />
        ) : hiddenBy.length > 0 ? (
          <EmptyState
            tagline="Nothing to coach within this deck's settings."
            hint={settingsEmptyHint(hiddenBy)}
          />
        ) : unfiltered.length > 0 && hidden.list.length > 0 ? (
          <EmptyState
            tagline="You hid every suggestion for this deck."
            hint="Show them again under Hidden for this deck."
          />
        ) : (
          <EmptyState
            tagline="No suggestions for this deck right now."
            hint="Try another power bracket, or browse themes."
          />
        )
      ) : (
        <>
          {section(
            'try',
            'Cards to try',
            <span className="coach-owned">
              <SwitchRow
                label="Only cards I own"
                track
                checked={ownedOnly}
                onChange={onOwnedOnlyChange}
              />
            </span>,
            <CoachSection
              key={`all:${ownedOnly}`}
              surface="all"
              rows={toTry.map(withAi)}
              listLabel="Cards to try"
              handlers={handlers}
            >
              {toTry.length === 0 && emptyNote(allToTry)}
            </CoachSection>
          )}
          {allLands > 0 &&
            section(
              'lands',
              'Better lands',
              null,
              <CoachSection
                key={`lands:${ownedOnly}`}
                surface="lands"
                rows={lands.map(withAi)}
                listLabel="Better lands"
                handlers={handlers}
              >
                {lands.length === 0 && emptyNote(allLands)}
              </CoachSection>
            )}
          {(cutsLoading || lane.rows.length > 0 || lane.withheld > 0) &&
            section(
              'cuts',
              'Cards you could cut',
              null,
              <>
                <CoachSection
                  surface="cuts"
                  loading={cutsLoading}
                  rows={cutRows}
                  listLabel="Cards you could cut"
                  handlers={handlers}
                >
                  <CutsLaneStatus
                    lane={lane}
                    loading={cutsLoading}
                    rows={cutRows.length}
                    onRetry={cutPairing.retry}
                  />
                </CoachSection>
                {!cutsLoading &&
                  cutPairing.buys.status !== 'idle' &&
                  cutPairing.buys.status !== 'error' && (
                    <div className="coach-fold">
                      <Disclosure title="Cards worth buying for these slots">
                        <CutsBuys
                          buys={cutPairing.buys}
                          deckNames={deckNames}
                          commanderName={commanderShort}
                          onAct={applyBuy}
                          busy={handlers.busy}
                        />
                      </Disclosure>
                    </div>
                  )}
              </>
            )}
        </>
      )}

      {planBox}
      {planSheet}

      <div className="coach-folds">
        {offMeta.length > 0 &&
          fold(
            'less-common',
            'Less common picks',
            count(offMeta.length),
            <CoachSection
              surface="all"
              rows={offMeta.map(withAi)}
              listLabel="Less common picks"
              handlers={handlers}
            />
          )}
        {themes.map((t) =>
          fold(
            t.id,
            t.title,
            count(t.rows.length),
            <CoachSection
              surface="all"
              rows={t.rows.map(withAi)}
              listLabel={t.title}
              handlers={handlers}
            />
          )
        )}
        {LANE_FOLDS.map(({ lane: laneId, title }) => {
          const own = visible.filter((c) => c.lane === laneId);
          // A bracket move can be a cut alone, which the lists above don't hold here.
          const rows =
            laneId === 'bracket-fit'
              ? [...own, ...cutChanges.filter((c) => c.lane === laneId)]
              : own;
          if (rows.length === 0) return null;
          const bulk =
            laneId === 'budget'
              ? {
                  label: `Apply all ${dropIns.length} drop-in${dropIns.length === 1 ? '' : 's'}`,
                  changes: dropIns,
                  onApply: () => void onApplyAllDropIns(swapsOf(dropIns)),
                }
              : laneId === 'bracket-fit'
                ? {
                    label: `Apply all ${bracketSwaps.length} swap${bracketSwaps.length === 1 ? '' : 's'}`,
                    changes: bracketSwaps,
                    onApply: () => void onConvergeBracket(swapsOf(bracketSwaps)),
                  }
                : undefined;
          return fold(
            laneId,
            title,
            count(rows.length),
            <CoachSection
              surface={laneId}
              rows={rows.map(withAi)}
              listLabel={title}
              handlers={handlers}
              bulk={bulk}
            >
              {laneId === 'bracket-fit' && bracketFit && bracketFit.direction !== 'aligned' && (
                <BracketFitStrip plan={bracketFit} />
              )}
              {laneId === 'collection' && (
                <p className="coach-feed-note">
                  Cards you already own that cover staples this deck is missing.
                </p>
              )}
            </CoachSection>
          );
        })}
        {actionable.length > 1 &&
          fold(
            'moves',
            'Also worth doing',
            `${actionable.length - 1} more`,
            <NextBestMoveRows moves={actionable.slice(1)} {...moveProps} />
          )}
        {browser &&
          fold(
            'edhrec',
            `Everything EDHREC lists${commanderShort ? ` for ${commanderShort}` : ''}`,
            undefined,
            <div className="coach-feed-browser">{browser}</div>
          )}
        <HiddenSuggestions />
      </div>

      {/* Desktop hover-peek — portaled to <body> so it escapes any
          container-type ancestor (e.g. .deck-bento--tune) that would
          make position:fixed relative to the container, not the viewport. */}
      {hoverPeek.peek &&
        peekUrl &&
        createPortal(
          <DeckHoverPeek
            imageUrl={peekUrl}
            left={hoverPeek.peek.left}
            top={hoverPeek.peek.top}
            width={hoverPeek.peek.width}
          />,
          document.body
        )}

      {/* Touch long-press peek (E129) — unlike the hover peek above, renders
          as soon as the gesture fires (not gated on the art already being
          resolved): `variant="touch"` shows a loading shimmer / "no art"
          fallback itself instead of nothing, since a deliberate hold
          deserves visible feedback. */}
      {touchPeek.peek &&
        createPortal(
          <DeckHoverPeek
            variant="touch"
            imageUrl={touchPeekUrl}
            left={touchPeek.peek.left}
            top={touchPeek.peek.top}
            width={touchPeek.peek.width}
          />,
          document.body
        )}
    </div>
  );
}
