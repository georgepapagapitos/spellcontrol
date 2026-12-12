// E1116: another take never costs a staple. A take only demotes flexible
// picks, but its replacements can cost more than the cards they replace, and
// under a deck budget that money comes out of something else: the budget pace
// left a 88% staple unaffordable at pick time (owned-only at $150), and a
// budget pass may cut one too. So this runs once every pass that changes the
// deck has, and gives up the take before a staple:
//
// 1. Every staple of the last build (STAPLE_INCLUSION_BAR on this page) the
//    take lost comes back in place of the take's priciest replacement of its
//    card type (any type when there is none).
// 2. If that leaves the deck over its budget (or further over than it was),
//    the take gives back: a demoted card returns in place of a pricier
//    replacement of its type, the biggest saving first, until the total fits.
//    A demoted card returning is the take's designed fallback.
//
// "A replacement" is a nonland card the last build did not hold that nothing
// protects. Every swap is disclosed with the other repairs. Inert with no take.
import {
  getCardByName,
  getCardPrice,
  getFrontFaceTypeLine,
} from '@/deck-builder/services/scryfall/client';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import type { CoherenceRepair, DeckCategory, ScryfallCard } from '@/deck-builder/types';
import {
  constrainsToCollection,
  fitsColorIdentity,
  isOwnedBudgetExempt,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { categorizeCards, stampRoleSubtypes } from '../categorize';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import type { BracketGuard } from '../bracketGuard';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { markUsed, protectedMustIncludeNames, type GenerationState } from './state';

const TYPES = [
  'creature',
  'planeswalker',
  'battle',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
];
const typeOf = (card: ScryfallCard) => {
  const line = getFrontFaceTypeLine(card).toLowerCase();
  return TYPES.find((t) => line.includes(t)) ?? '';
};
const isLand = (card: ScryfallCard) => getFrontFaceTypeLine(card).includes('Land');

/** Puts back the staples a take lost, then gives back the take until the
 *  budget fits. Returns the swaps, for the build report. */
export async function takeKeepsStaples(
  state: GenerationState,
  bracketGuard: BracketGuard | null | undefined
): Promise<CoherenceRepair[]> {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  const lists = state.edhrecData?.cardlists;
  if (lastBuild.length === 0 || !lists || state.takeOwn.length === 0) return [];
  const { cfg, context, categories } = state;
  const inclusion = new Map<string, number>();
  for (const row of lists.allNonLand) {
    const face = frontFaceName(row.name);
    inclusion.set(face, Math.max(inclusion.get(face) ?? 0, row.inclusion));
  }
  const rate = (name: string) => getByCardName(inclusion, frontFaceName(name)) ?? 0;
  const built = new Set(lastBuild.map(frontFaceName));
  const mustInclude = protectedMustIncludeNames(state);
  const price = (card: ScryfallCard) =>
    isOwnedBudgetExempt(card.name, context.collectionNames, cfg.ignoreOwnedBudget)
      ? 0
      : parseFloat(getCardPrice(card, cfg.currency) ?? '') || 0;
  const seated = () =>
    (Object.entries(categories) as [DeckCategory, ScryfallCard[]][]).flatMap(([category, cards]) =>
      cards.map((card) => ({ card, category }))
    );
  const inDeck = () =>
    new Set(seated().flatMap(({ card }) => [card.name, frontFaceName(card.name)]));
  const total = () => seated().reduce((sum, { card }) => sum + price(card), 0);
  // The take's own picks, the ones it may give up.
  const replacements = () =>
    seated().filter(
      ({ card }) =>
        !isLand(card) &&
        !built.has(frontFaceName(card.name)) &&
        rate(card.name) < STAPLE_INCLUSION_BAR &&
        !card.isMustInclude &&
        !mustInclude.has(card.name.toLowerCase()) &&
        !state.comboCardNames.has(card.name) &&
        !STAPLE_ROCK_NAMES.has(card.name)
    );
  const allowed = (card: ScryfallCard) =>
    !state.bannedCards.has(card.name) &&
    fitsColorIdentity(card, context.colorIdentity) &&
    !(
      constrainsToCollection(cfg.collectionStrategy) &&
      notInCollection(card.name, context.collectionNames)
    ) &&
    !violatesUserCaps(card, cfg, context.collectionNames) &&
    !(
      state.gameChangerNames.has(card.name) && state.gameChangerCount.value >= cfg.maxGameChangers
    ) &&
    !bracketGuard?.exceedsCeiling(card.name);
  const load = async (name: string) => {
    try {
      return await getCardByName(name, cfg.arenaOnly);
    } catch {
      return null;
    }
  };
  const swap = (out: { card: ScryfallCard; category: DeckCategory }, card: ScryfallCard) => {
    categories[out.category] = categories[out.category].filter((c) => c !== out.card);
    state.usedNames.delete(out.card.name);
    state.usedNames.delete(frontFaceName(out.card.name));
    const cutRole = getCardRole(out.card.name);
    if (cutRole && state.currentRoleCounts[cutRole] > 0) state.currentRoleCounts[cutRole]--;
    markUsed(state, card.name);
    categorizeCards([card], categories);
    const role = getCardRole(card.name);
    if (role) {
      state.currentRoleCounts[role]++;
      card.deckRole = role;
      stampRoleSubtypes(card);
    }
    if (state.gameChangerNames.has(card.name)) state.gameChangerCount.value++;
    if (state.gameChangerNames.has(out.card.name)) state.gameChangerCount.value--;
  };
  const repairs: CoherenceRepair[] = [];
  const before = total();

  // 1. The staples come back, each for the take's priciest replacement of its type.
  const lost = lastBuild.filter((n) => rate(n) >= STAPLE_INCLUSION_BAR && !inDeck().has(n));
  for (const name of lost) {
    const card = await load(name);
    if (!card || isLand(card) || !allowed(card)) continue;
    const pool = replacements();
    const sameType = pool.filter((r) => typeOf(r.card) === typeOf(card));
    const victim = (sameType.length > 0 ? sameType : pool).sort(
      (a, b) => price(b.card) - price(a.card) || (a.card.name < b.card.name ? -1 : 1)
    )[0];
    if (!victim) continue;
    swap(victim, card);
    repairs.push({
      cut: victim.card.name,
      added: card.name,
      reason: `Kept ${card.name} from the last build: a staple of this commander's page. Another take only swaps flexible picks.`,
    });
  }

  // 2. Over the budget, the take gives back: a demoted card returns for a pricier replacement.
  const budget = cfg.deckBudget;
  if (budget == null || repairs.length === 0) return repairs;
  const ceiling = Math.max(budget, before);
  const sym = cfg.currency === 'EUR' ? '€' : '$';
  const back = new Map<string, ScryfallCard | null>();
  while (total() > ceiling) {
    const deck = inDeck();
    let best: { out: { card: ScryfallCard; category: DeckCategory }; card: ScryfallCard } | null =
      null;
    for (const name of state.takeOwn) {
      if (deck.has(name) || deck.has(frontFaceName(name))) continue;
      if (!back.has(name)) back.set(name, await load(name));
      const card = back.get(name);
      if (!card || isLand(card) || !allowed(card)) continue;
      for (const out of replacements()) {
        if (typeOf(out.card) !== typeOf(card)) continue;
        const saving = price(out.card) - price(card);
        if (saving <= 0) continue;
        if (!best || saving > price(best.out.card) - price(best.card)) best = { out, card };
      }
    }
    if (!best) break;
    swap(best.out, best.card);
    repairs.push({
      cut: best.out.card.name,
      added: best.card.name,
      reason: `Brought ${best.card.name} back from the last build to stay within your ${sym}${budget} budget.`,
    });
  }
  return repairs;
}
