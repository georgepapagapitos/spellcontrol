import { forgetEdhrecCooldown } from '@/deck-builder/services/edhrec/request';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Deck } from '@/store/decks';
import type { GapAnalysisCard } from '@/deck-builder/types';
import type { ComboMatchResponse } from '@/types/combos';
import { deckBuildOf } from '@/deck-builder/services/deckBuilder/analysisTargets';
import { deckEdhrecSource } from '@/deck-builder/services/deckBuilder/deckEdhrecSource';
import {
  analyzeCommanderDeck,
  detectCombosForAnalysis,
} from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { completableOneAway, hasUncheckedCombos } from './combo-complete';
import { ensureCardTags, isCardTagsReady, useCardTagsReady } from '@/lib/cards/card-tags';
import { setApplyingAnalysis } from '@/lib/sync/applying-analysis';
import {
  ADDS_UNCHECKED_SUFFIX,
  COMBOS_UNCHECKED,
  signatureCombosStale,
  signatureMissesCombos,
  TAGS_UNCHECKED_SUFFIX,
} from './bracket-signature';
import {
  readCachedAnalysis,
  writeCachedAnalysis,
  type CachedAnalysis,
} from './deck-analysis-cache';
import {
  forgetPartialRuns,
  isPartialAnalysis,
  notePartialRun,
  PARTIAL_SUFFIX,
  partialRetryDue,
} from './partial-analysis';
import { dismissedNames } from '@/lib/coach/dismissed-suggestions';
import { coachTargetBracket } from '@/lib/coach/deck-settings-fit';
import { persistedEstimate } from '@/lib/deck/bracket-scheme';
import type { EdhrecGap, EdhrecMissing } from '@/deck-builder/services/edhrec/missing';

interface Args {
  deck: Deck | null;
  /** Latest combos-panel result (data only); used for the bracket combo floor. */
  comboData: ComboMatchResponse | null;
  /**
   * True while the combo match is in flight. `comboData` is null both while
   * loading and when the match failed, so without this the analysis ran on "no
   * combos", persisted the lower bracket over a correct one, then recomputed
   * when combos landed: every visit read 3, then jumped to 4. Combos only ever
   * raise the estimate, so the analysis waits for them (a deck with no
   * estimate yet waits up to COMBO_WAIT_MS).
   */
  combosLoading: boolean;
  /** The FORMAT's mainboard size (99 for Commander), never less a partner:
   *  role targets and build-plan matching key off it, as in generation. */
  formatMainboardSize: number | undefined;
  /** How many mainboard cards this deck holds when full (deckMainboardSize:
   *  98 with a partner). Only "is the deck full" reads it. */
  mainboardTarget: number | undefined;
  /** Whether the deck's format has a commander (gates the whole feature). */
  hasCommander: boolean;
  colorIdentity: string[];
  updateDeck: (
    id: string,
    updates: Partial<Omit<Deck, 'id' | 'createdAt'>>,
    silent?: boolean
  ) => void;
  /**
   * The user's target bracket (Deck.bracketOverride). Folded into the analysis
   * signature so the Bracket Fit plan recomputes when the target changes — not
   * only when cards change. Absent/null → no target, bracketFit recorded as null.
   */
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null;
  /**
   * The deck's settings as a keep-or-drop test on a "cards to consider" row. The
   * analysis applies it before its top-N cut, so a budget or owned-only deck gets
   * 30 suggestions that fit rather than the 30 most-included, none of which do.
   * Read through a ref: it never enters the signature or re-runs the analysis.
   */
  gapFit?: (gap: GapAnalysisCard) => boolean;
  /** Set under a price cap or a budget: the fit of a candidate once priced. */
  pricedGapFit?: (gap: GapAnalysisCard) => boolean;
}

const DEBOUNCE_MS = 500;

/**
 * How long the analysis holds for the combo match before running without it.
 * A warm device matches in well under this; a cold one downloads the whole
 * dataset first (10–40 s on a phone), and the rest of the Power and Coach tabs
 * should not sit behind that. An estimate made without combos is marked in its
 * signature, the UI calls it a floor, and it recomputes once combos land.
 */
const COMBO_WAIT_MS = 6_000;

/** After a partial result's cut-off lookups end, the pause before the one re-run. */
const PARTIAL_RETRY_MS = 5_000;

/**
 * E162: a defensive ceiling on a single analysis attempt. `analyzeCommanderDeck`
 * already catches its own errors and resolves to `null` rather than hanging, so
 * this shouldn't normally fire — but its EDHREC fetch has no AbortController/
 * timeout of its own, so a genuinely stuck network request would otherwise pend
 * forever with no way for the UI to tell "still working" from "stalled". Treated
 * identically to a `null` result: marks the signature failed, surfaces 'error'.
 */
