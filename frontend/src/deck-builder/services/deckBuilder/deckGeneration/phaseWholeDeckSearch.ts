// E513: the whole-deck search as a generation phase. On unless
// `customization.wholeDeckSearch` is false (wholeDeckSearchStep.ts decides).
//
// Runs once, after the last phase that changes the deck (the post-refresh
// bracket reconvergence) and BEFORE the build report is assembled, so every
// count, combo list, provenance line and disclosure after it is the
// generator's own, computed for the final list. The search itself
// (deckObjective/optimizer.ts) makes at most a few 1:1 swaps within a slot
// class (a spell for a spell, a land for a land: no land into a spell slot,
// E485) and 2:2 combo seatings, each inside its trust region, and says why.
//
// The candidates are every card this generation fetched (the EDHREC pool,
// the fills and the owned cards it resolved) that clears the gates the
// pick-time path enforces and the objective doesn't know about: the phases' own vetoes
// (state.bannedCards, so a card a repair cut for a reason that still holds
// isn't swapped back), the salt cap, the synergy-dependency gate and the CMC
// cap. The objective checks the rest (identity, legality, bans, rarity,
// price and budget, Arena, the owned-card rules, bracket ceilings and the
// combo floor) on every move.
//
// An owned-card rule the generator shipped relaxed and disclosed (an unowned
// card in an owned-only build, a partial build under its share) is left as it
// is: the search is never stricter than the generator (E513 round 3).
import type { DetectedCombo, Pacing, ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import { routeCardByType, stampRoleSubtypes } from '../categorize';
import { countedRoleOf } from '../commanderDeckAnalysis';
import { exceedsCmcCap } from '../deckFilters';
import { createObjectiveContext } from '../deckObjective';
import { cardIneligibility, checkConstraints } from '../deckObjective/constraints';
import { isBasicLand, isLandCard } from '../deckObjective/context';
import { MAX_SWAPS, fastGains, repairSlotOf, type AppliedSwap } from '../deckObjective/optimizer';
import { optimizeDeckAsync } from '../deckObjective/optimizerAsync';
import { discover, labelFor, type DiscoveryPick } from '../deckObjective/discovery';
import { countRoles } from '../deckObjective/trustRegion';
import type { ObjectiveContext, ObjectiveDeck } from '../deckObjective/types';
import { edhrecRowsFrom } from '../deckObjective/panelDump';
import { combosEarn } from '../deckObjective/terms/combos';
import { markBanned, type GenerationState } from './state';
import { isDemoted } from './anotherTake';
import {
  SEARCH_PROGRESS_MESSAGE,
  SEARCH_PROGRESS_PERCENT,
  SEARCH_PROGRESS_SPAN,
} from './searchProgress';
import { swapReasonLine, swapSentences } from './swapCopy';

/**
 * Cap on the search's WORK time (the waits that let the page paint don't
 * count, so a busy phone isn't cut short by its own yields). The slowest deck
 * of the standard panel needs about 10 s of work on a desktop, so this never
 * bites there; a phone several times slower is stopped at the cap with the
 * swaps it has, each valid on its own and disclosed as usual.
 */

/**
 * The E515 discovery slot is on unless a build says false (default since its
 * pairwise gate passed: 4 improved, 0 regressed over 59 decks, 2026-10-07).
 */
export function discoveryEnabled(customization: { discoveryPicks?: boolean }): boolean {
  return customization.discoveryPicks !== false;
}

export const SEARCH_TIME_BUDGET_MS = 15_000;

/** The ownership checks. */
const OWNED_RULES = new Set(['collection', 'owned-share']);

/** What the phase needs besides the state (commanders, customization, color
 *  identity and the owned names come from state.context). */
export interface WholeDeckSearchInput {
  roleTargets: Record<string, number> | null;
  pacing?: Pacing;
  detectedCombos: DetectedCombo[] | undefined;
  scryfallCardMap: ReadonlyMap<string, ScryfallCard>;
  isSaltBlocked?: (name: string) => boolean;
  cardAllowed?: (card: ScryfallCard) => boolean;
  maxCmc: number | null;
  /** Owned cards by collection name (the generator's resolveOwned). */
  resolveOwned?: (names: string[]) => Promise<Map<string, ScryfallCard>>;
  /** The cards the generator's role-surplus rebalance cut: the roles it trimmed stay trimmed. */
  surplusCuts?: readonly string[];
  /** E1046: budget convergence kept the deck's staples over its budget. */
  keepStaples?: boolean;
  /** Overrides SEARCH_TIME_BUDGET_MS (tests). */
  timeBudgetMs?: number;
  /** Overrides the optimizer's swap cap (tests). */
  maxSwaps?: number;
}

/** One swap as the build report records a swap: what left, what came in, and why. */
export interface WholeDeckSwapRecord {
  cut: string;
  added: string;
  reason: string;
  /** E515: the link that earned a discovery pick its slot; absent on a search swap. */
  discovery?: string;
  /** E1134: the deck cards the reason names besides cut and added. A later
   *  phase can cut one, so the report checks them against the final deck. */
  cites?: string[];
  /** E1134: the reason (and a discovery pick's link) told again naming only
   *  the cards `has` finds. Lives in memory only: reportFields strips it. */
  retell?: (has: (name: string) => boolean) => { reason: string; discovery?: string };
}

export interface WholeDeckSearchResult {
  swaps: WholeDeckSwapRecord[];
  /** One line for the report; undefined when the search changed nothing. */
  note: string | undefined;
  /** Why the search ended; 'time' means it hit SEARCH_TIME_BUDGET_MS. */
  stoppedBy?: string;
}

/** The swap's reasons as the report states them (swapCopy.ts). */
export function reasonLine(s: AppliedSwap): string {
  return swapReasonLine(s);
}

/** A discovery pick's reason: its link first, then what it replaced and why
 *  that was filler. With no link left to name (E1134), it starts at the play rate. */
export function discoveryReason(
  p: Pick<DiscoveryPick, 'label' | 'inclusion' | 'rank' | 'cut'>
): string {
  const played =
    p.inclusion === null
      ? "is not in this commander's decks"
      : `is in ${Math.round(p.inclusion)}% of this commander's decks`;
  return `Discovery pick${p.label ? `: ${p.label}` : ''}. It ${played} but ranks ${p.rank ?? 'unranked'} on EDHREC overall. ${p.cut.name} was filler.`;
}

/** A search swap's record, with the cards its reason names and a way to retell it. */
function searchRecord(s: AppliedSwap, cut: string, added: string): WholeDeckSwapRecord {
  return {
    cut,
    added,
    reason: swapReasonLine(s),
    cites: swapSentences(s).cites,
    retell: (has) => ({ reason: swapReasonLine(s, has) }),
  };
}

/** A discovery pick's record: its link names the partners labelFor shows. */
export function discoveryRecord(p: DiscoveryPick): WholeDeckSwapRecord {
  return {
    cut: p.cut.name,
    added: p.card.name,
    reason: discoveryReason(p),
    discovery: p.label,
    cites: [...new Set(p.links.slice(0, 3).map((l) => l.partner))],
    retell: (has) => {
      const label = labelFor(p.links.filter((l) => has(l.partner)));
      return { reason: discoveryReason({ ...p, label }), discovery: label };
    },
  };
}

export async function wholeDeckSearchPhase(
  state: GenerationState,
  input: WholeDeckSearchInput
): Promise<WholeDeckSearchResult> {
  const {
    commander,
    partnerCommander,
    customization: cz,
    colorIdentity,
    collectionNames,
  } = state.context;
  if (!state.edhrecData || !commander) return { swaps: [], note: undefined };
  const commanders = [commander, partnerCommander].filter((c): c is ScryfallCard => c != null);
  const seed = { commanders, cards: Object.values(state.categories).flat() };
  const rows = edhrecRowsFrom(state.edhrecData);
  const globalRank = new Map<string, number>();
  for (const name of rows.keys()) {
    const rank = input.scryfallCardMap.get(name)?.edhrec_rank;
    if (rank) globalRank.set(name, rank);
  }
  const ctx = createObjectiveContext({
    colorIdentity,
    customization: cz,
    allowPreviewCards: state.cfg.allowPreviewCards,
    edhrec: rows,
    roleTargets: input.roleTargets ?? {},
    roleOf: countedRoleOf,
    pacing: input.pacing,
    combos: input.detectedCombos ?? [],
    liftPools: state.liftSeedPools,
    globalRank,
    ownedNames: cz.collectionMode && collectionNames ? collectionNames : undefined,
    gameChangerNames: state.gameChangerNames,
  });
  // A take's demoted card (E1116) is never brought in; one the deck holds stays a candidate.
  const seated = new Set(seed.cards.map((c) => c.name));
  const passesGates = (c: ScryfallCard) =>
    !state.bannedCards.has(c.name) &&
    (seated.has(c.name) || !isDemoted(state, c.name)) &&
    !input.isSaltBlocked?.(c.name) &&
    (input.cardAllowed?.(c) ?? true) &&
    !exceedsCmcCap(c, input.maxCmc);
  const candidates = [...input.scryfallCardMap.values()].filter(passesGates);
  // A face-name collision the generator shipped is left alone too (a SOFT
  // invariant it already reports); a move may only not add one.
  // An ownership rule the generator shipped relaxed, and disclosed (the
  // collectionRelaxedNames of an owned-only build, the gap under a partial
  // share), is left as it is: the search is never stricter than the generator.
  // Its improving swaps still run, and may not make the shortfall worse.
  const leave = new Set(
    checkConstraints(seed, ctx)
      .filter((v) => OWNED_RULES.has(v.check) || v.check === 'face-name-collision')
      .map((v) => v.check)
  );
  const offPage = await ownedExtraCandidates(
    state,
    seed,
    ctx,
    input,
    candidates,
    passesGates,
    leave
  );
  // The discovery slot (E515) draws from the cards this generation fetched,
  // not from the owned cards fetched only to repair a rule.
  const discoveryPool = [...candidates];
  candidates.push(...offPage.values());
  // The generator's own protections: must-includes (the customization's are
  // the search's too), a partial build's owned quota, and the off-page cards
  // a build-around seed brought in (E1116). The page has no inclusion for
  // those, so the search read them as the deck's weakest cards and spent its
  // swaps cutting the package the player asked for (Yuriko's mill cards).
  const locks = [
    ...seed.cards
      .filter(
        (c) =>
          c.isMustInclude ||
          state.cfg.ownedQuotaProtects?.(c.name) ||
          state.seedAdmitInclusion?.has(c.name)
      )
      .map((c) => c.name),
    ...landSeatedSpells(state.categories),
  ];
  // A role the rebalance trimmed (a disclosed conversion) is capped at the
  // count it left: the search may not fill it again.
  const seedRoles = countRoles(seed, countedRoleOf);
  const roleCeilings: Record<string, number> = {};
  for (const name of input.surplusCuts ?? []) {
    const role = countedRoleOf(input.scryfallCardMap.get(name) ?? ({ name } as ScryfallCard));
    if (role) roleCeilings[role] = seedRoles[role] ?? 0;
  }
  // Waits for the page every few dozen ms of work and reports how far along it
  // is, from the step's own percent toward (not to) the next milestone.
  let shown = SEARCH_PROGRESS_PERCENT;
  const result = await optimizeDeckAsync(
    seed,
    candidates,
    ctx,
    {
      locks,
      leave,
      offPageOwned: new Set(offPage.keys()),
      landUpgrades: !!ctx.ownedNames,
      keepStaples: input.keepStaples,
      trust: { roleCeilings },
      timeBudgetMs: input.timeBudgetMs ?? SEARCH_TIME_BUDGET_MS,
      ...(input.maxSwaps !== undefined ? { maxSwaps: input.maxSwaps } : {}),
    },
    (beat) => {
      const done = Math.max(beat.evaluations / beat.maxEvaluations, beat.swaps / MAX_SWAPS);
      const pct =
        SEARCH_PROGRESS_PERCENT +
        Math.min(SEARCH_PROGRESS_SPAN, Math.floor(done * SEARCH_PROGRESS_SPAN));
      if (pct > shown) {
        shown = pct;
        state.context.onProgress?.(SEARCH_PROGRESS_MESSAGE, pct);
      }
    }
  );

  const byName = new Map(
    [...seed.cards, ...candidates, ...result.deck.cards].map((c) => [c.name, c])
  );
  const records = applySearchSwaps(state, result.swaps, byName);
  // E515: the discovery slot, after the search, on the list it left.
  let discoveryNote = '';
  if (discoveryEnabled(cz)) {
    const found = discover(result.deck, discoveryPool, ctx, {
      locks,
      trust: { roleCeilings },
      exclude: new Set(result.swaps.flatMap((s) => s.out)),
    });
    for (const p of found.picks) {
      removeFromDeck(state, p.cut.name);
      addToDeck(state, p.card);
      records.push(discoveryRecord(p));
    }
    if (found.picks.length > 0)
      discoveryNote = `${result.swaps.length > 0 ? ' ' : ''}Discovery picks: ${found.picks.map((p) => `${p.card.name} for ${p.cut.name} (${p.label})`).join('; ')}.`;
  }
  const searchNote =
    result.swaps.length === 0
      ? ''
      : `A whole-deck check made ${result.swaps.length} swap${result.swaps.length === 1 ? '' : 's'}: ${result.swaps
          .map((s) => `${s.in.join(' + ')} for ${s.out.join(' + ')}`)
          .join(
            '; '
          )}.${result.stoppedBy === 'time' ? ' It ran out of time and may have missed some.' : ''}`;
  const note = records.length === 0 ? undefined : `${searchNote}${discoveryNote}`.trim();
  return { swaps: records, note, stoppedBy: result.stoppedBy };
}

/**
 * The spell // land MDFCs the generator seated in the lands category. The
 * search reads a card by its front face, so it would trade one for a spell and
 * deliver a land short of the plan (nightly 2026-10-07..09: Bala Ged Recovery
 * and Song-Mad Treachery cut for spells). Locked, so the land count holds.
 */
export function landSeatedSpells(categories: GenerationState['categories']): string[] {
  return categories.lands.filter((c) => !isLandCard(c)).map((c) => c.name);
}

/**
 * Applies the search's swaps to the generator's categories, in order. A swap
 * may cut a card an earlier swap seated (Aetherize -> Devastation Tide, then
 * Devastation Tide -> Covert Technician), so the incoming card is looked up in
 * everything the search could seat, not in the final list, where that middle
 * card no longer is. Looking it up in the final list skipped the first swap's
 * cut and shipped 101 cards (nightly 2026-10-09, Yuriko kitchen-sink).
 */
export function applySearchSwaps(
  state: GenerationState,
  swaps: readonly AppliedSwap[],
  byName: ReadonlyMap<string, ScryfallCard>
): WholeDeckSwapRecord[] {
  const records: WholeDeckSwapRecord[] = [];
  for (const s of swaps) {
    s.out.forEach((outName, j) => {
      const inCard = byName.get(s.in[j]);
      if (!inCard) return;
      removeFromDeck(state, outName);
      addToDeck(state, inCard);
      records.push(searchRecord(s, outName, inCard.name));
    });
  }
  return records;
}

/** Owned replacements per slot a repair needs, and for any slot: enough to
 *  choose from, few enough that the search stays quick. */
const OWNED_PER_SLOT = 12;
export const OWNED_ANY_SLOT = 24;
/** Owned nonbasic lands kept, the most played first. */
const OWNED_LANDS = 30;
/** Owned spells a collection build always weighs, the page's most played first,
 *  then EDHREC's: the count Coach's Cuts lane scores (MAX_CANDIDATES in
 *  lib/coach/coach-cut-swaps.ts), so Coach finds no owned card the search never saw. */
export const OWNED_BROWSE = 150;

/**
 * The owned cards the page doesn't rank, by name, that the search may seat
 * (E509). Lands are always resolved in a collection build: the generator meets
 * a land only through the page's land list, so an owned dual or utility land is
 * otherwise out of reach (the most played OWNED_LANDS are kept). Spells: while
 * the list breaks a rule the search repairs (an ownership rule the generator left
 * relaxed is not one, but a Game Changer ceiling in an owned-only build is, and
 * its replacement has to be owned), the most played (EDHREC rank) of each slot the
 * cards to replace fill (their counted role, a protection piece), plus the most
 * played of any slot. Otherwise it fetches the OWNED_BROWSE most played, the
 * cards Coach weighs, and keeps the ones that add most here plus every combo
 * piece: a Zo-Zu build seated Kiki-Jiki and never saw the owned Zealous
 * Conscripts that completes it, then Coach offered it as the deck's best swap.
 */
export async function ownedExtraCandidates(
  state: GenerationState,
  seed: ObjectiveDeck,
  ctx: ObjectiveContext,
  input: WholeDeckSearchInput,
  fetchedAlready: readonly ScryfallCard[],
  passesGates: (c: ScryfallCard) => boolean,
  leave: ReadonlySet<string>
): Promise<Map<string, ScryfallCard>> {
  const out = new Map<string, ScryfallCard>();
  const owned = ctx.ownedNames;
  if (!input.resolveOwned || !owned) return out;
  const broken = checkConstraints(seed, ctx).filter((v) => !leave.has(v.check));
  const { colorIdentity, collectionPool } = state.context;
  const known = new Set([...fetchedAlready, ...seed.cards].map((c) => c.name));
  // A land by its front face, as the search reads it (an MDFC spell is a spell).
  const isLandEntry = (c: { typeLine?: string }) =>
    /\bLand\b/.test((c.typeLine ?? '').split(' // ')[0]);
  const browse = broken.length === 0;
  const inIdentity = (collectionPool ?? []).filter(
    (c) =>
      !known.has(c.name) &&
      !state.bannedCards.has(c.name) &&
      !isDemoted(state, c.name) &&
      c.colorIdentity.every((x) => colorIdentity.includes(x))
  );
  const inclusion = (name: string) =>
    ctx.edhrec.get(name)?.inclusion ?? ctx.edhrec.get(frontFaceName(name))?.inclusion ?? 0;
  const rest = browse
    ? [
        ...inIdentity.filter(isLandEntry),
        ...inIdentity
          .filter((c) => !isLandEntry(c))
          .sort(
            (a, b) =>
              inclusion(b.name) - inclusion(a.name) ||
              (a.edhrecRank ?? Infinity) - (b.edhrecRank ?? Infinity) ||
              (a.name < b.name ? -1 : 1)
          )
          .slice(0, OWNED_BROWSE),
      ]
    : inIdentity;
  if (rest.length === 0) return out;
  // The cards a repair takes out: the unowned ones a violation names, or,
  // under an owned share, every unowned spell.
  const named = new Set(broken.flatMap((v) => v.cards));
  const shareBroken = broken.some((v) => v.check === 'owned-share');
  const isOwned = (c: ScryfallCard) => owned.has(c.name) || owned.has(frontFaceName(c.name));
  const toReplace = seed.cards.filter(
    (c) => named.has(c.name) || (shareBroken && !isLandCard(c) && !isOwned(c))
  );
  const slotKey = (c: ScryfallCard) =>
    isLandCard(c) ? 'land' : (repairSlotOf(c, ctx, countedRoleOf) ?? 'any');
  const needed = new Set(toReplace.map(slotKey));

  const fetched = await input.resolveOwned(rest.map((c) => c.name));
  const fits = [...new Set(fetched.values())]
    .filter((c) => !known.has(c.name) && passesGates(c) && !cardIneligibility(c, ctx))
    .sort(
      (a, b) =>
        (a.edhrec_rank ?? Infinity) - (b.edhrec_rank ?? Infinity) || (a.name < b.name ? -1 : 1)
    );
  // Browsing, the search re-scores every candidate each step, so it is handed
  // the OWNED_ANY_SLOT spells that add the most to this list (the optimizer's
  // own estimate, once) and every piece of a combo the context names: a piece
  // gains little alone (Zealous Conscripts comes in beside Kiki-Jiki, as a pair).
  // All OWNED_BROWSE cost a deck score each per step: 14 of the 33 coll33 rows
  // ran out of the app's search clock, against 2.
  // Pieces ride along only where a finished combo earns something (combosEarn).
  const comboPieces = new Set(
    combosEarn(ctx.customization) ? (ctx.combos ?? []).flatMap((x) => x.cards) : []
  );
  const browseKeep = browse
    ? (() => {
        const spells = fits.filter((c) => !isLandCard(c) && !comboPieces.has(c.name));
        const gain = fastGains(seed, spells, ctx);
        return new Set(
          spells
            .sort((a, b) => gain.get(b.name)! - gain.get(a.name)! || (a.name < b.name ? -1 : 1))
            .slice(0, OWNED_ANY_SLOT)
            .map((c) => c.name)
        );
      })()
    : null;
  const perSlot = new Map<string, number>();
  let anySlot = 0;
  let lands = 0;
  for (const c of fits) {
    if (isLandCard(c)) {
      if (isBasicLand(c) || lands >= OWNED_LANDS) continue;
      lands++;
      out.set(c.name, c);
      continue;
    }
    if (browseKeep) {
      if (browseKeep.has(c.name) || comboPieces.has(c.name)) out.set(c.name, c);
      continue;
    }
    const k = slotKey(c);
    const n = perSlot.get(k) ?? 0;
    const keepForSlot = needed.has(k) && n < OWNED_PER_SLOT;
    const keepForAny = anySlot < OWNED_ANY_SLOT;
    if (!keepForSlot && !keepForAny) continue;
    if (keepForSlot) perSlot.set(k, n + 1);
    else anySlot++;
    out.set(c.name, c);
  }
  return out;
}

function removeFromDeck(state: GenerationState, name: string): void {
  for (const cards of Object.values(state.categories)) {
    const i = cards.findIndex((c) => c.name === name);
    if (i < 0) continue;
    const [card] = cards.splice(i, 1);
    state.usedNames.delete(card.name);
    if (card.name.includes(' // ')) state.usedNames.delete(frontFaceName(card.name));
    const role = getCardRole(card.name);
    if (role && state.currentRoleCounts[role] > 0) state.currentRoleCounts[role]--;
    if (card.isGameChanger || state.gameChangerNames.has(card.name)) {
      state.gameChangerCount.value = Math.max(0, state.gameChangerCount.value - 1);
    }
    // Nothing after this phase re-picks, but the veto keeps the record true.
    markBanned(state, card.name);
    return;
  }
}

function addToDeck(state: GenerationState, card: ScryfallCard): void {
  stampRoleSubtypes(card);
  if (state.gameChangerNames.has(card.name)) {
    card.isGameChanger = true;
    state.gameChangerCount.value++;
  }
  routeCardByType(card, state.categories);
  state.usedNames.add(card.name);
  if (card.name.includes(' // ')) state.usedNames.add(frontFaceName(card.name));
  const role = getCardRole(card.name);
  if (role) state.currentRoleCounts[role] = (state.currentRoleCounts[role] ?? 0) + 1;
}
