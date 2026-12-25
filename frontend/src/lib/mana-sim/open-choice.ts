/**
 * A land or rock whose color was chosen as it came down (a Thriving land, a
 * pathway, a fetch, a searched-for basic, Coldsteel Heart), for the deck page.
 *
 * The games play on with one choice, made for the deck as a whole. Castability
 * asks a different question, "had you held THIS card", and a player holding it
 * chooses for it: the mana its cost asks for that nothing else they have gives.
 * So the choice is made again per cost, from what was known when the land came
 * down (the board and the hand then, never a later draw), and kept for the rest
 * of the game.
 *
 * Several spells competing for one choice: each card's odds are its own, for a
 * player building toward that card. They are not the odds of casting them all.
 * Among choices that serve the card alike, the scarcer color left in the
 * library wins, being the harder one to draw later.
 */

import { popcount } from './cost';
import type { ManaCost, ManaMask } from './types';

export interface OpenChoice {
  /** The unit this land or rock would be under each choice still possible. */
  candidates: readonly ManaMask[];
  /** What else the player held or had then: a mask, or an earlier choice. */
  known: ReadonlyArray<ManaMask | OpenChoice>;
  /** Sources of each color left in the library then, W U B R G C. */
  left: ArrayLike<number>;
  /** What every candidate gives. */
  common: ManaMask;
  /** By cost id, the candidate chosen for it. */
  picks: Map<number, ManaMask>;
}

// Scratch space of the matching: it runs for every open land of every game.
const owner: number[] = [];
const seen: boolean[] = [];

function place(p: number, pips: readonly ManaMask[], units: readonly ManaMask[]): boolean {
  for (let u = 0; u < units.length; u++) {
    if (seen[u] || !(units[u] & pips[p])) continue;
    seen[u] = true;
    if (owner[u] < 0 || place(owner[u], pips, units)) {
      owner[u] = p;
      return true;
    }
  }
  return false;
}

/** The pips of `cost` that `units` don't cover, each unit paying one (matching). */
export function uncoveredPips(pips: readonly ManaMask[], units: readonly ManaMask[]): ManaMask[] {
  for (let u = 0; u < units.length; u++) owner[u] = -1;
  const out: ManaMask[] = [];
  for (let p = 0; p < pips.length; p++) {
    for (let u = 0; u < units.length; u++) seen[u] = false;
    if (!place(p, pips, units)) out.push(pips[p]);
  }
  return out;
}

/** Fewest library sources among the colors of `mask`: how hard it is to draw. */
function scarcity(mask: ManaMask, left: ArrayLike<number>): number {
  let n = 0;
  for (let b = 0; b < 6; b++) if (mask & (1 << b)) n += left[b];
  return n;
}

/** The candidate a player holding a card of this cost would have chosen. */
export function chosenFor(open: OpenChoice, cost: ManaCost, costId: number): ManaMask {
  let pick = open.picks.get(costId);
  if (pick !== undefined) return pick;
  const known = new Array<ManaMask>(open.known.length);
  for (let i = 0; i < known.length; i++) {
    const k = open.known[i];
    known[i] = typeof k === 'number' ? k : chosenFor(k, cost, costId);
  }
  const short = uncoveredPips(cost.pips, known);
  let best = -1;
  let bestRare = 0;
  let bestShort = 0;
  let bestOfCost = 0;
  pick = open.candidates[0];
  for (const c of open.candidates) {
    // Different pips still uncovered that this candidate could pay.
    let covers = 0;
    let rare = Infinity;
    for (let i = 0; i < short.length; i++) {
      if (!(c & short[i]) || short.indexOf(short[i]) !== i) continue;
      covers++;
      rare = Math.min(rare, scarcity(short[i], open.left));
    }
    let ofCost = 0;
    for (const p of cost.pips) if (c & p) ofCost++;
    const wins =
      covers !== best
        ? covers > best
        : covers > 0 && rare !== bestRare
          ? rare < bestRare
          : ofCost !== bestOfCost
            ? ofCost > bestOfCost
            : popcount(c) > bestShort;
    if (wins) {
      best = covers;
      bestRare = rare;
      bestOfCost = ofCost;
      bestShort = popcount(c);
      pick = c;
    }
  }
  open.picks.set(costId, pick);
  return pick;
}