const STALL_TIMEOUT_MS = 20_000;

function withStallTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Analysis stalled')), ms);
    promise.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * Bump when the analysis ENGINE changes in a way that should invalidate every
 * persisted result (deck.bracketFit / gapAnalysis / optimizeSwaps / …) even
 * though the deck's cards/commander/target are unchanged. Folded into the
 * signature, so a bump forces a one-time recompute the next time each deck's
 * analysis runs — no manual toggle or deck edit needed.
 *
 * History:
 *   v2 — Bracket Fit: capped upshift suggestions (≤5 one-away combos, ≤12 total)
 *        + full-deck add↔cut pairing. v1 plans had unbounded "swap in N" lists.
 *   v3 — added win-condition detection + restored Bracket Fit alongside it; bumped
 *        to bust any cache from the window when Bracket Fit was missing from main.
 *   v4 — win conditions gained `assembly` (E75 assembly clock); bumped so
 *        persisted analyses recompute and the clock surfaces can render.
 *   v5 — win-condition detector rewrite (#1870, #1876): burn needs burn
 *        spells, permanent damage engines count, the command zone is
 *        evidence, token-loop combos are a win path. Without a bump every
 *        deck kept its persisted "Burn — 0 direct-damage spells" label
 *        until its cards changed.
 *   v6 — combo-label audit: +1/+1-counter / infinitely-large / combat-phase
 *        loops are win paths, self-library exile and opponent-gifted tokens
 *        are not.
 *   v7 — bracket combo relevance: Spellbook Exhibition/Core combos no longer
 *        floor, lines through one bottleneck card count once for redundancy,
 *        a commander combo piece speeds assembly. Moved 11 of 197 precons off
 *        a false floor, so every persisted estimate needs the recompute.
 *   v8 — matched to Commander Spellbook: a commander + up to two cards floors
 *        at 4, Gideon, Champion of Justice and Whims of the Fates count as land
 *        denial, and a combo that needs an unnamed card sets no floor. The
 *        browser's combo data now carries bracketTag at all (it never had).
 *   v9 — loops that set no floor (drawing your library) add combo-engine
 *        points to the power signal and are named in the Bracket panel.
 *   v10 — stress test: land-only searches aren't tutors (504 → 79 across the
 *        precons), cEDH needs 4+ Game Changers, separate combo packages count
 *        as separate engines, a lone sub-gate combo adds power, and a half-built
 *        deck no longer divides its interaction by 1.
 *   v11 — a loop that only draws cards (infinite draw / storm count, no
 *        payoff) is no longer a win path, so the Gameplan hero and Win
 *        conditions stop saying "Wins via Infinite combo" beside a Bracket
 *        panel that says the same loops don't end the game (E380).
 *   v12 — the combo floor's explanation quotes the RC's actual rule
 *        (intentional infinite combos, not only ones that end the game);
 *        it is stored in each hard floor's `detail` (E382).
 *   v13 — Bracket Fit accuracy pass: upshift one-away combo completions
 *        respect the combo's own bracket effect (an E/C-tagged or
 *        template-variant completion no longer claims a floor move it
 *        doesn't make; a Ruthless two-card or commander combo is no longer
 *        suggested toward a Bracket 3 target, since completing it overshoots
 *        to 4); upshift now verifies every accepted move against the real
 *        estimator instead of hard-coding `achievable: true`; downshift
 *        replacements can no longer be fast mana, a tutor, or the missing
 *        piece of a floor-setting one-away combo, and a replacement that
 *        would re-raise the bracket degrades to a plain cut.
 *   v14 — combos completed only via a sideboard card no longer set a bracket
 *        floor, feed the coach, or count toward the hero's combo totals (only
 *        commander(s) + mainboard do — see combo-zone-partition.ts); and an
 *        unreachable EDHREC no longer blanks the whole analysis — the local
 *        bracket/win-conditions/bracket-fit are computed and persisted with
 *        `edhrecMissing: true` instead.
 *   v15 — a combo's unnamed-card ("template", the `--` variant suffix) is
 *        now RESOLVED against the deck's own cards instead of always
 *        dropped: `templatesSatisfied` lets it count toward the combo floor
 *        like any other complete combo once a deck card matches its query.
 *   v16 — a Bracket 4 combo floor that rests on Spellbook's Ruthless rating
 *        alone names the combo and carries `ruthlessCombos`, so the estimate
 *        reads borderline 3 and the Bracket panel argues the call both ways.
 *   v17 — incidental ramp (Mana Drain, Sword of Feast and Famine: only the
 *        generic `ramp` tag, and a tag naming another job) no longer fills
 *        the ramp role, so ramp counts drop and a counterspell with no other
 *        role counts as interaction in the soft score; and a card whose first
 *        tagged role its text doesn't back now counts as the next one it does
 *        (Liliana, Dreadhorde General: removal, not nothing) (E476).
 *   v18 — a removal-tagged card whose removal is a scoped counter clause
 *        ("counter target noncreature spell") passes its removal evidence,
 *        so it counts as removal again.
 *   v19 — graveyard-to-hand card advantage phrased across sentences counts
 *        as draw (Deadbridge Chant, E487).
 *   v20 — the Bracket Fit plan finds a double-faced card's EDHREC entry under
 *        its front face, so its cut order ranks the card by real priority
 *        instead of 0 (E490).
 *   v21 — calibration pass (E541): a counterspell that also draws (Arcane
 *        Denial, Remand) counts as interaction in the power signal, and
 *        Tergrid counts as a Game Changer under its full double-faced name
 *        wherever the hardcoded list stands in for the live one.
 *   v22 — the synergy read counts an engine's own card types as its fuel: a
 *        tribe's members (E511), and enchantments, instants and sorceries,
 *        and lands for the enchantress, spellslinger and landfall engines
 *        (E531), each capped at the payoffs. A Zombie deck no longer reads
 *        "17 payoffs but only 1 producer", and an enchantress deck's
 *        enchantments feed it.
 *   v23 — Coach's cut and suggestion inputs (T171 lane M): premium cards and
 *        cards whose role is at or under target are no longer misfits or
 *        optimizer removals, suggestion rows carry price and rarity for the
 *        deck's settings, synergy picks say when their engine is only
 *        budding, and one-away combo pieces are recorded (`suggestionCards`).
 *        A generated deck is read against the EDHREC page it was built from
 *        (its themes, bracket and budget; `deckEdhrecSource`), not the
 *        commander's base page. The cost plan reads each current card's play
 *        rate off that page (it read 0%, so every swap classed as a drop-in)
 *        and keeps utility lands; a complete combo's pieces are never misfits.
 *        A plan card whose role tag is incidental is never an excess cut, a
 *        board-building deck is offered no symmetric wipe, a land search is
 *        not a card-advantage staple, and an off-page synergy payoff needs
 *        its condition in the deck. A card the build removed for a stated
 *        reason, or graveyard hate in a deck that recurs its own graveyard,
 *        is not suggested, and the excess cut is the least-played card.
 *   v24 — a generated deck is graded against the plan it was built to (E573):
 *        its land target, pacing and role targets come from the same
 *        `resolveBuildPlan` generation reads, from the deck's saved settings,
 *        themes and archetype, so a deck keeps the grade generation gave it
 *        (28 of 59 read B where generation said A). A spell-land MDFC such as
 *        Fell the Profane // Fell Mire counts as the spell it is in the role
 *        counts however it was seated, the way the deck page counts it.
 *   v25 — "cards to consider" fits the deck's settings (budget, owned-only,
 *        bracket ceilings) before its top-30 cut, not after (E1003).
 *   v26 — a Partner with card is not a tutor: the tutor tag no longer counts
 *        the reminder text that fetches its partner, so a saved estimate that
 *        counted one (bracket tutor signal, Bracket Fit's tutor cuts, premium
 *        protection) recomputes.
 *   v27 — the Dec 14, 2026 Game Changer list (E1153): a saved estimate
 *        counted Game Changers against the old list (Mana Drain not one,
 *        Consecrated Sphinx still one), and the signature doesn't carry the list.
 *   v28 — the Commander Brackets update of Dec 14, 2026 (E1153): Game
 *        Changers 1-3/4-6/7+ floor 3/4/5, a fast mana Game Changer floors 4,
 *        mass land denial floors 5, every counted two-card combo floors 4, a
 *        lone three-card line sets no floor, two extra turns floor 4, and the
 *        tier names change. Every saved estimate and Bracket Fit recomputes.
 *   v29 — the page's high-lift and battle cards are read (they were dropped, so
 *        a commander's signature cards scored 0% and were offered as cuts), and
 *        a card the page doesn't list says so instead of "Played in 0%".
 *   v30 — Card fit counts real high-value gaps (played in half the decks or
 *        more), not the length of the 30-card list; a combo still waiting for
 *        a card it doesn't name is not a win condition; the basic-land swap
 *        for a "short" color needs spells that miss it on curve.
 *   v31 — the mass land denial set and the floor wording changed (E1239).
 *   v32 — Win conditions count a death trigger as a payoff and a loop the deck
 *        can finish as a combo win, claim only what the data holds, and name
 *        each evidence card once (E1218).
 *   v33 — combos floor at Commander Spellbook's number; stax pieces set no
 *        floor (E1266).
 */
