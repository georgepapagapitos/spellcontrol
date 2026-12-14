// A soft-neutral stand-in for a card a late pass takes out: bracket
// convergence's filler, and the combo-add revert's filler and restore (E1145).
// One gate and one ranking, so the two passes can't drift: the revert once
// skipped the power-signal, cardAllowed and take-order checks bracket
// convergence makes.
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import { isPowerSignal } from '../bracketFit';
import { calculateCardPriority } from '../cardPicking';
import {
  constrainsToCollection,
  notInCollection,
  userCapsWithoutPrice,
  violatesUserCaps,
} from '../deckFilters';
import { takeLast } from './anotherTake';
import type { GenerationState } from './state';

export interface NeutralGate {
  /** Generation-wide eligibility (synergy dependencies). */
  cardAllowed?: (card: ScryfallCard) => boolean;
  /** Never a fast-mana, tutor or other bracket-floor card. Bracket convergence
   *  always asks this; the revert asks it under a bracket target. */
  powerNeutral: boolean;
  /** The caller's price rule (a live budget cap, or no dearer than the card leaving). */
  priceOk: (card: ScryfallCard) => boolean;
  /** Any further check the caller owns (salt, bracket ceiling, a combo it would finish). */
  extra?: (card: ScryfallCard) => boolean;
}

/** Whether `card` can take a slot without breaking a setting or raising the bracket. */
export function neutralFits(
  state: GenerationState,
  card: ScryfallCard,
  gate: NeutralGate
): boolean {
  const { collectionNames } = state.context;
  return (
    !(gate.powerNeutral && isPowerSignal(card.name, state.gameChangerNames)) &&
    (!gate.cardAllowed || gate.cardAllowed(card)) &&
    // Pool cards skip cardPicking's pre-filter, so the rarity/CMC/Arena/legality
    // caps are checked here (E-arena-leak). Price is the caller's priceOk.
    !violatesUserCaps(card, userCapsWithoutPrice(state.cfg), collectionNames) &&
    !(
      constrainsToCollection(state.cfg.collectionStrategy) &&
      notInCollection(card.name, collectionNames)
    ) &&
    gate.priceOk(card) &&
    (!gate.extra || gate.extra(card))
  );
}

/**
 * The pool's best spell that fits, by the pool's priority, a take's demoted
 * cards last, the cut card's role first. Never a land (allNonLand still lists
 * utility lands, and this fills a spell slot: E485), and never a tracked combo
 * piece, which could finish a combo the pass just broke.
 */
export function pickNeutralFiller(
  state: GenerationState,
  scryfallCardMap: Map<string, ScryfallCard>,
  gate: NeutralGate,
  cutRole: string | null
): ScryfallCard | null {
  const pool: readonly EDHRECCard[] = state.edhrecData?.cardlists.allNonLand ?? [];
  const eligible = (c: EDHRECCard): boolean => {
    const card = scryfallCardMap.get(c.name);
    return (
      !!card &&
      !state.usedNames.has(c.name) &&
      !state.bannedCards.has(c.name) &&
      !state.comboCardNames.has(c.name) &&
      !getFrontFaceTypeLine(card).includes('Land') &&
      neutralFits(state, card, gate)
    );
  };
  const ranked = pool
    .filter(eligible)
    .sort(
      (a, b) =>
        calculateCardPriority(b, state.cfg.brewLevel) -
        calculateCardPriority(a, state.cfg.brewLevel)
    )
    .sort(takeLast(state));
  const pick = (cutRole && ranked.find((c) => getCardRole(c.name) === cutRole)) || ranked[0];
  return pick ? (scryfallCardMap.get(pick.name) ?? null) : null;
}
