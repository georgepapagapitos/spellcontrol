import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { readsAsFloor } from './format-bracket-label';
import { mightDenyLands, takesExtraTurn } from './card-jobs';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  bracketLabel,
  ratingOnlyComboFloor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** The estimate, plus what a wider read of the cards says it may have missed. */
export type ReadEstimate = BracketEstimation & {
  /** A card might take lands: "no mass land denial" is not said. */
  landsAtRisk?: boolean;
};

/**
 * "No extra turns" and "no mass land denial" are claims about the whole list,
 * read wider than the estimate's own tags: Teferi, Master of Time takes turns
 * the tags miss. The bracket number is the estimate's, unchanged.
 */
export function readWide(est: BracketEstimation, cards: Iterable<ScryfallCard>): ReadEstimate {
  const turns = new Set(est.breakdown.extraTurnNames);
  let landsAtRisk = false;
  for (const card of cards) {
    if (takesExtraTurn(card)) turns.add(card.name);
    if (mightDenyLands(card)) landsAtRisk = true;
  }
  return {
    ...est,
    landsAtRisk,
    breakdown: {
      ...est.breakdown,
      extraTurnNames: [...turns],
      extraTurnCount: Math.max(est.breakdown.extraTurnCount, turns.size),
    },
  };
}

/** A complete combo as the Combos panel lists it. */
export interface PodCombo {
  cards: readonly string[];
  produces: readonly string[];
}

const isInfinite = (c: PodCombo) => c.produces.some((r) => /infinite/i.test(r));

const sameCards = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((n) => b.includes(n));

type FactKind = 'fastMana' | 'gameChangers' | 'combos' | 'landDenial' | 'extraTurns' | 'stax';

/** One thing the deck runs: a lead, the cards it names (if any) and a period. */
export interface PodFact {
  kind: FactKind;
  lead: string;
  names: readonly string[];
  /** Between names: ", ", or " + " for the pieces of one combo. */
  joiner: string;
  /** What the full list is called where a surface holds it back. */
  title: string;
}

const FLOOR_KIND: ReadonlyArray<[RegExp, FactKind]> = [
  [/fast mana/i, 'fastMana'],
  [/^(?!.*fast mana).*game changer/i, 'gameChangers'],
  [/land denial/i, 'landDenial'],
  [/combo/i, 'combos'],
  [/extra turn/i, 'extraTurns'],
  [/stax/i, 'stax'],
];

/** The kinds whose rule sets the estimate, in the estimator's order. */
function decidingKinds(est: BracketEstimation): FactKind[] {
  return est.hardFloors
    .filter((f) => f.bracket === est.bracket)
    .flatMap((f) => FLOOR_KIND.filter(([re]) => re.test(f.reason)).map(([, kind]) => kind));
}

/**
 * The facts a pod asks about, without the bracket: what the deck runs (whatever
 * decides the bracket first) and what it does not. `nameCards` also names the
 * cards behind extra turns, stax and combos, for the Power tab, where those
 * cards may be what raised the bracket.
 */