const ANALYSIS_ENGINE_VERSION = 'v33-spellbook-brackets';

/** Suffix marking a persisted `gradeBracketSignature` as a PARTIAL result
 *  (no EDHREC page), one per reason (E1174). Distinguishes it from a full result
 *  computed for the exact same signature so a fresh mount (the next visit)
 *  retries EDHREC even though the deck's content hasn't changed — see
 *  `heldSignature` below for the within-session half of that (don't
 *  loop on every re-render). `#edhrec-missing` is the suffix every partial
 *  result carried before the reasons were told apart, so a deck saved then
 *  reads as unreachable (with a Retry), and is re-fetched on its next visit
 *  anyway: no engine version bump needed. */
const EDHREC_MISSING_SUFFIX: Record<EdhrecMissing, string> = {
  unreachable: '#edhrec-missing',
  'no-page': '#edhrec-no-page',
  offline: '#edhrec-offline',
};

function edhrecMissingOf(signature: string | undefined): EdhrecMissing | null {
  if (!signature) return null;
  const reasons = Object.keys(EDHREC_MISSING_SUFFIX) as EdhrecMissing[];
  return reasons.find((r) => signature.endsWith(EDHREC_MISSING_SUFFIX[r])) ?? null;
}

/**
 * The deck's money settings, which decide the suggested rows and their prices:
 * a cap or a budget set, changed or removed recomputes the list without a card
 * changing. Empty for a dollar deck with neither, so its signature is unchanged.
 */
