// E563: what a repair or an eviction phase may never take, beyond a protection
// piece. E532 made a staple (STAPLE_INCLUSION_BAR% or more of the commander's
// decks), a staple rock and a combo-line piece untouchable by the type passes,
// and E537 made them untouchable to the owned-share swap; the combo audit,
// combo floor, coherence repair, bracket convergence and the later eviction
// phases still cut the lowest-ranked card whatever it was. Once Solitary
// Confinement read as protection the audit's lowest unprotected card in Sythis
// partial50 was Enlightened Tutor (40.3%): the cut that completed Siona fell
// on the deck's tutor.
//
// Kept: a staple, a tutor, a build-around pick (E1116), a piece of a combo line the
// deck already holds whole, and
// the last card of an answer class the deck holds (the answer-coverage
// matrix's classes, deckObjective/classFloors.ts). A Game Changer is not kept
// as such: that rule belongs to the E513 search's trust region, and holding a
// 15% Game Changer moved the repair's cut onto Atraxa's only stack answer.
//
// The combo set and the class counts are read from the deck as it is on every
// call: a coherence repair can seat a piece that a later phase must protect.
//
// If every card left is kept, the cut doesn't happen and the combo stays
// one-away (the E532 pattern).
import { frontFaceName, getByCardName, hasCardName } from '@/lib/cards/card-text';
import {
  getCardDrawSubtype,
  isFreeInteraction,
  readsAsProtection,
} from '@/deck-builder/services/tagger/client';
import type { EDHRECCommanderData, ScryfallCard } from '@/deck-builder/types';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { answerClassesOf } from '../deckObjective/classFloors';
import type { GenerationState } from './state';

/**
 * How often the commander's decks play a card, the measure the keeper and the
 * seed completion's cut both read: its rate on `page`, else the rate a
 * build-around pick was admitted at (E1116), else 0 (an off-page card).
 */
export function cardInclusion(
  page: EDHRECCommanderData | null | undefined,
  seedAdmits?: ReadonlyMap<string, number>
): (name: string) => number {
  const inclusion = new Map((page?.cardlists.allNonLand ?? []).map((c) => [c.name, c.inclusion]));
  return (name) => getByCardName(inclusion, name) ?? seedAdmits?.get(name) ?? 0;
}

/** A card kept for what it is: a tutor, a protection piece, free interaction. */
export const isKeptKind = (card: ScryfallCard): boolean =>
  getCardDrawSubtype(card.name) === 'tutor' || readsAsProtection(card) || isFreeInteraction(card);

/**
 * `keeps(card)` is whether the card is kept. `keeps(card, incoming)` is
 * whether the card is kept AGAINST that incoming card: a kept card leaves for
 * a card at least as strong (E513's trust-region rule, "leaves only for a card
 * played as often"), so the keeper blocks downgrades only. The incoming card
 * is at least as strong when it is itself kept (a tutor, a piece of a line the
 * deck can assemble, a protection or free-interaction piece), or its
 * inclusion is at least the leaving card's, or it answers the same last class
 * the leaving card answers (and the leaving card is kept for nothing else).
 * A blocked incoming card is recorded in `state.keeperBlocked`.
 */
