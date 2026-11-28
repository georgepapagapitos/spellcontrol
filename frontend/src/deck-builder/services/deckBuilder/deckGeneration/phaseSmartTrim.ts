import type { ScryfallCard, DeckCategory } from '@/deck-builder/types';
import { evictionKeeper } from './evictionKeeper';
import type { RoleKey } from '@/deck-builder/services/tagger/client';
import {
  readsAsProtection,
  isFreeInteraction,
  validateCardRole,
} from '@/deck-builder/services/tagger/client';
import type { GenerationState } from './state';
import { countAllCards } from './state';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { calculateCardPriority, STAPLE_INCLUSION_BAR } from '../cardPicking';
import { buildInclusionIndex, lookupInclusion } from '../commanderDeckAnalysis';
import {
  MUST_INCLUDE_BOOST,
  LAND_PROTECTION_BOOST,
  COMBO_TRIM_BOOST,
  ROLE_DEFICIT_TRIM_BOOST,
  ROLE_SURPLUS_TRIM_PENALTY,
  STAPLE_PROTECTION_BOOST,
  PROTECTION_PIECE_BOOST,
  FREE_INTERACTION_BOOST,
} from './trimResistanceConstants';

// ── Smart Trim: priority-aware, role-aware, combo-aware ──
// Verbatim extraction from generateDeckInner. Resistance formula lives in
// computeTrimResistance below (module-scope, unit-tested independently of
// this orchestration — moved here since this pass is its only caller;
// re-exported from deckGenerator.ts so deckGenerator.notes.test.ts keeps
// importing from the stable public API).

/**
 * E1063: each card's place in its bucket, most valuable first (0 survives
 * longest), by EDHREC priority on the commander's page. The trim used to read
 * a card's position in the bucket as its priority, but a bucket fills one type
 * pass after another, so its tail is the last pass, not the weakest cards:
 * Yuriko's trim cut Scroll Rack (35%, the artifact pass) ahead of 23% cards
 * the instant and sorcery passes had seated before it. A card the page does not
 * list ranks at the bucket's average (the surplus pass's fallback: an unlisted
 * card is not a weak one), and ties keep the bucket's order.
 */
export function valueRanks(
  cards: readonly ScryfallCard[],
  priorityOf: (card: ScryfallCard) => number | undefined
): number[] {
  const priorities = cards.map(priorityOf);
  const listed = priorities.filter((p): p is number => p !== undefined);
  const average = listed.length ? listed.reduce((sum, p) => sum + p, 0) / listed.length : 0;
  const bestFirst = cards
    .map((_, index) => index)
    .sort((a, b) => (priorities[b] ?? average) - (priorities[a] ?? average) || a - b);
  const places = new Array<number>(cards.length);
  bestFirst.forEach((cardIndex, place) => {
    places[cardIndex] = place;
  });
  return places;
}

/**
 * Per-card trim resistance for the Smart Trim pass: higher survives, lower
 * gets cut first. The card's place in its category is the base signal
 * (`positionIndex`: 0 for the card to keep longest, see valueRanks);
 * must-includes, staple rocks, lands (up to the land target), combo pieces,
 * and role-deficit cards all add protection, while role surplus
 * (>= target+3) subtracts it.
 */
export function computeTrimResistance(
  card: ScryfallCard,
  positionIndex: number,
  categoryLength: number,
  category: DeckCategory,
  comboCardNames: ReadonlySet<string>,
  roleTargets: Record<RoleKey, number> | null,
  currentRoleCounts: Record<RoleKey, number>,
  /** The card's inclusion (%) on the commander's own EDHREC page. */
  inclusion = 0,
  /** E563: evictionKeeper's reading (a tutor, a combo-line piece, a last answer). */
  kept = false
): number {
  let resistance = categoryLength - positionIndex;

  // E532: a staple outlasts filler. The type passes now seat staples past a
  // role cap, so they sit at the tail of an over-target role and read as the
  // first cut: Meren lost Skullclamp (59.6%) here, silently.
  if (inclusion >= STAPLE_INCLUSION_BAR || kept) resistance += STAPLE_PROTECTION_BOOST;

  if (card.isMustInclude) {
    resistance += MUST_INCLUDE_BOOST;
  }
  // By NAME as well as the flag, like every other phase: `isStapleRock` only
  // marks a rock the staple phase force-included, so a Sol Ring the type
  // passes picked on their own carried no flag and Smart Trim could cut it.
  if (card.isStapleRock || STAPLE_ROCK_NAMES.has(card.name)) {
    resistance += STAPLE_PROTECTION_BOOST;
  }
  if (readsAsProtection(card)) {
    resistance += PROTECTION_PIECE_BOOST;
  }
  if (isFreeInteraction(card)) {
    resistance += FREE_INTERACTION_BOOST;
  }
  if (category === 'lands' && !card.isMustInclude) {
    resistance += LAND_PROTECTION_BOOST;
  }
  if (comboCardNames.has(card.name)) {
    resistance += COMBO_TRIM_BOOST;
  }
  if (roleTargets) {
    const role = validateCardRole(card);
    if (role) {
      const target = roleTargets[role] ?? 0;
      const current = currentRoleCounts[role] ?? 0;
      if (current <= target) {
        resistance += ROLE_DEFICIT_TRIM_BOOST;
      } else if (current >= target + 3) {
        resistance += ROLE_SURPLUS_TRIM_PENALTY;
      }
    }
  }

  return resistance;
}

