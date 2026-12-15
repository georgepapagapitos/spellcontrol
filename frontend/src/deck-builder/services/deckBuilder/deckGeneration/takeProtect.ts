// E1116: what another take keeps of the last build, kept the way a lock is.
//
// The last build's staples (at or above the staple bar on this build's page,
// as `resolveTake` read them), the combo pieces the take chain keeps, and its
// lands by name are seated first, as must-includes with the source 'take'.
// Every pass that protects a locked card protects these through the same
// checks (`isMustInclude`, protectedMustIncludeNames), so no cut, swap, trim or
// search takes them, and the type targets, curve and budget pace count them
// like a lock. The budget is the exception: it always wins. The budget pass
// may cut a kept card, after every other cut it has (phaseBudgetConverge.ts:
// not hard-protected, and the eviction keeper holds it to the least-loss
// stage), and the report says so.
//
// It is not a lock: nothing here is saved (lib/deck/another-take strips the
// mark before the deck is saved), no lock mark shows, and the set is worked out
// again from the take's inputs on every build. It yields where a pick does: a
// ban, the color identity, a card not owned in an owned-only build, a bracket
// ceiling, or a user cap (format, rarity, mana value, Arena, card price, the
// Game Changer limit, salt), each recorded for the report.
//
// With a synthetic pool (no EDHREC page) no card is a staple: the take keeps
// the combos and lands only.
import {
  getCardPrice,
  getCardsByNames,
  getFrontFaceTypeLine,
} from '@/deck-builder/services/scryfall/client';
import type { BudgetTracker } from '../budgetTracker';
import { parsePrice } from '../costAnalyzer';
import { isTake } from './takeBudgetOrder';
import type { ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import {
  constrainsToCollection,
  fitsColorIdentity,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { categorizeCards } from '../categorize';
import { BracketGuard, bracketCeilings } from '../bracketGuard';
import { resolveTake, type TakeKept, type TakeYield } from './anotherTake';
import { markUsed, type GenerationState } from './state';

/** The last build's cards a take keeps, and why each is kept. */
export function takeKeeps(state: GenerationState): Map<string, TakeKept> {
  const keeps = new Map<string, TakeKept>();
  if (!isTake(state)) return keeps;
  // A land first: the land base seated it, so a take seats it there again.
  for (const n of state.takeLands) keeps.set(n, 'land');
  for (const n of state.takeStaples) if (!keeps.has(n)) keeps.set(n, 'staple');
  for (const n of state.takeCombos) if (!keeps.has(n)) keeps.set(n, 'combo');
  return keeps;
}

/** Why a kept card could not be seated, or null when it can be. */
function yieldReason(
  state: GenerationState,
  card: ScryfallCard,
  guard: BracketGuard,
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
  // The bracket's ceilings (mass land denial, extra turns, stax, Game Changers),
  // read as a pick reads them: a lowered bracket turns a kept card away.
  if (guard.exceedsCeiling(card.name)) return 'bracket';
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
  const guard = new BracketGuard(bracketCeilings(cfg.targetBracket), state.gameChangerNames);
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
    const why = yieldReason(state, fetched, guard, isSaltBlocked);
    if (why) {
      state.takeYield.set(name, why);
      continue;
    }
    guard.record(fetched.name);
    // Seated as the lock intake seats a must-include (deckGenerator.ts), as a
    // copy: the marks are this build's, not the card cache's.
    const card: ScryfallCard = { ...fetched, isMustInclude: true, mustIncludeSource: 'take' };
    markUsed(state, card.name);
    if (state.gameChangerNames.has(card.name)) {
      card.isGameChanger = true;
      state.gameChangerCount.value++;
    }
    if (line.includes('land') || keeps.get(name) === 'land') {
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

/** Resolves this build's take (anotherTake.ts: what it demotes, read off the
 *  page this build uses, loaded here on a warm or a cold cache), then seats what
 *  it keeps. Inert with no take. */
export async function startTake(
  state: GenerationState,
  isSaltBlocked?: (name: string) => boolean
): Promise<void> {
  resolveTake(state);
  await protectTake(state, isSaltBlocked);
}

/** During a take the land base holds the last build's nonbasic count: the lands
 *  the take keeps, or others in place of any that could not stay, and no more. */
export function takeNonbasicCap(state: GenerationState, count: number): number {
  if (!isTake(state)) return count;
  return Math.min(count, state.takeLands.length);
}

/** During a take, the nonbasic lands already seated (locks, the lands it
 *  keeps): paid for with the must-includes, so the land budget holds no money
 *  for their slots. 0 with no take, so a build without one is unchanged. */
export function takeSeatedNonbasics(state: GenerationState): number {
  if (!isTake(state)) return 0;
  return state.categories.lands.filter((c) => !c.type_line.includes('Basic')).length;
}

/** Charges the seated must-includes (locks, typed must-includes, the
 *  build-around, and during a take the cards it keeps) to the budget by price
 *  only when their slots are already out of the tracker's count: the spell
 *  target less the seated spells, and during a take the nonbasic count less
 *  takeSeatedNonbasics. Taken off the count again, Yuriko $100's 49 took it to 0,
 *  which lifts the per-card cap, and the take seated $592 of picks for the budget
 *  pass to cut (E1116); a plain build with 10 locked spells ran its last 10 picks
 *  uncapped the same way (E1144). Outside a take a seated nonbasic land still
 *  holds one of the `nonbasicSlots` the count was sized with, so up to that many
 *  are returned, to deduct the usual way (price and slot). A basic land holds
 *  no counted slot. */
export function chargeSeated(
  state: GenerationState,
  tracker: BudgetTracker,
  cards: ScryfallCard[],
  nonbasicSlots: number
): ScryfallCard[] {
  const take = isTake(state);
  const slotted: ScryfallCard[] = [];
  for (const c of cards) {
    const typeLine = getFrontFaceTypeLine(c).toLowerCase();
    const nonbasic = typeLine.includes('land') && !typeLine.includes('basic');
    if (!take && nonbasic && slotted.length < nonbasicSlots) slotted.push(c);
    else tracker.remainingBudget -= parsePrice(getCardPrice(c, tracker.currency)) ?? 0;
  }
  return slotted;
}

/**
 * Every card seated before picking (kept from the last take, a must-include of
 * any source) counts against the bracket's ceilings, as the picks they were. A
 * user's must-include over a ceiling stays, and the picks add nothing past it
 * (E1153: target 4 with two fast mana must-includes gets at most one more).
 */
export function recordKeptInGuard(state: GenerationState, guard?: BracketGuard): void {
  for (const c of Object.values(state.categories).flat())
    if (c.mustIncludeSource) guard?.record(c.name);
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