export function evictionKeeper(
  state: Pick<GenerationState, 'edhrecData' | 'combos' | 'categories'> &
    Partial<Pick<GenerationState, 'keeperBlocked' | 'context' | 'seedAdmitInclusion'>>
): (card: ScryfallCard, incoming?: ScryfallCard) => boolean {
  // E1116: a build-around pick from off the page stands at the inclusion it was
  // ranked at, and is kept like a tutor: it leaves only for a card as strong.
  const seedAdmits = state.seedAdmitInclusion;
  const inclusionOf = cardInclusion(state.edhrecData, seedAdmits);
  let signature = '';
  let comboPieces = new Set<string>();
  let classCounts = new Map<string, number>();

  // Recomputed when the deck's contents change (a swap keeps the card count).
  const refresh = () => {
    const held = Object.values(state.categories ?? {}).flat();
    const names = held
      .map((c) => c.name)
      .sort()
      .join('|');
    if (names === signature) return;
    signature = names;
    // The commander is in the deck but in no category: a line that runs through
    // it (Skirk Prospector + Rising of the Day + Krenko, Mob Boss) is whole.
    const commanders = [state.context?.commander, state.context?.partnerCommander].filter(
      (c): c is ScryfallCard => !!c
    );
    const inDeck = new Set(
      [...held, ...commanders].flatMap((c) => [c.name, frontFaceName(c.name)])
    );
    // Only a line the deck already holds whole: a line the pool COULD complete
    // reaches nearly every card in a deck with dozens of listed combos (Isshin's
    // Professional Face-Breaker, 11.8%, sat in two of them).
    comboPieces = new Set<string>();
    for (const combo of state.combos ?? []) {
      const line = combo.cards.map((c) => c.name);
      if (line.every((n) => inDeck.has(n))) for (const n of line) comboPieces.add(n);
    }
    classCounts = new Map();
    for (const [cat, cards] of Object.entries(state.categories ?? {})) {
      if (cat === 'lands') continue;
      for (const c of cards)
        for (const cls of answerClassesOf(c)) classCounts.set(cls, (classCounts.get(cls) ?? 0) + 1);
    }
  };

  // The incoming card's own standing (isKeptKind). A card that is a combo piece only
  // because this swap would complete the line (Siona, for Enlightened Tutor) does not count.
  return (card, incoming) => {
    refresh();
    const staple = inclusionOf(card.name) >= STAPLE_INCLUSION_BAR;
    // A line names a double-faced piece by its front face (E1131).
    const inLine = hasCardName(comboPieces, card.name);
    const tutorOrLine = getCardDrawSubtype(card.name) === 'tutor' || inLine;
    const lastClasses = answerClassesOf(card).filter((cls) => (classCounts.get(cls) ?? 0) <= 1);
    // A card another take keeps stands like a build-around pick (takeProtect.ts).
    const seedPick = !!seedAdmits?.has(card.name) || card.mustIncludeSource === 'take';
    if (!staple && !tutorOrLine && !seedPick && lastClasses.length === 0) return false;
    if (!incoming) return true;
    const incomingClasses = answerClassesOf(incoming);
    const covers = lastClasses.every((cls) => incomingClasses.includes(cls));
    // A piece of a line leaves only for another kept card: inclusion says nothing
    // about a line (Leyline of Abundance, 5.7%, is the engine of Lathril's infinite).
    const asStrong =
      isKeptKind(incoming) || (!inLine && inclusionOf(incoming.name) >= inclusionOf(card.name));
    if (asStrong || (!staple && !tutorOrLine && !seedPick && covers)) return false;
    state.keeperBlocked?.add(incoming.name);
    return true;
  };
}

/**
 * E1116: the order a take's cards give way to the budget in. `rank` is 0 for a
 * card new to this take, 1 for another pick of the last build, 2 for a card the
 * take keeps; `tiers` are nested predicates, so a budget stage cuts among the
 * new picks first and reaches a kept card only once no new pick it could cut is
 * left. With no take every card ranks 0 and there is one tier: a plain build runs
 * each stage as before. Stages 4 and 5 read `rank` for the kept cards they may cut;
 * they run only in the last resort, after the first call has released them.
 */
export function takeCutOrder(state: Pick<GenerationState, 'context' | 'takeKeptHeld'>): {
  rank: (card: ScryfallCard) => number;
  tiers: Array<(card: ScryfallCard) => boolean>;
} {
  const cz = state.context?.customization;
  const last = [...(cz?.tempDemotedCards ?? []), ...(cz?.tempTakeLands ?? [])];
  const built = new Set(last.map(frontFaceName));
  const rank = (c: ScryfallCard) =>
    last.length === 0
      ? 0
      : c.mustIncludeSource === 'take'
        ? 2
        : built.has(c.name) || built.has(frontFaceName(c.name))
          ? 1
          : 0;
  // While the first budget call holds them, the kept cards are in no tier.
  const tiers = (last.length === 0 ? [0] : state.takeKeptHeld ? [0, 1] : [0, 1, 2]).map(
    (t) => (c: ScryfallCard) => rank(c) <= t
  );
  return { rank, tiers };
}