function moneyKey(deck: Deck): string {
  const c = deck.generationContext?.customization;
  const currency = c?.currency ?? 'USD';
  if (c?.maxCardPrice == null && c?.deckBudget == null && currency === 'USD') return '';
  const exempt = c?.ignoreOwnedBudget ? 'x' : '';
  return `;${c?.maxCardPrice ?? ''},${c?.deckBudget ?? ''},${currency}${exempt}`;
}

/**
 * Signature of every input that materially affects grade/bracket: commander(s)
 * + the sorted mainboard card-name multiset + the matched in-deck combo ids +
 * the user's target bracket. Combo ids are folded in because they load
 * asynchronously — including them makes the analysis recompute once combos
 * arrive (or change with the deck). The target bracket is folded in so the
 * Bracket Fit plan recomputes the moment the user picks/changes/clears a target,
 * even when the card list is unchanged.
 */
function buildSignature(
  deck: Deck,
  comboData: ComboMatchResponse | null,
  bracketOverride: 1 | 2 | 3 | 4 | 5 | null | undefined,
  formatMainboardSize?: number,
  mainboardTarget?: number
): string {
  const cardNames = deck.cards.map((c) => c.card.name).sort();
  // Each combo with what rates it: an ingest can re-rate the same combos, and
  // ids alone kept every saved estimate at its old bracket.
  const comboIds = comboData
    ? comboData.inDeck
        .map(({ combo: c }) => `${c.id}:${c.spellbookBracket ?? ''}:${c.bracketTag ?? ''}`)
        .sort()
        .join(',')
    : COMBOS_UNCHECKED;
  // The analysis sizes the deck from its format (99 vs 59), so a deck whose
  // format changed must not match the signature it was analyzed under, here
  // or in this device's analysis cache (which a format switch on another
  // device never clears). Folded into the version segment so the segment
  // count `missesCombos` relies on stays put, and only for formats other
  // than Commander, so no existing Commander deck is forced to recompute.
  const formatVersion =
    deck.format && deck.format !== 'commander'
      ? `${ANALYSIS_ENGINE_VERSION}@${deck.format}`
      : ANALYSIS_ENGINE_VERSION;
  // A partner deck is full at 98, not 99 (Bracket Fit's deckFull, the
  // optimizer's cut), so its saved analysis must recompute once under that
  // target. Added only when the target differs from the format size, so every
  // single-commander deck's signature stays exactly what it was.
  const version =
    mainboardTarget != null && mainboardTarget !== formatMainboardSize
      ? `${formatVersion}~${mainboardTarget}`
      : formatVersion;
  return [
    `${version}${moneyKey(deck)}`,
    deck.commander?.name ?? '',
    deck.partnerCommander?.name ?? '',
    cardNames.join(','),
    comboIds,
    String(bracketOverride ?? ''),
  ].join('|');
}

