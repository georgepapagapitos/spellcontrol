// The extra-turn signal as the bracket floor and the generator's ceiling count
// it (E1153). Split out of index.ts (file size ratchet); index.ts re-exports it.
import type { TagLookup } from './index';

/**
 * Cards the upstream Scryfall `extra-turn` oracle tag lists that don't give
 * their controller an extra turn as what the card is for. Two extra turns floor
 * a deck at Bracket 4, so a walker's ultimate or a turn handed to an opponent
 * must not count. The real oracle text of every tagged card is pinned in
 * calibration/fixtures/extra-turn-oracle.json and checked against this list.
 */
const EXTRA_TURN_FALSE_POSITIVES: ReadonlySet<string> = new Set([
  // A planeswalker's ultimate, or a card that only grants one.
  'Ral Zarek',
  'Mu Yanling',
  'Teferi, Master of Time',
  'Teferi, Timebender',
  'Ichormoon Gauntlet',
  // The extra turn goes to an opponent, or to whoever wins a reveal.
  'Emrakul, the Promised End',
  'Eon Frolicker',
  'Perch Protection',
  'Timesifter',
  // Skips a turn to take one back: no turn gained.
  'Wormfang Manta',
  'Magosi, the Waterveil',
  // Conditional or incidental: a stax piece that takes a turn when it dies, a
  // turn only at 5 life or less, only if an opponent cast a blue spell, only
  // once a five-card pile is replayed, only after an eight-mana transform.
  "Ugin's Nexus",
  'Second Chance',
  'Seedtime',
  'Search the City',
  'Ultimecia, Time Sorceress // Ultimecia, Omnipotent',
  'Ultimecia, Time Sorceress',
]);

/** A tagged extra-turn card minus the curated false positives. */
export function isExtraTurnFloor(name: string, tags: TagLookup): boolean {
  return tags.isExtraTurn(name) && !EXTRA_TURN_FALSE_POSITIVES.has(name);
}
