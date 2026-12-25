/**
 * Restricted mana counted card by card, for the deck page
 * (`ManaSimOptions.deckPage`): Unclaimed Territory pays any color for the
 * creature type a player would name and colorless for everything else, so each
 * card is measured, and cast, with the mana it can use. Without the option the
 * engine reads a share of the deck per game instead (`./spend.ts`).
 *
 * Each restricted source gets a bit; a card's `profile` is the bits of the
 * sources that can pay for it.
 */

import type { PoolUnit } from './cost';
import { chosenColorOf, chosenTribeOf, matches } from './spend';
import type { ManaCard, ManaDeck, ManaMask } from './types';

export interface Restrictions {
  /** The card's bit as a restricted source; 0 for any other card. */
  bitOf: (name: string) => number;
  /**
   * For a permanent just put down: its bit and the units any other card gets,
   * when this game reads it with its restricted mana (`card` isn't `base`).
   */
  permOf: (card: ManaCard, base: ManaCard) => { bit?: number; alt?: ManaMask[] };
  /** The restricted sources that can pay for this card. */
  profileOf: (card: ManaCard, commander: boolean) => number;
}

/** Null when the deck has no restricted source, so it plays and measures as any other. */
export function createRestrictions(
  cards: readonly ManaCard[],
  deck: ManaDeck
): Restrictions | null {
  // A land that offers a list of types names the deck's best one on it.
  const tribes = new Map<string, string | null>();
  const tribeFor = (among?: readonly string[]): string | null => {
    const key = among?.join() ?? '';
    let tribe = tribes.get(key);
    if (tribe === undefined) tribes.set(key, (tribe = chosenTribeOf(deck, among)));
    return tribe;
  };
  const color = chosenColorOf(deck);
  const bits = new Map<string, number>();
  const list: ManaCard[] = [];
  for (const c of [...cards, ...deck.commanders]) {
    // ponytail: 31 restricted sources; one past that pays for any card. Use a
    // bigger set if a deck ever runs that many.
    if (!c.spend?.restriction?.filters.length || bits.has(c.name) || list.length >= 31) continue;
    bits.set(c.name, 1 << list.length);
    list.push(c);
  }
  if (list.length === 0) return null;
  return {
    bitOf: (name) => bits.get(name) ?? 0,
    permOf: (card, base) => {
      const bit = bits.get(card.name);
      if (!bit || card === base) return {};
      // A land's fallback units are read off its base face when the pool is built.
      if (base.land) return { bit };
      return { bit, alt: base.ramp?.kind === 'source' ? base.ramp.units.slice() : [] };
    },
    profileOf: (card, commander) => {
      let profile = 0;
      for (const source of list) {
        const filters = source.spend!.restriction!.filters;
        if (filters.some((f) => matches(f, card, commander, tribeFor(f.among), color, true)))
          profile |= bits.get(source.name) as number;
      }
      return profile;
    },
  };
}

/** What one card may spend of the pool, as masks; `whole` when that is all of it. */
export function masksFor(
  pool: readonly PoolUnit[],
  profile: number,
  whole: ManaMask[]
): ManaMask[] {
  let masks: ManaMask[] | null = null;
  for (let i = 0; i < pool.length; i++) {
    const u = pool[i];
    const blocked = u.bit !== undefined && !(profile & u.bit);
    if (blocked && !masks) masks = whole.slice(0, i);
    if (masks) {
      const mask = blocked ? u.alt : u.mask;
      if (mask) masks.push(mask);
    }
  }
  return masks ?? whole;
}

/** The restricted sources drawn or in play: no other can change what a cost can be paid with. */
export function drawnSources(
  hand: readonly number[],
  bitById: readonly number[],
  ...perms: ReadonlyArray<ReadonlyArray<{ bit?: number }>>
): number {
  let bits = 0;
  for (const id of hand) bits |= bitById[id];
  for (const list of perms) for (const p of list) bits |= p.bit ?? 0;
  return bits;
}

/**
 * The pool as one card may spend it: a unit it can't use reads as the source's
 * unrestricted mana, or is left out. `at` maps each unit back to the pool.
 * Null when the whole pool is usable as it is.
 */
export function usableBy(
  pool: readonly PoolUnit[],
  profile: number
): { units: PoolUnit[]; at: number[] } | null {
  if (!pool.some((u) => u.bit && !(profile & u.bit))) return null;
  const units: PoolUnit[] = [];
  const at: number[] = [];
  pool.forEach((u, i) => {
    const blocked = u.bit && !(profile & u.bit);
    if (blocked && !u.alt) return;
    units.push(blocked ? { ...u, mask: u.alt as number } : u);
    at.push(i);
  });
  return { units, at };
}
