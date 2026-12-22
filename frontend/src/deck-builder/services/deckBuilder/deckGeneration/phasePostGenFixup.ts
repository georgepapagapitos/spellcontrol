import { logger } from '@/lib/util/logger';
import { getByCardName } from '@/lib/cards/card-text';
import { evictionKeeper } from './evictionKeeper';
import type { ScryfallCard, DeckCategory, CoherenceRepair } from '@/deck-builder/types';
import {
  readsAsProtection,
  isFreeInteraction,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { type GenerationState, protectedMustIncludeNames } from './state';
import { isDemoted, takeLast } from './anotherTake';
import { stampRoleSubtypes, routeCardByType } from '../categorize';
import {
  constrainsToCollection,
  fitsSpellSlot,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { calculateCardPriority } from '../cardPicking';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { countedRoleOf } from '../commanderDeckAnalysis';
import { ROLE_LABEL } from './phaseRoleSurplusRebalance';
import { ownedShareGuard } from './ownedShareGuard';
import { recordFillSeat } from '../scryfallFill';
import type { BracketGuard } from '../bracketGuard';

/** 5a2: a filler is a card on at most this % of the commander's decks. */
const FILLER_INCLUSION_MAX = 5;
/** 5a2: the incoming card must be played this many points more than the filler. */
const FILLER_UPGRADE_POINTS = 20;

export interface PostGenFixupContext {
  /** Balanced-roles targets; role-deficit swaps (5a) are skipped when null. */
  roleTargets: Record<RoleKey, number> | null;
  /** Type-bucket swap-candidate lists (for the "similar cards" carousel) —
   *  mutated in place: a fixup swap's evicted card is appended under its
   *  type-bucket key. Undefined when swap-candidate collection is disabled. */
  swapCandidates: Record<string, ScryfallCard[]> | undefined;
  scryfallCardMap: Map<string, ScryfallCard>;
  /** Names the Combo Integrity Audit and Combo Floor added earlier THIS
   *  generation (E167) — position-based weakness treats a fresh add as
   *  last-in-array, i.e. the top eviction candidate by construction, so
   *  those adds need their own protection here on top of comboCardNames. */
  repairAddedNames: ReadonlySet<string>;
  /** The target bracket's ceilings, shared with the picks; absent when none binds. */
  bracketGuard?: BracketGuard;
}

export interface PostGenFixupResult {
  fixupSwaps: number;
  /** Every 5a/5b swap this pass applied, disclosed (T37 ethos: nothing moves
   *  silently) — was logger.debug-only before E167. */
  fixupRepairs: CoherenceRepair[];
}

/**
 * ── Post-Generation Fixup Pass (light touch) ──
 * Verbatim extraction from generateDeckInner. Only fixes critical gaps: roles
 * <=50% of target, dead CMC 1/2 slots. No-op unless EDHREC data is present
 * and balanced-roles is on.
 */
export function postGenFixupPhase(
  state: GenerationState,
  ctx: PostGenFixupContext
): PostGenFixupResult {
  const { roleTargets, swapCandidates, scryfallCardMap, repairAddedNames } = ctx;
  let fixupSwaps = 0;
  const fixupRepairs: CoherenceRepair[] = [];

  const { customization, collectionNames } = state.context;
  if (!(state.edhrecData && customization.balancedRoles)) {
    return { fixupSwaps, fixupRepairs };
  }

  const { categories, usedNames, bannedCards, currentRoleCounts, comboCardNames } = state;
  const { collectionStrategy } = state.cfg;

  const MAX_FIXUP_SWAPS = 5;

  const fixupMustIncludeSet = protectedMustIncludeNames(state);

  const keeps = evictionKeeper(state);
  const share = ownedShareGuard(state);

  // Helper: find the lowest-priority non-protected card matching a filter
  // Never evict lands — they have their own target and shouldn't be swapped for spells
  function findWeakestCard(
    filter?: (card: ScryfallCard, cat: DeckCategory) => boolean,
    incoming?: ScryfallCard
  ): { card: ScryfallCard; category: DeckCategory } | null {
    let weakest: { card: ScryfallCard; category: DeckCategory; priority: number } | null = null;
    for (const cat of Object.keys(categories) as DeckCategory[]) {
      if (cat === 'lands') continue;
      const cards = categories[cat];
      for (let i = cards.length - 1; i >= 0; i--) {
        const card = cards[i];
        if (fixupMustIncludeSet.has(card.name.toLowerCase())) continue;
        if (comboCardNames.has(card.name)) continue;
        // E167: the combo audit's/floor's OWN fresh adds this generation —
        // without this, a just-added combo piece is last-in-array (BY
        // CONSTRUCTION the top eviction candidate below) and gets cut the
        // same generation it was added.
        if (repairAddedNames.has(card.name)) continue;
        // Staples protected by NAME too (STAPLE_ROCK_NAMES), not just the
        // isStapleRock flag — that flag is only ever set on a copy THIS
        // generation's stapleManaRocksPhase itself adds; a staple picked
        // naturally from the EDHREC pool (the common case) arrives here
        // flagless (mirrors phaseRoleSurplusRebalance.ts's identical guard).
        if (card.isStapleRock || STAPLE_ROCK_NAMES.has(card.name)) continue;
        if (readsAsProtection(card) || isFreeInteraction(card)) continue;
        if (keeps(card, incoming)) continue; // E563
        if (filter && !filter(card, cat)) continue;
        // Position-based weakness is a pick-order proxy (iter-6
        // class); the protected set above neuters its worst failure — a
        // survival-blend rank is the upgrade path if fixup churn ever shows
        // up in a gate again.
        const priority = cards.length - i;
        if (!weakest || priority < weakest.priority) {
          weakest = { card, category: cat, priority };
        }
      }
    }
    return weakest ? { card: weakest.card, category: weakest.category } : null;
  }

  // An owned card of a role past its target is surplus, not a slot the price bar
  // guards: Sythis partial50 kept Far Wanderings (ramp 17 of 13) over Farewell,
  // and the surplus phase then cut Exploration (42%) to get back to the cap.
  const inSurplus = (card: ScryfallCard) => {
    const role = countedRoleOf(card);
    return !!role && !!roleTargets && (currentRoleCounts[role] ?? 0) > (roleTargets[role] ?? 0);
  };

  // Why a partial build let an unowned card take an owned one's slot, for the report.
  const overOwned = (weak: ScryfallCard, incoming: ScryfallCard) =>
    share.partial && share.owned(weak.name) && !share.owned(incoming.name)
      ? { overOwned: inSurplus(weak) ? ('surplus' as const) : ('better' as const) }
      : {};

  // E571: a partial build gives an owned card up for an unowned one only when
  // the unowned one is clearly better by the user's price bar (at 100%, never).
  // Otherwise the weakest card is the weakest UNOWNED one, and when there is
  // none the swap does not happen.
  function findWeakestFor(
    filter: (card: ScryfallCard, cat: DeckCategory) => boolean,
    incoming: ScryfallCard
  ) {
    const weak = findWeakestCard(filter, incoming);
    if (!weak || !share.costsShare(weak.card, incoming) || (!share.strict && inSurplus(weak.card)))
      return weak;
    return findWeakestCard((card, cat) => !share.owned(card.name) && filter(card, cat), incoming);
  }

  // Helper: remove a card from its category and update tracking
  function fixupRemoveCard(card: ScryfallCard, category: DeckCategory) {
    categories[category] = categories[category].filter((c) => c !== card);
    usedNames.delete(card.name);
    const role = countedRoleOf(card);
    if (role && currentRoleCounts[role] > 0) currentRoleCounts[role]--;
    if (state.gameChangerNames.has(card.name) && state.gameChangerCount.value > 0) {
      state.gameChangerCount.value--;
    }
  }

  // Helper: add a card to the appropriate category
  function fixupAddCard(card: ScryfallCard) {
    stampRoleSubtypes(card);
    const role = countedRoleOf(card);
    routeCardByType(card, categories);
    usedNames.add(card.name);
    // Later phases count this seat against the same ceilings.
    recordFillSeat(card, {
      bracketGuard: ctx.bracketGuard,
      gameChangerNames: state.gameChangerNames,
      gameChangerCount: state.gameChangerCount,
    });
    if (role) currentRoleCounts[role] = (currentRoleCounts[role] || 0) + 1;
  }

  // In owned-only modes, fixup swaps must never inject an unowned card —
  // restrict replacement candidates to cards the user owns.
  const ownedOnly = constrainsToCollection(collectionStrategy);
  const isOwnedCandidate = (name: string) => !ownedOnly || !notInCollection(name, collectionNames);

  // The target bracket's ceilings hold for a swap-in too (E1141: Opposition Agent
  // came in for a card draw gap in a bracket 1 deck). violatesUserCaps knows only
  // the player's Game Changer limit. Counted on the deck as it stands, so a card
  // an earlier pass cut no longer holds a place.
  const commanderNames = [state.context.commander, state.context.partnerCommander].flatMap((c) =>
    c ? [c.name] : []
  );
  function bracketRefuses(): (name: string) => boolean {
    const seated = ctx.bracketGuard?.recount([
      ...Object.values(categories)
        .flat()
        .map((c) => c.name),
      ...commanderNames,
    ]);
    return (name) => !!seated?.exceedsCeiling(name);
  }

  // Helper: find best EDHREC candidate for a role that's already fetched.
  // E-arena-leak: this pass had NO price/rarity/CMC/Arena/legality gate at
  // all (LIVE-CONFIRMED: Massacre Wurm/Farewell/Blasphemous Act/Goblin
  // Warchief/Skirk Prospector shipping past an explicit maxCardPrice, and
  // Ninja of the Deep Hours/Ingenious Infiltrator shipping past tinyLeaders'
  // CMC cap — a role-deficit swap-in was never vetted by cardPicking.ts's
  // pool filter or any other checked path). Unlike combo completion, this
  // is never a combo piece — the user's caps always win here.
  function findRoleCandidate(role: RoleKey): ScryfallCard | null {
    const overCeiling = bracketRefuses();
    const candidates = state
      .edhrecData!.cardlists.allNonLand.filter(
        (c) =>
          !usedNames.has(c.name) &&
          !bannedCards.has(c.name) &&
          scryfallCardMap.has(c.name) &&
          countedRoleOf(scryfallCardMap.get(c.name)!) === role &&
          // E525: allNonLand still carries utility lands (Nykthos has a ramp
          // role), and this swap fills a spell slot.
          fitsSpellSlot(scryfallCardMap.get(c.name)!) &&
          isOwnedCandidate(c.name) &&
          !overCeiling(c.name) &&
          !violatesUserCaps(scryfallCardMap.get(c.name)!, state.cfg, collectionNames)
      )
      .sort(
        (a, b) =>
          calculateCardPriority(b, state.cfg.brewLevel) -
          calculateCardPriority(a, state.cfg.brewLevel)
      )
      .sort(takeLast(state));
    // E571: under its owned share, an owned candidate of the role wins a tie:
    // it is taken unless the best candidate is clearly better by the price bar.
    // A take's demoted card wins no tie over a candidate that is not (E1116).
    const lastResort = (n: string) => isDemoted(state, n) && !isDemoted(state, candidates[0].name);
    const ownedPick = share.short()
      ? candidates.find((c) => share.owned(c.name) && !lastResort(c.name))
      : undefined;
    const pick =
      ownedPick &&
      share.ownedIsAsGood(
        scryfallCardMap.get(ownedPick.name)!,
        scryfallCardMap.get(candidates[0].name)!
      )
        ? ownedPick
        : candidates[0];
    return pick ? scryfallCardMap.get(pick.name)! : null;
  }

  // 5a: Critical Role Deficits (<=50% of target)
  if (roleTargets) {
    const roleKeys: RoleKey[] = ['ramp', 'removal', 'boardwipe', 'cardDraw'];
    for (const role of roleKeys) {
      if (fixupSwaps >= MAX_FIXUP_SWAPS) break;
      const target = roleTargets[role] ?? 0;
      const current = currentRoleCounts[role] ?? 0;
      if (target > 0 && current <= target * 0.5) {
        // Deficit-bound (E167): never queue more swaps than the deficit
        // itself needs — the old flat `Math.min(2, ...)` fired 2 swaps for a
        // 1-card deficit, and phaseRoleSurplusRebalance then had to trim the
        // resulting overage back down. Pure churn.
        const swapsForRole = Math.min(
          2,
          Math.max(0, target - current),
          MAX_FIXUP_SWAPS - fixupSwaps
        );
        const roleLabel = ROLE_LABEL[role];
        for (let i = 0; i < swapsForRole; i++) {
          const replacement = findRoleCandidate(role);
          if (!replacement) break;
          const weak = findWeakestFor((card) => countedRoleOf(card) !== role, replacement);
          if (!weak) break;
          fixupRemoveCard(weak.card, weak.category);
          fixupAddCard(replacement);
          fixupRepairs.push({
            cut: weak.card.name,
            added: replacement.name,
            reason: `Swapped ${weak.card.name} for ${replacement.name} to close a ${roleLabel} gap.`,
            ...overOwned(weak.card, replacement),
          });
          if (swapCandidates) {
            const key = `type:${(getFrontFaceTypeLine(weak.card) || 'unknown').split(' ')[0].toLowerCase()}`;
            if (!swapCandidates[key]) swapCandidates[key] = [];
            swapCandidates[key].push(weak.card);
          }
          fixupSwaps++;
        }
      }
    }
  }

  // 5a2 (E563): a role below its target, by any amount, takes the best missing
  // card of that role for a filler: an unkept card on 5% or less of the
  // commander's decks that is not the last card of its own role at or under
  // target, when the incoming card is played FILLER_UPGRADE_POINTS more. A pure
  // upgrade, so a deck whose cards are all real picks is untouched. 5a's trigger
  // (50% of target) never fired for Lathril once a staple was no longer cut for
  // a combo piece: removal sat at 5 of 8 beside Glacial Revelation (0%).
  if (roleTargets) {
    const pageInclusion = new Map(
      state.edhrecData!.cardlists.allNonLand.map((c) => [c.name, c.inclusion])
    );
    const inclusionOf = (card: ScryfallCard) => getByCardName(pageInclusion, card.name) ?? 0;
    for (const role of ['ramp', 'removal', 'boardwipe', 'cardDraw'] as RoleKey[]) {
      const target = roleTargets[role] ?? 0;
      while (fixupSwaps < MAX_FIXUP_SWAPS && (currentRoleCounts[role] ?? 0) < target) {
        const replacement = findRoleCandidate(role);
        if (!replacement) break;
        const weak = findWeakestFor((card) => {
          if (inclusionOf(card) > FILLER_INCLUSION_MAX) return false;
          const own = countedRoleOf(card);
          const lastOfOwn =
            own && (currentRoleCounts[own] ?? 0) <= Math.min(1, roleTargets[own] ?? 0);
          return own !== role && !lastOfOwn;
        }, replacement);
        if (!weak) break;
        if (inclusionOf(replacement) < inclusionOf(weak.card) + FILLER_UPGRADE_POINTS) break;
        fixupRemoveCard(weak.card, weak.category);
        fixupAddCard(replacement);
        fixupRepairs.push({
          cut: weak.card.name,
          added: replacement.name,
          reason: `Swapped ${weak.card.name} for ${replacement.name} to close a ${ROLE_LABEL[role]} gap.`,
          ...overOwned(weak.card, replacement),
        });
        if (swapCandidates) {
          const key = `type:${(getFrontFaceTypeLine(weak.card) || 'unknown').split(' ')[0].toLowerCase()}`;
          (swapCandidates[key] ??= []).push(weak.card);
        }
        fixupSwaps++;
      }
    }
  }

  // 5b: Dead CMC Slots (zero cards at CMC 1 or 2)
  if (!customization.tinyLeaders) {
    for (const targetCmc of [1, 2]) {
      if (fixupSwaps >= MAX_FIXUP_SWAPS) break;
      const cardsAtCmc = Object.values(categories)
        .flat()
        .filter((c) => (c.cmc ?? 0) === targetCmc).length;
      if (cardsAtCmc === 0) {
        const cmcCounts: Record<number, number> = {};
        for (const cards of Object.values(categories)) {
          for (const card of cards) {
            cmcCounts[card.cmc ?? 0] = (cmcCounts[card.cmc ?? 0] || 0) + 1;
          }
        }
        const overfullEntry = Object.entries(cmcCounts)
          .filter(([cmc]) => Number(cmc) !== targetCmc)
          .sort(([, a], [, b]) => b - a)[0];
        if (overfullEntry) {
          const overfullCmc = Number(overfullEntry[0]);
          const overCeiling = bracketRefuses();
          const candidates = state
            .edhrecData!.cardlists.allNonLand.filter(
              (c) =>
                !usedNames.has(c.name) &&
                !bannedCards.has(c.name) &&
                scryfallCardMap.has(c.name) &&
                fitsSpellSlot(scryfallCardMap.get(c.name)!) &&
                isOwnedCandidate(c.name) &&
                !overCeiling(c.name) &&
                (scryfallCardMap.get(c.name)!.cmc ?? 0) === targetCmc &&
                // E-arena-leak: same missing gate as findRoleCandidate above.
                !violatesUserCaps(scryfallCardMap.get(c.name)!, state.cfg, collectionNames)
            )
            .sort(
              (a, b) =>
                calculateCardPriority(b, state.cfg.brewLevel) -
                calculateCardPriority(a, state.cfg.brewLevel)
            )
            .sort(takeLast(state));
          if (candidates.length > 0) {
            const replacement = scryfallCardMap.get(candidates[0].name)!;
            const weak = findWeakestFor((card) => (card.cmc ?? 0) === overfullCmc, replacement);
            if (weak) {
              fixupRemoveCard(weak.card, weak.category);
              fixupAddCard(replacement);
              fixupRepairs.push({
                cut: weak.card.name,
                added: replacement.name,
                reason: `Swapped ${weak.card.name} for ${replacement.name} to fill your ${targetCmc}-mana curve.`,
                ...overOwned(weak.card, replacement),
              });
              if (swapCandidates) {
                const key = `type:${(getFrontFaceTypeLine(weak.card) || 'unknown').split(' ')[0].toLowerCase()}`;
                if (!swapCandidates[key]) swapCandidates[key] = [];
                swapCandidates[key].push(weak.card);
              }
              fixupSwaps++;
            }
          }
        }
      }
    }
  }

  if (fixupSwaps > 0) {
    logger.debug(`[DeckGen] Fixup pass: ${fixupSwaps} swap(s) applied`);
  }

  return { fixupSwaps, fixupRepairs };
}
