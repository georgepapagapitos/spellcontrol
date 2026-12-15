import { logger } from '@/lib/util/logger';
import type {
  CoherenceRepair,
  DeckCategory,
  DetectedCombo,
  EDHRECCard,
  MaxRarity,
  ScryfallCard,
} from '@/deck-builder/types';
import { type GenerationState, markBanned } from './state';
import { takeLast } from './anotherTake';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import { CHANNEL_LANDS, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import {
  getCardRole,
  readsAsProtection,
  isFreeInteraction,
} from '@/deck-builder/services/tagger/client';
import { stampRoleSubtypes, routeCardByType } from '../categorize';
import {
  constrainsToCollection,
  notInCollection,
  exceedsMaxPrice,
  exceedsMaxRarity,
  exceedsCmcCap,
  notOnArena,
  isOwnedBudgetExempt,
  isOwnedRarityExempt,
  fitsColorIdentity,
} from '../deckFilters';
import {
  calculateCardPriority,
  isHighSynergyCard,
  OWNED_PRIORITY_BOOST,
  OWNED_PRIORITY_BOOST_THEME_TIER,
} from '../cardPicking';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { qualifiedPayoffMismatch } from '../nonbo';
import type { BudgetTracker } from '../budgetTracker';
import type { BracketGuard } from '../bracketGuard';
import { auditDeckCoherence } from '../coherenceAudit';
import { unsupportedPayoffAxes } from '../synergyDependency';
import { analyzeDeckSynergy, isLoadBearing } from '@/deck-builder/services/synergy/deckSynergy';
import { isAltWinCard } from '@/deck-builder/services/winConditions/detect';
import { classifyAnswer } from '../answerCoverage';
import { classifyCard } from '@/deck-builder/services/synergy/classify';
import { buildManabaseSummary } from '../manabaseMath';
import { isColorlessOnlyLand, tappedKind } from '../landPower';
import { buildCommanderProfile, isTribalProfile } from '../commanderProfile';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { evictionKeeper } from './evictionKeeper';
import { shieldsCombos } from './comboBracketRule';

// ── Coherence Repair (E78 phase 3) ──
// The read-only audit at the very end of generation can only *report* dead
// payoffs, unjustified slots, and land-sanity problems. This pass runs the same
// detection while the deck can still be mutated — after the fixup pass, before
// bracket convergence — and repairs a bounded number of warn-severity findings,
// so convergence, scoring, and the final audit all see the repaired list and
// the final report shows only what repair couldn't fix.
//
// Moves:
//  - dead-payoff on an axis the deck is invested in → add an enabler (cut the
//    weakest unprotected card) rather than cutting the payoff (packageBoost
//    direction).
//  - other dead-payoff / unjustified-slot warns → cut the flagged card, add the
//    best gated EDHREC-pool candidate (inclusion > 0 ⇒ the replacement is
//    justified by the audit's own ladder).
//  - land-sanity findings carrying a basicFixColor (dead fetches, colorless
//    utility lands while a color is short) → swap the land for that basic.
//  - answer-coverage warns carrying an answerClass (a threat class the colors
//    could answer but nothing does) → add a card that actually answers it,
//    cutting the weakest unprotected card. Last claim on the budget — a dead
//    card in the deck beats a missing insurance slot.
//
// Every replacement honors the full pick-time gate set (the #967 FillHardGates
// lesson): salt, game-changer cap, bracket ceiling, color identity, rarity,
// budget, CMC cap, Arena, the synergy-dependency guard, and collection mode.
// Protections (never cut): must-includes, combo pieces, lift-protected cards
// (≥2 seeds — the #968 rule), game changers, and load-bearing engine cards.

export const MAX_COHERENCE_SWAPS = 3;

// A land swapped in for a short color never plays slower than the land it replaces: an
// always-tapped dual does not stand in for an untapped-capable one, and a shock or check
// land counts as untapped-capable (E1040).
const TEMPO_RANK = { untapped: 0, conditional: 0, tapped: 1 } as const;

// A channel land flagged while a color is short is swapped only for a fixer, never a
// basic, and the swap moves no spell, so it is not rationed with the spell swaps.
const isChannelFinding = (f: { kind: string; card?: string }): boolean =>
  f.kind === 'land-sanity' && !!f.card && f.card in CHANNEL_LANDS;

export interface CoherenceRepairContext {
  /** name → ScryfallCard map built during generation (for swap-in lookups). */
  scryfallCardMap: Map<string, ScryfallCard>;
  /** Complete/partial combos detected so far (combo pieces are protected). */
  detectedCombos: DetectedCombo[] | undefined;
  /** Cards the user pinned — never cut (lower-cased). */
  mustIncludeNames: Set<string>;
  /** Generation-wide synergy-dependency guard for replacements. */
  cardAllowed?: (card: ScryfallCard) => boolean;
  /** Lowercased name → lift co-play seeds (from the generation lift index). */
  liftedByOf: (lowerName: string) => string[] | undefined;
  // Hard gates, shared refs with the picking phases (counts accumulate).
  isSaltBlocked?: (name: string) => boolean;
  bracketGuard?: BracketGuard;
  gameChangerCount: { value: number };
  maxGameChangers: number;
  budgetTracker: BudgetTracker | null;
  maxCardPrice: number | null;
  maxRarity: MaxRarity;
  maxCmc: number | null;
  arenaOnly: boolean;
  currency: 'USD' | 'EUR';
  ignoreOwnedBudget: boolean;
  ignoreOwnedRarity: boolean;
  /** Basic-land card lookup, injected so tests never touch the network. */
  getBasicLand: (name: string) => Promise<ScryfallCard | null>;
  /** Gate-cleared fixing nonbasics the land pass did not pick, best first. A colorless
   *  land given up for a short color is replaced by one of these before a basic. */
  landSpares?: ScryfallCard[];
  /** The nonbasic count the player asked for. A land swap never ends under it. */
  nonBasicTarget?: number;
}

export interface CoherenceRepairResult {
  repairs: CoherenceRepair[];
}

const BASIC_BY_COLOR: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

export async function applyCoherenceRepair(
  state: GenerationState,
  ctx: CoherenceRepairContext
): Promise<CoherenceRepairResult> {
  const repairs: CoherenceRepair[] = [];
  // Land repairs (basic swaps) need no pool, but spell replacements do; without
  // EDHREC data the audit still reports at the end — this pass just can't act.
  const pool = state.edhrecData?.cardlists.allNonLand;
  if (!pool || pool.length === 0) return { repairs };

  const { commander, partnerCommander } = state.context;
  const commanders = [commander, partnerCommander].filter((c): c is ScryfallCard => c != null);
  const colorIdentity = state.context.colorIdentity;
  const tribal = isTribalProfile(buildCommanderProfile(commander, partnerCommander), colorIdentity);
  const ownedOnly = constrainsToCollection(state.cfg.collectionStrategy);
  const collectionNames = state.context.collectionNames;

  const nonLands = (): ScryfallCard[] =>
    (Object.entries(state.categories) as [DeckCategory, ScryfallCard[]][])
      .filter(([cat]) => cat !== 'lands')
      .flatMap(([, cards]) => cards);

  // E111: qualified-payoff pick-time gate needs full ScryfallCard objects for
  // the "unqualified equivalent" pool check — computed once, not per
  // candidate, since it only depends on the pool contents, not on which
  // candidate is being evaluated.
  const poolCardObjs: ScryfallCard[] = [];
  for (const c of pool) {
    const sc = ctx.scryfallCardMap.get(c.name);
    if (sc) poolCardObjs.push(sc);
  }

  // EDHREC inclusion for the audit's justification ladder — same source the
  // post-convergence deckScorePhase reads, available here without running it.
  const inclusionMap: Record<string, number> = {};
  for (const c of pool) inclusionMap[c.name] = c.inclusion ?? 0;
  // Lands key the same map so the land findings can spare a staple.
  for (const c of state.edhrecData?.cardlists.lands ?? [])
    inclusionMap[c.name] ??= c.inclusion ?? 0;

  // Pool entries by name, for weakestCut's theme-tier lookup below.
  const poolByName = new Map<string, EDHRECCard>();
  for (const c of pool) poolByName.set(c.name, c);

  // E128 (E122/E123 follow-up, pick/cut symmetry): weakestCut below picks
  // the lowest raw EDHREC inclusion with ZERO ownership term — the same gap
  // phaseRoleSurplusRebalance.ts / phaseLandSqueezeReconcile.ts already
  // closed for their own eviction scoring — an owned card that only made
  // the pick-time cut via cardPicking.ts's priorityWithBoosts owned boost
  // looked like the weakest candidate here purely for being low-inclusion,
  // and got evicted right back out. Reuses the exact cardPicking.ts
  // constants (no new tunables); this sort's scale is raw inclusion
  // (≈0-100), not calculateCardPriority's (~0-250+) the constants were
  // sized for, so a 40/60pt shield here is a strong one BY DESIGN — an
  // owned card yields the cut slot only when every unowned candidate is
  // high-inclusion. Mirrors the donor gating verbatim, so no-collection/
  // 'full' generation is byte-for-byte unchanged.
  const preferOwned = state.cfg.collectionStrategy === 'prefer';
  const ownedBoostFor = (name: string, isThemeTier: boolean): number =>
    preferOwned && collectionNames?.has(name)
      ? isThemeTier
        ? OWNED_PRIORITY_BOOST_THEME_TIER
        : OWNED_PRIORITY_BOOST
      : 0;

  const current = nonLands();
  const liftedByMap: Record<string, string[]> = {};
  for (const c of current) {
    // Keyed by the deck card's full name; the lift index, like EDHREC, keys a
    // double-faced card by its front face (E490).
    const seeds =
      ctx.liftedByOf(c.name.toLowerCase()) ?? ctx.liftedByOf(frontFaceName(c.name).toLowerCase());
    if (seeds) liftedByMap[c.name.toLowerCase()] = seeds;
  }

  const findings = auditDeckCoherence({
    nonLandCards: current,
    commanders,
    cardInclusionMap: inclusionMap,
    liftedByMap,
    detectedCombos: ctx.detectedCombos,
    roleOf: getCardRole,
    lands: state.categories.lands,
    manabase: buildManabaseSummary(state.categories.lands, current, new Set(colorIdentity), tribal),
    tribal,
    format: 'commander', // the deck builder only generates Commander-family decks
    colorIdentity, // enables the answer-coverage check (E79)
  });
  if (findings.length === 0) return { repairs };

  const deckSynergy = analyzeDeckSynergy([...commanders, ...current]);
  const completeComboNames = new Set<string>();
  for (const combo of shieldsCombos(state) ? (ctx.detectedCombos ?? []) : []) {
    if (!combo.isComplete) continue;
    for (const n of combo.cards) completeComboNames.add(n);
  }

  const keeps = evictionKeeper(state);
  const isProtected = (card: ScryfallCard, incoming?: ScryfallCard): boolean =>
    !!card.isMustInclude ||
    card.isStapleRock === true ||
    STAPLE_ROCK_NAMES.has(card.name) ||
    !!state.cfg.ownedQuotaProtects?.(card.name) ||
    ctx.mustIncludeNames.has(card.name.toLowerCase()) ||
    state.comboCardNames.has(card.name) ||
    completeComboNames.has(card.name) ||
    completeComboNames.has(frontFaceName(card.name)) ||
    (liftedByMap[card.name.toLowerCase()]?.length ?? 0) >= 2 ||
    state.gameChangerNames.has(card.name) ||
    isLoadBearing(card, deckSynergy) ||
    readsAsProtection(card) ||
    isFreeInteraction(card) ||
    keeps(card, incoming); // E563

  const findInDeck = (name: string): { card: ScryfallCard; category: DeckCategory } | null => {
    for (const [cat, cards] of Object.entries(state.categories) as [
      DeckCategory,
      ScryfallCard[],
    ][]) {
      if (cat === 'lands') continue;
      const card = cards.find((c) => c.name === name);
      if (card) return { card, category: cat };
    }
    return null;
  };

  const removeCard = (card: ScryfallCard, category: DeckCategory) => {
    state.categories[category] = state.categories[category].filter((c) => c !== card);
    state.usedNames.delete(card.name);
    if (card.name.includes(' // ')) state.usedNames.delete(frontFaceName(card.name));
    const role = getCardRole(card.name);
    if (role && state.currentRoleCounts[role] > 0) state.currentRoleCounts[role]--;
    // E87: veto the name so a later mutating phase (bracket/budget convergence,
    // role-surplus rebalance, lift picks) can't re-pick a card this repair just
    // cut for a reason that still holds, leaving coherenceRepairs' disclosure
    // stale against the shipped deck.
    markBanned(state, card.name);
  };

  const addCard = (card: ScryfallCard) => {
    stampRoleSubtypes(card);
    const role = getCardRole(card.name);
    routeCardByType(card, state.categories);
    state.usedNames.add(card.name);
    if (card.name.includes(' // ')) state.usedNames.add(frontFaceName(card.name));
    if (role) state.currentRoleCounts[role] = (state.currentRoleCounts[role] ?? 0) + 1;
  };

  // Best pool candidate clearing EVERY hard gate the pick-time path enforces.
  const findCandidate = (
    pred?: (card: ScryfallCard) => boolean,
    respectRoleTargets = false
  ): ScryfallCard | null => {
    const ranked = [...pool]
      .filter(
        (c) =>
          !state.usedNames.has(c.name) &&
          !state.bannedCards.has(c.name) &&
          ctx.scryfallCardMap.has(c.name) &&
          !ctx.isSaltBlocked?.(c.name) &&
          (!ownedOnly || !notInCollection(c.name, collectionNames))
      )
      .sort(
        (a, b) =>
          calculateCardPriority(b, state.cfg.brewLevel) -
          calculateCardPriority(a, state.cfg.brewLevel)
      )
      .sort(takeLast(state));
    let leastOver: { card: ScryfallCard; over: number } | null = null;
    for (const c of ranked) {
      const card = ctx.scryfallCardMap.get(c.name)!;
      // E485: `allNonLand` still carries utility lands, and this swaps a spell
      // slot (land repairs take the basic-swap path above), so a land here
      // would ship the deck over its tuned land count. Same guard as the
      // surplus rebalance and the combo audit's orphan eviction.
      if (getFrontFaceTypeLine(card).includes('Land')) continue;
      if (pred && !pred(card)) continue;
      if (ctx.cardAllowed && !ctx.cardAllowed(card)) continue;
      if (!fitsColorIdentity(card, colorIdentity)) continue;
      const isGC = state.gameChangerNames.has(c.name);
      if (isGC && ctx.gameChangerCount.value >= ctx.maxGameChangers) continue;
      if (ctx.bracketGuard?.exceedsCeiling(c.name)) continue;
      if (!isOwnedBudgetExempt(c.name, collectionNames, ctx.ignoreOwnedBudget)) {
        const cap = ctx.budgetTracker?.getEffectiveCap(ctx.maxCardPrice) ?? ctx.maxCardPrice;
        if (exceedsMaxPrice(card, cap, ctx.currency)) continue;
      }
      if (!isOwnedRarityExempt(c.name, collectionNames, ctx.ignoreOwnedRarity)) {
        if (exceedsMaxRarity(card, ctx.maxRarity)) continue;
      }
      if (exceedsCmcCap(card, ctx.maxCmc)) continue;
      if (notOnArena(card, ctx.arenaOnly)) continue;
      // E111: skip a qualified ETB/death payoff the deck can't feed while an
      // unqualified equivalent is already available — repair swaps are
      // optional (a `null` here just means "don't swap this finding"), so no
      // escape hatch is needed: the loop simply keeps looking.
      if (qualifiedPayoffMismatch(card, nonLands(), poolCardObjs)) continue;
      // A swap that exists to drop a flagged card prefers a card that does not add to a
      // role already at its target: Plague Myr came in for Necrogen Rotpriest with ramp
      // 14 of 11 (E1040). That only steers the choice. If every candidate is over target,
      // the least-over one still replaces the flagged card, since a dead card is worse.
      if (respectRoleTargets) {
        const role = getCardRole(card.name);
        const target = role ? state.roleTargets?.[role] : undefined;
        if (role && target != null) {
          const over = (state.currentRoleCounts[role] ?? 0) - target;
          if (over >= 0) {
            if (!leastOver || over < leastOver.over) leastOver = { card, over };
            continue;
          }
        }
      }
      return card;
    }
    return leastOver?.card ?? null;
  };

  // Gate bookkeeping on an accepted add — mirrors pickFromPrefetched.
  const commitAdd = (card: ScryfallCard) => {
    if (state.gameChangerNames.has(card.name)) {
      card.isGameChanger = true;
      ctx.gameChangerCount.value++;
    }
    ctx.bracketGuard?.record(card.name);
    if (!isOwnedBudgetExempt(card.name, collectionNames, ctx.ignoreOwnedBudget)) {
      ctx.budgetTracker?.deductCard(card);
    }
    addCard(card);
  };

  // Weakest unprotected nonland (lowest inclusion) — room for an enabler add.
  const weakestCut = (
    exclude: Set<string>,
    incoming?: ScryfallCard
  ): { card: ScryfallCard; category: DeckCategory } | null => {
    let best: { card: ScryfallCard; category: DeckCategory; incl: number } | null = null;
    for (const [cat, cards] of Object.entries(state.categories) as [
      DeckCategory,
      ScryfallCard[],
    ][]) {
      if (cat === 'lands') continue;
      for (const card of cards) {
        if (exclude.has(card.name) || isProtected(card, incoming)) continue;
        const pooled = getByCardName(poolByName, card.name);
        const incl =
          (pooled?.inclusion ?? 0) +
          ownedBoostFor(card.name, !!pooled && isHighSynergyCard(pooled));
        if (!best || incl < best.incl) best = { card, category: cat, incl };
      }
    }
    return best ? { card: best.card, category: best.category } : null;
  };

  let swaps = 0;

  // ── Win-condition floor (E77) — first claim on the budget ──
  // "Deck cannot win" outranks every per-card flag. One swap suffices by
  // construction: the detector counts ANY alt-win card as a path, so adding a
  // single finisher clears `noClearWinCondition` — no re-detect loop needed.
  const noWinPath = findings.find((f) => f.kind === 'win-condition' && f.severity === 'warn');
  if (noWinPath) {
    const finisher = findCandidate((card) => isAltWinCard(card));
    const cut = finisher ? weakestCut(new Set([finisher.name]), finisher) : null;
    if (finisher && cut) {
      removeCard(cut.card, cut.category);
      commitAdd(finisher);
      repairs.push({
        cut: cut.card.name,
        added: finisher.name,
        reason: `${noWinPath.message} Added a finisher.`,
      });
      swaps++;
    }
  }

  // Warn findings first — info land findings (colorless utility) use leftover budget.
  const actionable = findings
    .filter((f) => f.card && f.kind !== 'lopsided-engine')
    .sort((a, b) => (a.severity === 'warn' ? 0 : 1) - (b.severity === 'warn' ? 0 : 1));

  for (const f of actionable) {
    // A fixer-for-utility land swap moves no spell, so it is not rationed with them.
    if (swaps >= MAX_COHERENCE_SWAPS && !isChannelFinding(f)) continue;

    if (f.kind === 'land-sanity') {
      if (!f.basicFixColor) continue; // typal findings are report-only
      const basicName = BASIC_BY_COLOR[f.basicFixColor];
      if (!basicName) continue;
      const idx = state.categories.lands.findIndex((l) => l.name === f.card);
      if (idx < 0 || state.categories.lands[idx].isMustInclude) continue;
      // The finding is from before this pass's earlier swaps: swap a utility land
      // for a fixer only while the color is still short on the deck as it stands.
      if (
        isChannelFinding(f) &&
        !buildManabaseSummary(
          state.categories.lands,
          nonLands(),
          new Set(colorIdentity),
          tribal
        ).lines.some((l) => l.color === f.basicFixColor && l.short)
      ) {
        continue;
      }
      const cut = state.categories.lands[idx];
      // Refill from the next fixing nonbasic that makes the short color, so the deck
      // keeps its nonbasic count; a basic is the last resort.
      const identity = new Set(state.context.colorIdentity);
      // The nonbasic floor: a basic for a working colorless land costs a nonbasic, never
      // below the count the player set (Zo-Zu asked for 6 and would have lost Tectonic Edge
      // to a Mountain). A dead fetch still goes, it taps for nothing.
      const nonBasics = state.categories.lands.filter(
        (l) => !/\bbasic\b/i.test(getFrontFaceTypeLine(l))
      ).length;
      const basicBlocked =
        ctx.nonBasicTarget != null &&
        nonBasics <= ctx.nonBasicTarget &&
        isColorlessOnlyLand(cut, { typalFixing: tribal });
      const findSpare = (keepTempo: boolean) =>
        ctx.landSpares?.find(
          (s) =>
            !state.usedNames.has(s.name) &&
            (!keepTempo || TEMPO_RANK[tappedKind(s)] <= TEMPO_RANK[tappedKind(cut)]) &&
            (!ownedOnly || !notInCollection(s.name, collectionNames)) &&
            producedManaColors(s, identity).includes(f.basicFixColor!)
        );
      // A land that plays slower is not a fix (E1040). Only when the nonbasic floor leaves
      // no untapped way to add the color does a tapped one stand in.
      const spare = findSpare(true) ?? (basicBlocked ? findSpare(false) : undefined);
      if (spare) {
        state.categories.lands[idx] = spare;
        state.usedNames.delete(cut.name);
        state.usedNames.add(spare.name);
        if (!isOwnedBudgetExempt(spare.name, collectionNames, ctx.ignoreOwnedBudget)) {
          ctx.budgetTracker?.deductCard(spare);
        }
        repairs.push({ cut: cut.name, added: spare.name, reason: f.message });
        if (!isChannelFinding(f)) swaps++;
        continue;
      }
      if (isChannelFinding(f)) continue;
      if (basicBlocked) continue;
      const basic = await ctx.getBasicLand(basicName);
      if (!basic) continue;
      state.categories.lands[idx] = { ...basic };
      state.usedNames.delete(cut.name);
      state.usedNames.add(basic.name);
      repairs.push({ cut: cut.name, added: basicName, reason: f.message });
      swaps++;
      continue;
    }

    if (f.severity !== 'warn') continue;
    const loc = findInDeck(f.card!);
    if (!loc) continue;

    if (f.kind === 'dead-payoff') {
      const deadAxes = unsupportedPayoffAxes(
        loc.card,
        [...commanders, ...nonLands()],
        commanders.length
      );
      const investedAxis = deadAxes.find((a) => deckSynergy.invested.includes(a));
      if (investedAxis) {
        // The deck IS built around this axis (so the payoff stays) — the engine
        // is just under-fed. Feed it: cut the weakest card for an enabler.
        const enabler = findCandidate((card) =>
          classifyCard(card).producers.some((p) => p.axis === investedAxis)
        );
        const cut = enabler ? weakestCut(new Set([f.card!, enabler.name]), enabler) : null;
        if (enabler && cut) {
          removeCard(cut.card, cut.category);
          commitAdd(enabler);
          repairs.push({
            cut: cut.card.name,
            added: enabler.name,
            reason: `${f.card}: ${f.message} Fed the engine instead of cutting the payoff.`,
          });
          swaps++;
        }
        continue;
      }
    }

    if (isProtected(loc.card)) continue;
    const replacement = findCandidate(undefined, true);
    if (!replacement) continue;
    removeCard(loc.card, loc.category);
    commitAdd(replacement);
    repairs.push({ cut: loc.card.name, added: replacement.name, reason: f.message });
    swaps++;
  }

  // ── Answer-coverage holes (E79) — last claim on the budget ──
  // Deck-level warns (no `card`), so the loop above skips them by construction;
  // they get their own pass, like the wincon floor. One swap clears the warn by
  // detector construction (coverage goes 0 → 1; it may degrade to a thin/fragile
  // info, which stays report-only — same no-re-detect-loop call as E77). The
  // added card must POSITIVELY classify as an answer to the missing class —
  // empty oracle text never satisfies the predicate.
  const coverageHoles = findings.filter(
    (f) => f.kind === 'answer-coverage' && f.severity === 'warn' && f.answerClass
  );
  for (const f of coverageHoles) {
    if (swaps >= MAX_COHERENCE_SWAPS) break;
    const answer = findCandidate((card) => {
      const profile = classifyAnswer(card);
      return !!profile?.answers.some(
        (a) => a.threat === f.answerClass || a.threat === 'any-permanent'
      );
    });
    const cut = answer ? weakestCut(new Set([answer.name]), answer) : null;
    if (!answer || !cut) continue;
    removeCard(cut.card, cut.category);
    commitAdd(answer);
    repairs.push({
      cut: cut.card.name,
      added: answer.name,
      reason: `${f.message} Added an answer.`,
    });
    swaps++;
  }

  if (swaps > 0) {
    logger.debug(
      `[DeckGen] Coherence repair: ${swaps} swap(s) — ${repairs
        .map((r) => `${r.cut} → ${r.added}`)
        .join('; ')}`
    );
  }
  return { repairs };
}
