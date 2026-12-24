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
  permOf: (
    card: ManaCard,
    base: ManaCard,
    units: (c: ManaCard) => ManaMask[]
  ) => { bit?: number; alt?: ManaMask[] };
  /** The restricted sources that can pay for this card. */
  profileOf: (card: ManaCard, commander: boolean) => number;
}

export function createRestrictions(cards: readonly ManaCard[], deck: ManaDeck): Restrictions {
  const tribe = chosenTribeOf(deck);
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
  return {
    bitOf: (name) => bits.get(name) ?? 0,
    permOf: (card, base, units) => {
      const bit = bits.get(card.name);
      return bit && card !== base ? { bit, alt: units(base) } : {};
    },
    profileOf: (card, commander) => {
      let profile = 0;
      for (const source of list) {
        const filters = source.spend!.restriction!.filters;
        if (filters.some((f) => matches(f, card, commander, tribe, color, true)))
          profile |= bits.get(source.name) as number;
      }
      return profile;
    },
  };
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
