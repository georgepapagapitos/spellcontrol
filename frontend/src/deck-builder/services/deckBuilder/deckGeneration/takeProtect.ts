// E1116: what another take keeps of the last build, kept the way a lock is.
//
// The last build's staples (at or above the staple bar on this build's page,
// as `resolveTake` read them), every piece of a combo it held whole, and its
// nonbasic lands by name are seated first, as must-includes with the source
// 'take'. Every pass that protects a locked card protects these through the
// same checks (`isMustInclude`, protectedMustIncludeNames), so no cut, swap,
// trim or search takes them, and the type targets, curve and budget pace count
// them like a lock.
//
// It is not a lock: nothing here is saved, no lock mark shows, and the set is
// worked out again from the take's inputs on every build. It yields where a
// lock's intake does: a ban, the color identity, a card not owned in an
// owned-only build, or a user cap (format, rarity, mana value, Arena, card
// price, the Game Changer limit, salt), each recorded for the report. One
// difference: when the player lowered the deck budget below what the kept
// cards cost on their own (`takeKeptFits`), the budget pass may cut them, after
// every unprotected card (phaseBudgetConverge.ts's soft tier, via the eviction
// keeper), and the report says so.
//
// With a synthetic pool (no EDHREC page) no card is a staple: the take keeps
// the combos and lands only.
import {
  getCardPrice,
  getCardsByNames,
  getFrontFaceTypeLine,
} from '@/deck-builder/services/scryfall/client';
import type { ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import {
  constrainsToCollection,
  fitsColorIdentity,
  isOwnedBudgetExempt,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { categorizeCards } from '../categorize';
import type { TakeKept, TakeYield } from './anotherTake';
import { markUsed, type GenerationState } from './state';

/** The last build's cards a take keeps, and why each is kept. */
export function takeKeeps(state: GenerationState): Map<string, TakeKept> {
  const cz = state.context.customization;
  const lastBuild = cz.tempDemotedCards ?? [];
  const keeps = new Map<string, TakeKept>();
  if (lastBuild.length === 0) return keeps;
  const { commander, partnerCommander } = state.context;
  const lands = [...new Set(cz.tempTakeLands ?? [])];
  const built = new Set(
    [...lastBuild, ...lands, commander.name, partnerCommander?.name ?? ''].map(frontFaceName)
  );
  for (const n of state.takeStaples) keeps.set(n, 'staple');
  for (const combo of state.combos) {
    const pieces = combo.cards.map((c) => c.name);
    if (pieces.length === 0 || !pieces.every((p) => built.has(frontFaceName(p)))) continue;
    for (const p of pieces) {
      const named = lastBuild.find((n) => frontFaceName(n) === frontFaceName(p));
      if (named && !keeps.has(named)) keeps.set(named, 'combo');
    }
  }
  for (const n of lands) if (!keeps.has(n)) keeps.set(n, 'land');
  return keeps;
}

/** Why a kept card could not be seated, or null when it can be. */
function yieldReason(
  state: GenerationState,
  card: ScryfallCard,
  isSaltBlocked?: (name: string) => boolean
): TakeYield | null {
  const { cfg, context } = state;
  if (state.bannedCards.has(card.name)) return 'ban';
  if (!fitsColorIdentity(card, context.colorIdentity)) return 'identity';
  if (
    constrainsToCollection(cfg.collectionStrategy) &&
    notInCollection(card.name, context.collectionNames)
  )
    return 'collection';
  if (violatesUserCaps(card, cfg, context.collectionNames) || isSaltBlocked?.(card.name))
    return 'settings';
  return null;
}

/**
 * Seats the cards the take keeps (`takeKeeps`) ahead of every pick, as
 * must-includes with the source 'take'. Call right after `resolveTake`, before
 * anything reads the seated names. Records the kept set in
 * `state.takeProtected` and each card it could not seat in `state.takeYield`.
 */
export async function protectTake(
  state: GenerationState,
  isSaltBlocked?: (name: string) => boolean
): Promise<void> {
  const keeps = takeKeeps(state);
  state.takeProtected = keeps;
  const wanted = [...keeps.keys()].filter(
    (n) => !state.usedNames.has(n) && !state.usedNames.has(frontFaceName(n))
  );
  if (wanted.length === 0) return;
  const { cfg, categories, currentCurveCounts } = state;
  const found = await getCardsByNames(wanted, undefined, cfg.preferredSet, {
    arenaOnly: cfg.arenaOnly,
  });
  const byFace = new Map([...found.values()].map((c) => [frontFaceName(c.name), c]));
  for (const name of wanted) {
    const fetched = found.get(name) ?? byFace.get(frontFaceName(name));
    if (!fetched) {
      state.takeYield.set(name, state.bannedCards.has(name) ? 'ban' : 'missing');
      continue;
    }
    const line = getFrontFaceTypeLine(fetched).toLowerCase();
    // A basic land is the land base's to place; a kept land is a nonbasic.
    if (line.includes('basic')) continue;
    const why = yieldReason(state, fetched, isSaltBlocked);
    if (why) {
      state.takeYield.set(name, why);
      continue;
    }
    // Seated as the lock intake seats a must-include (deckGenerator.ts), as a
    // copy: the marks are this build's, not the card cache's.
    const card: ScryfallCard = { ...fetched, isMustInclude: true, mustIncludeSource: 'take' };
    markUsed(state, card.name);
    if (state.gameChangerNames.has(card.name)) {
      card.isGameChanger = true;
      state.gameChangerCount.value++;
    }
    if (line.includes('land')) {
      categories.lands.push(card);
      continue;
    }
    if (line.includes('creature')) categories.creatures.push(card);
    else if (line.includes('planeswalker')) categories.utility.push(card);
    else if (/instant|sorcery|artifact|enchantment/.test(line)) categorizeCards([card], categories);
    else categories.synergy.push(card);
    const cmc = Math.min(Math.floor(card.cmc), 7);
    currentCurveCounts[cmc] = (currentCurveCounts[cmc] ?? 0) + 1;
  }
}

/** During a take the land base holds the last build's nonbasic count: the lands
 *  the take keeps, or others in place of any that could not stay, and no more. */
export function takeNonbasicCap(state: GenerationState, count: number): number {
  const cz = state.context.customization;
  if (!cz.tempDemotedCards?.length) return count;
  return Math.min(count, new Set(cz.tempTakeLands ?? []).size);
}

/** Whether the seated cards the take keeps fit the deck budget on their own:
 *  then the budget pass protects them as it does a lock. */
export function takeKeptFits(state: GenerationState): boolean {
  const { cfg, context } = state;
  if (cfg.deckBudget == null) return true;
  const total = Object.values(state.categories)
    .flat()
    .filter((c) => c.mustIncludeSource === 'take')
    .filter((c) => !isOwnedBudgetExempt(c.name, context.collectionNames, cfg.ignoreOwnedBudget))
    .reduce((sum, c) => sum + (parseFloat(getCardPrice(c, cfg.currency) ?? '') || 0), 0);
  return total <= cfg.deckBudget;
}

/** Why each kept card is in the deck, for its provenance line. */
export function takeKeptReasons(state: GenerationState): Map<string, string> {
  const why: Record<TakeKept, string> = {
    staple: "Kept from the last build: a staple of this commander's decks",
    combo: 'Kept from the last build: a piece of a combo it held whole',
    land: 'Kept from the last build: another take keeps the land base',
  };
  return new Map([...state.takeProtected].map(([name, kept]) => [name, why[kept]]));
}
