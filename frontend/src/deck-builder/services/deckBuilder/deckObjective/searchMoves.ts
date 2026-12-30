// The whole-deck search's move shape, how a step picks among the moves it judged, and how
// much of its swap list the best deck keeps. Split out of optimizer.ts (file-size ratchet).
import type { ScryfallCard } from '@/deck-builder/types';
import { compareScores } from './index';
import type { ObjectiveDeck, ObjectiveScore } from './types';

export interface Move {
  out: number[]; // indices into the current deck
  in: ScryfallCard[];
  kind: 'improve' | 'combo';
  estimate: number;
  /** A nonbasic land for a basic: the incoming land's quality credit, which its bar is raised by. */
  landUp?: number;
}

/**
 * Full scores a step spends from the first move that passes every rule on,
 * counting that one, before it takes the best of those that passed (E1139).
 * The order moves are met in is the fast estimate's, which leaves out the two
 * simulated terms, so the first to pass is often not the best: on Talrand it
 * was Case of the Ransacked Lab at +0.42 and the next was Mana Drain at +0.59.
 * Bounded in scores, not in passing moves, so a step costs at most BEST_OF - 1
 * more full scores than taking the first. Two, not three: on the 2026-12-07
 * panels three built the same 15 standard decks for a third more full scores,
 * and lost a collection deck two did not.
 */
export const BEST_OF = 2;

/** A move that passed every rule of its step, with its full score. */
export interface JudgedMove {
  move: Move;
  score: ObjectiveScore;
  /** The cards in, then the cards out, by name: a tie never depends on the order moves were met in. */
  key: string;
}

export function pickKey(move: Move, deck: ObjectiveDeck): string {
  const names = (cs: ScryfallCard[]) => cs.map((c) => c.name).join('+');
  return `${names(move.in)} for ${names(move.out.map((i) => deck.cards[i]))}`;
}

/** The pick with the best full score (compareScores), ties to the first key in code-point order. */
export function bestPick(picks: readonly JudgedMove[]): JudgedMove {
  let best = picks[0];
  for (const p of picks.slice(1)) {
    const c = compareScores(p.score, best.score);
    if (c > 0 || (c === 0 && p.key < best.key)) best = p;
  }
  return best;
}

/** How much of the trust region a forced repair gives up: 1 the least, 3 the most. */
export type ForcedTier = 1 | 2 | 3;

/** What a forced repair that left the trust region says; only an owned-only build blames ownership (E1047). */
export function forcedDisclosure(tier: ForcedTier, why: string, ownedOnly: boolean): string {
  const card = ownedOnly ? 'no owned card' : 'no card';
  return tier === 2
    ? `${card} keeps the class floor (${why})`
    : `${card} fits inside the role limits (${why})`;
}

/** The deck with each card of `from` (by name, first copy) replaced by the card at its index in `to`. */
export function replaceByName(
  deck: ObjectiveDeck,
  from: readonly ScryfallCard[],
  to: readonly ScryfallCard[]
): ObjectiveDeck {
  const cards = [...deck.cards];
  from.forEach((f, j) => {
    const i = cards.findIndex((x) => x.name === f.name);
    if (i >= 0) cards[i] = to[j];
  });
  return { commanders: deck.commanders, cards };
}

/** How many applied swaps lead to the returned (best) deck: a prefix of all swaps. */
export function keptUpTo(
  applied: Array<{ out: ScryfallCard[]; in: ScryfallCard[] }>,
  seed: ObjectiveDeck,
  bestDeck: ObjectiveDeck
): number {
  const target = bestDeck.cards
    .map((c) => c.name)
    .sort()
    .join('|');
  let names = seed.cards.map((c) => c.name);
  if (names.slice().sort().join('|') === target) return 0;
  for (let i = 0; i < applied.length; i++) {
    for (let j = 0; j < applied[i].out.length; j++) {
      const at = names.indexOf(applied[i].out[j].name);
      names = [...names.slice(0, at), applied[i].in[j].name, ...names.slice(at + 1)];
    }
    if (names.slice().sort().join('|') === target) return i + 1;
  }
  return applied.length;
}