export function bracketPodParts(
  est: ReadEstimate,
  /** The deck's complete combos; omitted while any of them is still unknown. */
  deckCombos?: readonly PodCombo[],
  nameCards = false,
  /** Combos couldn't be checked: say only what the cards themselves prove. */
  unchecked = false
): { facts: PodFact[]; absent: string | null } {
  const b = est.breakdown;
  const facts: PodFact[] = [];
  const absent: string[] = [];
  const fact = (
    kind: FactKind,
    lead: string,
    names: readonly string[] = [],
    title = '',
    joiner = ', '
  ) => facts.push({ kind, lead, names, joiner, title });
  const listed = (names: string[]) => (nameCards ? names : []);

  // Where a fast mana rule decides, its cards are named: the rule under the
  // facts speaks of them, and a bare "Game Changers" list doesn't say which.
  const fast = b.fastManaGameChangerNames ?? [];
  // Only when the sentence below is about them: beside a Game Changer rule the
  // same names would be listed twice.
  const fastDecides = fast.length > 0 && decidingKinds(est)[0] === 'fastMana';
  const allFast = fastDecides && fast.length === b.gameChangerCount;
  if (fastDecides) {
    fact(
      'fastMana',
      `${count(fast.length, 'fast mana Game Changer')}: `,
      fast,
      'Fast mana Game Changers'
    );
  }
  if (b.gameChangerCount === 0) absent.push('Game Changers');
  else if (!allFast) {
    fact(
      'gameChangers',
      `${count(b.gameChangerCount, 'Game Changer')}: `,
      b.gameChangerNames,
      'Game Changers'
    );
  }

  // "Infinite" is what a combo's own results say: a lock or a library draw is a
  // combo and no more, and without the list nothing is claimed either way.
  const ruthless = unchecked ? undefined : ratingOnlyComboFloor(est)?.ruthlessCombos;
  // Loops Spellbook rates low set no floor, but the deck still runs them.
  const total = unchecked
    ? 0
    : deckCombos
      ? deckCombos.length
      : b.twoCardComboCount + b.multiCardComboCount + (b.lowPowerComboCount ?? 0);
  const infinite = deckCombos?.filter(isInfinite).length ?? 0;
  const allInfinite = total > 0 && infinite === total;
  if (ruthless) {
    const lead = deckCombos?.find((c) => sameCards(c.cards, ruthless[0]));
    const all = allInfinite || (total <= 1 && !!lead && isInfinite(lead));
    const more = total - 1;
    const named = ruthless[0].join(' + ');
    fact(
      'combos',
      more > 0
        ? `${all ? 'Infinite combos' : 'Combos'}: ${named} and ${more} more`
        : `${all ? 'Infinite combo' : 'Combo'}: ${named}`
    );
  } else if (nameCards && deckCombos?.length === 1) {
    // One combo is named whole, so a pod hears which it is, loop or not.
    fact(
      'combos',
      `${allInfinite ? 'Infinite combo' : 'Combo'}: ${deckCombos[0].cards.join(' + ')}`
    );
  } else if (total > 0) {
    const mixed = infinite > 0 && !allInfinite ? `, ${infinite} infinite` : '';
    const pieces = listed(b.comboPieceNames ?? []);
    fact(
      'combos',
      `${count(total, allInfinite ? 'infinite combo' : 'combo')}${mixed}${pieces.length > 0 ? ' with ' : ''}`,
      pieces,
      'Combo pieces'
    );
  }
  // Only a deck with no combo at all is told apart: beside a combo that wins
  // without looping, "no infinite combos" reads as "no combo to fear".
  if (!unchecked && deckCombos && total === 0) absent.push('infinite combos');

  if (b.massLandDenialCount > 0) {
    fact('landDenial', 'Mass land denial: ', b.massLandDenialNames, 'Mass land denial');
  } else absent.push('mass land denial');

  if (b.extraTurnCount > 0) {
    const names = listed(b.extraTurnNames);
    fact(
      'extraTurns',
      `${count(b.extraTurnCount, 'extra turn card')}${names.length > 0 ? ': ' : ''}`,
      names,
      'Extra turn cards'
    );
  } else absent.push('extra turns');

  if (est.hardFloors.some((f) => /stax/i.test(f.reason))) {
    const names = listed(b.staxPieceNames);
    fact(
      'stax',
      `${count(b.staxPieceCount, 'stax piece')}${names.length > 0 ? ': ' : ''}`,
      names,
      'Stax pieces'
    );
  }

  const deciding = decidingKinds(est);
  const rank = (f: PodFact) => {
    const i = deciding.indexOf(f.kind);
    return i < 0 ? deciding.length : i;
  };
  facts.sort((x, y) => rank(x) - rank(y));

  const said = absent.filter((a) => !(a === 'mass land denial' && est.landsAtRisk));
  return { facts, absent: said.length > 0 ? `No ${said.join(', no ')}.` : null };
}

/** `bracketPodParts` as one string, every name in it. */
export function bracketPodFacts(
  est: ReadEstimate,
  deckCombos?: readonly PodCombo[],
  unchecked = false
): string {
  const { facts, absent } = bracketPodParts(est, deckCombos, false, unchecked);
  const said = facts.map((f) => `${f.lead}${f.names.join(f.joiner)}.`);
  return [...said, ...(absent ? [absent] : [])].join(' ');
}

/**
 * The one sentence an owner reads out (or pastes) before a game: the bracket
 * and the facts above. Speaks in the owner's voice once they've stated a
 * bracket the estimate disagrees with.
 */
export function bracketPodLine(
  est: ReadEstimate,
  stated: number | null,
  borderline: number | null,
  deckCombos?: readonly PodCombo[],
  unchecked = false
): string {
  let lead: string;
  const floor = readsAsFloor(est.bracket, unchecked);
  if (stated != null && stated !== est.bracket) {
    lead = `I play this at Bracket ${stated}. Estimate: ${floor ? 'at least ' : ''}${est.bracket}.`;
  } else {
    const at = stated ?? est.bracket;
    const least = floor && stated == null ? 'At least ' : '';
    lead = `${least}Bracket ${at} (${bracketLabel(at)})${borderline != null ? `, borderline ${borderline}` : ''}.`;
  }
  return `${lead} ${bracketPodFacts(est, deckCombos, unchecked)}`.trim();
}