export interface SmartTrimContext {
  /** Deck's final card-count target (commander-count-adjusted format size). */
  targetDeckSize: number;
  /** Planned land count (targets.lands) — the trim never cuts below it. */
  landTarget: number;
  /** Balanced-roles targets; null when the toggle is off (deficit/surplus
   *  boosts are skipped in computeTrimResistance in that case). */
  roleTargets: Record<RoleKey, number> | null;
}

/**
 * Trims the deck down to targetDeckSize when generation overshot, in
 * ascending trim-resistance order (weakest first), respecting a land-trim
 * budget so the mana base never gets cut below its target. No-op when the
 * deck isn't over size.
 */
export function smartTrimPhase(state: GenerationState, ctx: SmartTrimContext): void {
  const { targetDeckSize, landTarget, roleTargets } = ctx;
  const { categories, comboCardNames, currentRoleCounts } = state;

  const currentCount = countAllCards(state);
  if (currentCount > targetDeckSize) {
    const pageInclusion = state.edhrecData ? buildInclusionIndex(state.edhrecData) : new Map();
    const pagePriority = new Map<string, number>();
    for (const c of state.edhrecData?.cardlists.allNonLand ?? []) {
      pagePriority.set(c.name, calculateCardPriority(c, state.cfg.brewLevel));
    }
    const keeps = evictionKeeper(state);
    const trimCandidates: { card: ScryfallCard; category: DeckCategory; trimResistance: number }[] =
      [];

    // Protect lands: calculate how many non-must-include lands we can afford to trim
    const currentLandCount = categories.lands.length;
    const landTrimBudget = Math.max(0, currentLandCount - landTarget);

    for (const cat of Object.keys(categories) as DeckCategory[]) {
      const cards = categories[cat];
      // Lands keep the land generator's order; spells are placed by value.
      const places =
        cat === 'lands'
          ? null
          : valueRanks(cards, (card) => lookupInclusion(pagePriority, card.name));
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const resistance = computeTrimResistance(
          card,
          places ? places[i] : i,
          cards.length,
          cat,
          comboCardNames,
          roleTargets,
          currentRoleCounts,
          lookupInclusion(pageInclusion, card.name),
          keeps(card)
        );
        trimCandidates.push({ card, category: cat, trimResistance: resistance });
      }
    }

    // Sort ascending: lowest resistance = first to trim
    trimCandidates.sort((a, b) => a.trimResistance - b.trimResistance);

    const excess = currentCount - targetDeckSize;
    // Respect the land trim budget: don't trim more lands than we can afford
    const toRemove: typeof trimCandidates = [];
    let landsTrimmed = 0;
    for (const candidate of trimCandidates) {
      if (toRemove.length >= excess) break;
      if (candidate.category === 'lands' && !candidate.card.isMustInclude) {
        if (landsTrimmed >= landTrimBudget) continue; // skip — would go below land target
        landsTrimmed++;
      }
      toRemove.push(candidate);
    }

    // Build removal sets per category for efficient filtering
    const removeByCategory = new Map<DeckCategory, Set<ScryfallCard>>();
    for (const { card, category } of toRemove) {
      if (!removeByCategory.has(category)) removeByCategory.set(category, new Set());
      removeByCategory.get(category)!.add(card);
    }

    // Apply removals
    for (const [cat, removeSet] of removeByCategory) {
      categories[cat] = categories[cat].filter((c) => !removeSet.has(c));
    }

    // Update role counts for trimmed role cards
    if (roleTargets) {
      for (const { card } of toRemove) {
        const role = validateCardRole(card);
        if (role && currentRoleCounts[role] > 0) {
          currentRoleCounts[role]--;
        }
      }
    }
  }
}
