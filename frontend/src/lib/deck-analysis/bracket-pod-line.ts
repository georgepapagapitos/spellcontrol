import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  bracketLabel,
  ratingOnlyComboFloor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** A complete combo as the Combos panel lists it. */
export interface PodCombo {
  cards: readonly string[];
  produces: readonly string[];
}

const isInfinite = (c: PodCombo) => c.produces.some((r) => /infinite/i.test(r));

const sameCards = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((n) => b.includes(n));

/**
 * The facts a pod asks about, without the bracket: what the deck runs and does
 * not run. `nameCards` also names the cards behind extra turns, stax and combos,
 * for the Power tab, where those cards may be what raised the bracket.
 */
export function bracketPodFacts(
  est: BracketEstimation,
  /** The deck's complete combos; omitted while any of them is still unknown. */
  deckCombos?: readonly PodCombo[],
  nameCards = false
): string {
  const b = est.breakdown;
  const parts: string[] = [];
  const absent: string[] = [];

  if (b.gameChangerCount > 0) {
    parts.push(`${count(b.gameChangerCount, 'Game Changer')}: ${b.gameChangerNames.join(', ')}.`);
  } else absent.push('Game Changers');

  // "Infinite" is what a combo's own results say: a lock or a library draw is a
  // combo and no more, and without the list nothing is claimed either way.
  const ruthless = ratingOnlyComboFloor(est)?.ruthlessCombos;
  // Loops Spellbook rates low set no floor, but the deck still runs them.
  const total = deckCombos
    ? deckCombos.length
    : b.twoCardComboCount + b.multiCardComboCount + (b.lowPowerComboCount ?? 0);
  const infinite = deckCombos?.filter(isInfinite).length ?? 0;
  const allInfinite = total > 0 && infinite === total;
  if (ruthless) {
    const lead = deckCombos?.find((c) => sameCards(c.cards, ruthless[0]));
    const all = allInfinite || (total <= 1 && !!lead && isInfinite(lead));
    const more = total - 1;
    const named = ruthless[0].join(' + ');
    parts.push(
      more > 0
        ? `${all ? 'Infinite combos' : 'Combos'}: ${named} and ${more} more.`
        : `${all ? 'Infinite combo' : 'Combo'}: ${named}.`
    );
  } else if (total > 0) {
    const mixed = infinite > 0 && !allInfinite ? `, ${infinite} infinite` : '';
    const pieces = nameCards ? (b.comboPieceNames ?? []) : [];
    const named = pieces.length > 0 ? ` with ${pieces.join(', ')}` : '';
    parts.push(`${count(total, allInfinite ? 'infinite combo' : 'combo')}${mixed}${named}.`);
  }
  if (deckCombos && infinite === 0) absent.push('infinite combos');

  if (b.massLandDenialCount > 0) {
    parts.push(`Mass land denial: ${b.massLandDenialNames.join(', ')}.`);
  } else absent.push('mass land denial');

  const listed = (names: string[]) =>
    nameCards && names.length > 0 ? `: ${names.join(', ')}` : '';
  if (b.extraTurnCount > 0) {
    parts.push(`${count(b.extraTurnCount, 'extra turn card')}${listed(b.extraTurnNames)}.`);
  } else absent.push('extra turns');

  if (est.hardFloors.some((f) => /stax/i.test(f.reason))) {
    parts.push(`${count(b.staxPieceCount, 'stax piece')}${listed(b.staxPieceNames)}.`);
  }

  if (absent.length > 0) parts.push(`No ${absent.join(', no ')}.`);
  return parts.join(' ');
}

/**
 * The one sentence an owner reads out (or pastes) before a game: the bracket
 * and the facts above. Speaks in the owner's voice once they've stated a
 * bracket the estimate disagrees with.
 */
export function bracketPodLine(
  est: BracketEstimation,
  stated: number | null,
  borderline: number | null,
  deckCombos?: readonly PodCombo[]
): string {
  let lead: string;
  if (stated != null && stated !== est.bracket) {
    lead = `I play this at Bracket ${stated}. Estimate: ${est.bracket}.`;
  } else {
    const at = stated ?? est.bracket;
    lead = `Bracket ${at} (${bracketLabel(at)})${borderline != null ? `, borderline ${borderline}` : ''}.`;
  }
  return `${lead} ${bracketPodFacts(est, deckCombos)}`;
}
