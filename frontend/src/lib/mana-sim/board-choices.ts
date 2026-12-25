/**
 * Which colors were still open as a permanent came down (`./open-choice.ts`),
 * recorded for the deck page's castability, and Gemstone Caverns' luck counter.
 * Split out of `./engine.ts` to keep it under the size ratchet. The games play
 * on with the choice the engine made; only the castability measure reads these.
 */

import { unionOf, type LandPerm, type SourcePerm } from './engine-helpers';
import { gameSeed } from './game-seed';
import type { OpenChoice } from './open-choice';
import { mulberry32 } from '../playtest/rng';
import type { LandFace, LandSearch, ManaCard, ManaMask } from './types';

export interface ChoiceContext {
  cards: readonly ManaCard[];
  faceOf: (id: number) => LandFace;
  libCount: Int32Array;
  lands: () => readonly LandPerm[];
  sources: () => readonly SourcePerm[];
  hand: () => readonly number[];
  matchesOf: (search: LandSearch) => readonly number[];
  targetMask: (id: number) => ManaMask;
  searchUntapped: (search: LandSearch, target: number) => boolean;
  entersUntapped: (face: LandFace, self: number) => boolean;
  /** Every type a fetch in hand could still reach. */
  fetchAll: (search: LandSearch) => ManaMask;
}

export function createBoardChoices(ctx: ChoiceContext) {
  /** Everything else held or down, as `OpenChoice.known` reads it. */
  const known = (self: LandPerm | SourcePerm): OpenChoice['known'] => {
    const out: Array<ManaMask | OpenChoice> = [];
    for (const l of ctx.lands()) if (l !== self) out.push(l.open ?? l.wide ?? unionOf(l.units));
    for (const s of ctx.sources()) if (s !== self) out.push(s.open ?? unionOf(s.units));
    for (const id of ctx.hand()) {
      const f = ctx.cards[id].land;
      if (!f) continue;
      const mask = f.fetch
        ? ctx.fetchAll(f.fetch)
        : unionOf(f.units) | (f.choice ? f.choice.fixed | f.choice.options : 0);
      if (mask) out.push(mask);
    }
    return out;
  };

  const sourcesLeft = (): Int32Array => {
    const left = new Int32Array(6);
    for (let id = 0; id < ctx.cards.length; id++) {
      const n = ctx.libCount[id];
      if (n <= 0 || !ctx.cards[id].land) continue;
      const mask = ctx.targetMask(id);
      for (let b = 0; b < 6; b++) if (mask & (1 << b)) left[b] += n;
    }
    return left;
  };

  const record = (perm: LandPerm | SourcePerm, candidates: ManaMask[]): void => {
    const distinct = [...new Set(candidates.filter(Boolean))];
    if (distinct.length === 0) return;
    perm.wide = unionOf(distinct);
    if (distinct.length > 1)
      perm.open = {
        candidates: distinct,
        common: distinct.reduce((m, c) => m & c),
        known: known(perm),
        left: sourcesLeft(),
        picks: new Map(),
      };
  };

  const options = (fixed: ManaMask, open: ManaMask): ManaMask[] => {
    const out: ManaMask[] = [];
    for (let b = 0; b < 6; b++) if (open & (1 << b)) out.push(fixed | (1 << b));
    return out;
  };

  /** A choose-a-color land or pathway put down from hand. */
  const landDown = (perm: LandPerm, id: number): void => {
    const face = ctx.faceOf(id);
    if (!face.choice) return;
    const { fixed, options: open } = face.choice;
    // Untapped, with another land still in hand: the player plays that one first
    // and chooses this one when they need it.
    const waits =
      ctx.entersUntapped(face, id) &&
      ctx.hand().some((h) => h !== id && ctx.cards[h].landCard && !ctx.faceOf(h).bounce);
    if (waits) perm.wide = fixed | open;
    else record(perm, options(fixed, open));
  };

  /**
   * A land a fetch or a ramp spell searched for. A fetch whose targets come in
   * untapped stays uncracked until the color is wanted; a tapped target had to
   * be named at once.
   */
  const searched = (perm: LandPerm, search: LandSearch): void => {
    let now = 0;
    const later: ManaMask[] = [];
    for (const t of ctx.matchesOf(search)) {
      if (ctx.libCount[t] <= 0 && t !== perm.card) continue;
      if (ctx.searchUntapped(search, t)) now |= ctx.targetMask(t);
      else later.push(ctx.targetMask(t));
    }
    record(perm, [now, ...later]);
  };

  /** A rock that names a color as it enters (Coldsteel Heart). */
  const rockDown = (perm: SourcePerm, fixed: ManaMask, open: ManaMask): void =>
    record(perm, options(fixed, open));

  return { landDown, searched, rockDown };
}

/**
 * Gemstone Caverns in the kept opening hand, when you aren't the starting
 * player: it starts in play with a luck counter, any color, for the price of a
 * card exiled from hand (the priciest spell). Returns the hand index of the
 * Caverns and of the exiled card, or null. Its own random stream, so the games'
 * shuffles stay what they were.
 */
export function cavernsStart(
  cards: readonly ManaCard[],
  hand: readonly number[],
  opponents: number,
  seed: number,
  game: number
): { at: number; exile: number } | null {
  const at = hand.findIndex((id) => cards[id].land?.luck);
  if (at < 0) return null;
  const roll = mulberry32((gameSeed(seed, game) ^ 0x10c4) >>> 0)();
  if (roll >= opponents / (opponents + 1)) return null;
  let exile = -1;
  hand.forEach((id, i) => {
    if (cards[id].landCard) return;
    if (exile < 0 || (cards[id].cost?.mv ?? 0) > (cards[hand[exile]].cost?.mv ?? 0)) exile = i;
  });
  return { at, exile };
}