/**
 * Keeps a commander deck's `deckGrade` / `bracketEstimation` live as its cards
 * change — for generated and manual decks alike.
 *
 * When the deck's material inputs change it (debounced) fetches cached EDHREC
 * data, recomputes grade + bracket, and persists them onto the deck record
 * alongside a signature so we don't recompute until something actually changes.
 * Generated decks seed these at generation; this hook then keeps the estimate
 * from going stale when the user edits the list (the estimate is functionally
 * identical to the generation snapshot — `estimateBracket` ignores deckScore —
 * so a recompute refines rather than contradicts it). The user's manual
 * `bracketOverride`, when set, is layered on at display time and is never
 * touched here.
 *
 * No-ops for non-commander formats and decks without a commander. When EDHREC
 * is unreachable (or the analysis otherwise fails/stalls) the existing
 * `deck.gradeBracketSignature`, if any, is left untouched — but if the deck
 * has *never* had a successful analysis, the returned `status` surfaces
 * 'error' instead of leaving the caller's "pending" skeleton spinning forever
 * with no way to tell a slow first analysis from a permanently failed one
 * (E162). `retry()` clears the failure and re-attempts immediately.
 */
export function useCommanderBracketAnalysis(args: Args): {
  status: 'pending' | 'ready' | 'error';
  retry: () => void;
  /** A `retry()` is still being answered. */
  retrying: boolean;
  /**
   * The persisted estimate was made before the combo match answered (it timed
   * out or failed), so its bracket is a floor: combos can only raise it.
   */
  missesCombos: boolean;
  /**
   * The persisted analysis was read from other combos than the match answers
   * with now: its bracket and win paths are out of date.
   */
  combosStale: boolean;
  /**
   * Why the persisted estimate was computed without EDHREC (no page,
   * unreachable, offline) — the bracket and win conditions are real, but
   * grade/gaps/hidden gems/plan score/cost & optimize lanes are absent. Reads
   * `loading` while that page is being fetched again (`retry()`, the automatic
   * re-fetch on each visit, coming back online), so a surface shows its
   * pending state rather than the stale reason. Null on a full analysis.
   */
  edhrecMissing: EdhrecGap | null;
} {
  const {
    deck,
    comboData,
    combosLoading,
    formatMainboardSize,
    mainboardTarget,
    hasCommander,
    colorIdentity,
    updateDeck,
    bracketOverride,
    gapFit,
  } = args;
  const gapFitRef = useRef(gapFit);
  const pricedGapFitRef = useRef(args.pricedGapFit);
  useEffect(() => {
    gapFitRef.current = gapFit;
    pricedGapFitRef.current = args.pricedGapFit;
  });

  const enabled = Boolean(deck && hasCommander && deck.commander && formatMainboardSize != null);

  // The bracket the plan aims at: the user's override, else the one the deck
  // was built for (the same rule Coach uses), so a deck built for bracket 2
  // is read against 2 and not against no target.
  // `bracketOverride` is the raw field; the deck's stamp reads it in today's
  // bracket scheme (E1153).
  const generationContext = deck?.generationContext ?? null;
  const bracketScheme = deck?.bracketScheme;
  const targetBracketKey = useMemo(() => {
    const t = coachTargetBracket({ generationContext, bracketOverride, bracketScheme });
    return t === 'all' ? null : t;
  }, [generationContext, bracketOverride, bracketScheme]);

  const signature = useMemo(
    () =>
      deck && enabled
        ? buildSignature(deck, comboData, targetBracketKey, formatMainboardSize, mainboardTarget)
        : '',
    [deck, comboData, enabled, targetBracketKey, formatMainboardSize, mainboardTarget]
  );

  const persistedSignature = deck?.gradeBracketSignature;

  // Tracks the latest request so a stale async result can't clobber a fresher
  // one. `failedSignature` is state (not a ref) so a failure re-renders and
  // the caller can surface an 'error' status instead of an endless skeleton
  // (E162) — reactive because it also gates the effect below, so we don't
  // hammer EDHREC in a loop within the session (a remount, further edit, or
  // explicit retry() all still retry).
  const reqIdRef = useRef(0);
  const [failedSignature, setFailedSignature] = useState<string | null>(null);
  // Bumped by retry() to force the effect below to re-run even when neither
  // `signature` nor `persistedSignature` changed.
  const [retryNonce, setRetryNonce] = useState(0);

  // The signature whose combo wait ran out. Keyed by signature, so a deck edit
  // or the combos landing starts a fresh wait with no reset to manage.
  const [comboWaitOver, setComboWaitOver] = useState<string | null>(null);
  useEffect(() => {
    if (!combosLoading || !signature) return;
    const timer = window.setTimeout(() => setComboWaitOver(signature), COMBO_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [combosLoading, signature]);

  // The signature whose answer already came back incomplete THIS MOUNT (no
  // EDHREC page, or a partial run). Local (not persisted), so it resets on the
  // next visit and the deck is analyzed again then — even though the persisted
  // signature already carries the incomplete result for this exact signature.
  // Without this, `signature !== persistedSignature` (guaranteed by the suffix)
  // would re-fire on every unrelated re-run of this effect.
  const [heldSignature, setHeldSignature] = useState<string | null>(null);

  // A partial result's one re-run this mount, waiting for the cut-off lookups.
  const [again, setAgain] = useState<{ signature: string; settled: Promise<unknown> } | null>(null);
  const rerunRef = useRef<string | null>(null);
  useEffect(() => {
    if (!again || again.signature !== signature) return;
    let cancelled = false;
    let timer: number | undefined;
    void again.settled.then(() => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        setAgain(null);
        setHeldSignature(null);
      }, PARTIAL_RETRY_MS);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [again, signature]);

  // The signature analyzed without the tag snapshot: run it again if that arrives.
  const [awaitingTags, setAwaitingTags] = useState<string | null>(null);
  // Readiness, not one load's promise: a retry elsewhere starts a new load.
  const tagsReady = useCardTagsReady(false);
  useEffect(() => {
    if (!awaitingTags || awaitingTags !== signature) return;
    let cancelled = false;
    void ensureCardTags().then(() => {
      if (cancelled || !isCardTagsReady()) return;
      setAwaitingTags(null);
      setHeldSignature(null);
    });
    return () => {
      cancelled = true;
    };
  }, [awaitingTags, signature, tagsReady]);

  // A deck opened with no analysis in memory (every page load: sync never
  // stores it) gets its last result from this device's cache, so the Power
  // tab shows the last bracket at once instead of "Estimating bracket…". The
  // effect below still recomputes when the signature moved. The ref lets the
  // async read see whether a fresh analysis landed first; that one wins.
  const persistedRef = useRef(persistedSignature);
  useEffect(() => {
    persistedRef.current = persistedSignature;
  });
  const cacheDeckId = enabled ? deck?.id : undefined;
  const needsRestore = !!cacheDeckId && !persistedSignature;
  useEffect(() => {
    if (!cacheDeckId || !needsRestore) return;
    let cancelled = false;
    void readCachedAnalysis(cacheDeckId).then((cached) => {
      if (cancelled || !cached || persistedRef.current) return;
      setApplyingAnalysis(true);
      try {
        updateDeck(cacheDeckId, cached, true);
      } finally {
        setApplyingAnalysis(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cacheDeckId, needsRestore, updateDeck]);

  // A retry the user pressed and is waiting on; and the runs still going.
  const [retrying, setRetrying] = useState(false);
  const inFlight = useRef(0);
  const retryDeckId = deck?.id;
  const retry = useCallback(() => {
    setRetrying(true);
    forgetEdhrecCooldown();
    if (retryDeckId) forgetPartialRuns(retryDeckId);
    rerunRef.current = null;
    setAgain(null);
    setFailedSignature(null);
    setHeldSignature(null);
    setRetryNonce((n) => n + 1);
  }, [retryDeckId]);

  useEffect(() => {
    if (!enabled || !deck || formatMainboardSize == null || !deck.commander) {
      // Drop a result still in flight: the deck lost its commander or moved
      // to a format without one, and a late write would put a bracket back
      // on a deck the format switch just cleared.
      reqIdRef.current++;
      return;
    }
    if (!signature) return;
    // Hold for the combo match. Only a deck with no estimate at all stops
    // waiting at COMBO_WAIT_MS: one that has an estimate keeps it on screen
    // rather than trading it for a floor.
    if (combosLoading && (persistedSignature || comboWaitOver !== signature)) return;
    if (signature === persistedSignature) return;
    if (signature === failedSignature) return;
    // Held only while what is saved is this run's own answer: combos that left
    // and came back would otherwise keep another list's result.
    if (signature === heldSignature && persistedSignature?.startsWith(signature)) return;
    // A partial result that keeps coming back waits longer each visit.
    if (
      persistedSignature === `${signature}${PARTIAL_SUFFIX}` &&
      !partialRetryDue(deck.id, signature)
    )
      return;

    const deckId = deck.id;
    const commander = deck.commander;
    const partnerCommander = deck.partnerCommander;
    const cards = deck.cards.map((c) => c.card);
    // The user's target bracket + the live oneAway combos feed the Bracket Fit
    // plan (target-pool fetch + upshift combo-completion adds happen inside).
    const targetBracket = targetBracketKey ?? undefined;
    // E221: cards generation injected from a theme's EDHREC tag page. Without
    // this the misfit pass flags every one of them (absent from the commander's
    // page by construction) and the Coach recommends cutting exactly what
    // generation deliberately added.
    const archetypeBlendNames = deck.buildReport?.archetypeBlendNames;
    // A generated deck is read against the EDHREC page it was built from.
    const edhrecSource = deckEdhrecSource(deck);

    const myReqId = ++reqIdRef.current;
    const publish = (analysis: CachedAnalysis) => {
      setRetrying(false);
      // Flag the write as analysis-derived so the decks-store subscriber
      // skips enqueueing it into the sync queue. The flag is set
      // synchronously around the store mutation so the subscriber (which
      // also checks synchronously, before the lazy sync import) sees it.
      setApplyingAnalysis(true);
      try {
        // silent: derived analysis, not a user edit — don't bump updatedAt
        // (else merely viewing a deck marks it "edited just now").
        updateDeck(deckId, analysis, true);
      } finally {
        setApplyingAnalysis(false);
      }
    };
    // A finished analysis of exactly this content, if this device holds one: an
    // incomplete one (a later run's, or another device's) never replaces it.
    const finished = () =>
      readCachedAnalysis(deckId).then((c) => (c?.gradeBracketSignature === signature ? c : null));
    // What this device already holds that stands in for a run: the finished
    // analysis, or the partial one while its next run isn't due.
    const standIn = () =>
      readCachedAnalysis(deckId).then((c) => {
        if (c?.gradeBracketSignature === signature) return c;
        const waiting =
          c?.gradeBracketSignature === `${signature}${PARTIAL_SUFFIX}` &&
          !partialRetryDue(deckId, signature);
        return waiting ? c : null;
      });
    const run = () => {
      inFlight.current++;
      let unchecked = '';
      withStallTimeout(
        // Commanders count as deck cards for a template requirement, as they
        // do in the Combos panel (a template the commander meets is met).
        detectCombosForAnalysis(comboData, [
          commander,
          ...(partnerCommander ? [partnerCommander] : []),
          ...cards,
        ]).then(async (detectedCombos) => {
          // Bracket Fit adds a one-away combo's missing piece, so under a
          // target it may only see combos one card really completes.
          const oneAwayCombos = targetBracket
            ? await completableOneAway(comboData, [
                commander,
                ...(partnerCommander ? [partnerCommander] : []),
                ...cards,
              ])
            : (comboData?.oneAway ?? []);
          unchecked = hasUncheckedCombos(comboData?.inDeck)
            ? TAGS_UNCHECKED_SUFFIX
            : targetBracket && hasUncheckedCombos(comboData?.oneAway)
              ? ADDS_UNCHECKED_SUFFIX
              : '';
          return analyzeCommanderDeck({
            commander,
            partnerCommander,
            cards,
            deckSize: formatMainboardSize,
            mainboardTarget: mainboardTarget ?? formatMainboardSize,
            colorIdentity,
            mtgFormat: deck.format,
            currency: deck.generationContext?.customization?.currency ?? 'USD',
            detectedCombos,
            targetBracket,
            oneAwayCombos,
            archetypeBlendNames,
            edhrecSource,
            build: deckBuildOf(deck),
            buildRemovals: deck.buildReport,
            dismissedNames: dismissedNames(deck.dismissedSuggestions),
            gapFit: gapFitRef.current,
            pricedGapFit: pricedGapFitRef.current,
          });
        }),
        STALL_TIMEOUT_MS
      )
        .then(async (result) => {
          if (reqIdRef.current !== myReqId) return;
          if (!result) {
            // EDHREC unreachable / commander not found — leave existing
            // grade/bracket as-is and avoid re-looping this session.
            setRetrying(false);
            setFailedSignature(signature);
            return;
          }
          setFailedSignature(null);
          const incomplete = result.edhrecMissing || result.partial;
          if (incomplete) {
            const kept = await finished();
            if (reqIdRef.current !== myReqId) return;
            if (kept) return publish(kept);
          }
          const analysis = {
            deckGrade: result.deckGrade,
            // Stamped with the scheme it was computed under (E1153).
            bracketEstimation: persistedEstimate(result.bracketEstimation),
            roleTargets: result.roleTargets,
            roleEdhrecCounts: result.roleEdhrecCounts,
            gapAnalysis: result.gapAnalysis,
            hiddenGems: result.hiddenGems,
            cardInclusionMap: result.cardInclusionMap,
            suggestionCards: result.suggestionCards,
            planScore: result.planScore,
            misfits: result.misfits,
            edhrecNumDecks: result.edhrecNumDecks ?? null,
            optimizeSwaps: result.optimizeSwaps,
            costPlan: result.costPlan,
            synergyAnalysis: result.synergyAnalysis,
            winConditions: result.winConditions,
            // null when no target set / non-commander — clears a stale plan.
            bracketFit: result.bracketFit ?? null,
            // A partial (EDHREC-missing) result gets a suffixed signature —
            // distinct from the plain one a full analysis would persist for
            // the same deck, so a later successful analysis (deck unchanged,
            // EDHREC back up) doesn't read as "already done" and skip.
            gradeBracketSignature: result.edhrecMissing
              ? `${signature}${EDHREC_MISSING_SUFFIX[result.edhrecMissing]}`
              : result.partial
                ? `${signature}${PARTIAL_SUFFIX}`
                : `${signature}${unchecked}`,
          };
          publish(analysis);
          // Sync never stores analysis on this device, so keep a copy for the
          // next visit to show at once (see deck-analysis-cache.ts).
          writeCachedAnalysis(deckId, analysis);
          if (result.edhrecMissing) setHeldSignature(signature);
          else if (result.partial) {
            notePartialRun(deckId, signature);
            setHeldSignature(signature);
            if (rerunRef.current !== signature) {
              rerunRef.current = signature;
              setAgain({ signature, settled: result.settled ?? Promise.resolve() });
            }
          } else {
            forgetPartialRuns(deckId);
            if (unchecked) setHeldSignature(signature);
          }
          // Whatever else the run was, it runs again if the snapshot arrives.
          if (unchecked) setAwaitingTags(signature);
        })
        .catch(() => {
          if (reqIdRef.current !== myReqId) return;
          setRetrying(false);
          setFailedSignature(signature);
        })
        .finally(() => {
          inFlight.current--;
        });
    };
    const timer = window.setTimeout(() => {
      // A reload can get here before the restore from this device's cache does.
      const known = persistedSignature?.startsWith(`${signature}#`);
      if (!known && partialRetryDue(deckId, signature)) return run();
      void standIn().then((kept) => {
        if (reqIdRef.current !== myReqId) return;
        if (kept) publish(kept);
        else run();
      });
    }, DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
    // colorIdentity is derived from the commander, which is covered by
    // `signature`; depending on the array identity would thrash the effect.
    // retryNonce is a manual re-trigger only — its value is never read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    signature,
    persistedSignature,
    enabled,
    failedSignature,
    heldSignature,
    retryNonce,
    combosLoading,
    comboWaitOver,
  ]);

  // A saved result read from other combos than these is not shown as this
  // deck's: it is pending until the re-run lands (or an error if it can't).
  const combosStale = enabled && signatureCombosStale(persistedSignature, signature, combosLoading);
  const status: 'pending' | 'ready' | 'error' =
    !enabled || !signature || (!!persistedSignature && !combosStale)
      ? 'ready'
      : failedSignature === signature
        ? 'error'
        : 'pending';

  // A partial run keeps its own suffix, so this mount also remembers that it
  // was made without the snapshot.
  const missesCombos = signatureMissesCombos(persistedSignature) || awaitingTags === signature;
  const missingReason = edhrecMissingOf(persistedSignature);
  // The effect above fetches this signature again unless this mount already
  // got its answer (a partial result, or a failure): until then it is loading.
  const refetching =
    missingReason !== null &&
    enabled &&
    signature !== heldSignature &&
    signature !== failedSignature;

  // Back online: fetch what was missing for that reason. Never while a run is
  // going, and a partial one keeps to its backoff: a flapping connection fires
  // this over and over.
  const partial = isPartialAnalysis(persistedSignature);
  const retryOnline = missingReason === 'offline' || partial;
  useEffect(() => {
    if (!retryOnline || !retryDeckId) return;
    const again = () => {
      if (inFlight.current > 0) return;
      if (partial && !partialRetryDue(retryDeckId, signature)) return;
      setFailedSignature(null);
      setHeldSignature(null);
      setRetryNonce((n) => n + 1);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [retryOnline, partial, retryDeckId, signature]);

  return {
    status,
    retry,
    retrying,
    missesCombos,
    combosStale,
    edhrecMissing: refetching ? 'loading' : missingReason,
  };
}
