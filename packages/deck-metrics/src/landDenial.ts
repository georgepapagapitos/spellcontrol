// The mass land denial signal as the bracket floor and the generator's ceiling
// count it: the upstream Scryfall `mass-land-denial` oracle tag, corrected
// against Wizards' definition. Split out of index.ts (file size ratchet);
// index.ts re-exports it.
//
// The definition (Commander Brackets Beta introduction, 2025-02-11, not
// restated since): cards that regularly destroy, exile or bounce lands, keep
// them tapped, or change the mana of four or more lands per player without
// replacing them.
//   - https://magic.wizards.com/en/news/announcements/introducing-commander-brackets-beta
// The real oracle text of every card listed here is pinned in
// calibration/fixtures/land-denial-oracle.json and checked in landDenial.test.ts.
import type { TagLookup } from './index';

/**
 * Tagged cards that don't meet the definition. A card is left out only when its
 * text shows it: the affected player picks what to lose and nothing says lands,
 * or it cannot reach many lands. A card that is a judgment call stays counted.
 */
const MLD_FALSE_POSITIVES: ReadonlySet<string> = new Set([
  // Permanents of the player's own choice: lands can all be kept.
  'Pox Plague',
  'Spelltithe Enforcer', // a tax: pay {1} or sacrifice any permanent
  'Curse of the Cabal', // one player
  'Tainted Aether', // a creature or a land
  "Nature's Wrath", // the color permanent or the land
  'Liliana of the Veil', // one player, one pile
  // Planeswalker ultimates that are not a land attack.
  'Liliana, Dreadhorde General', // a whole-board wipe down to one of each type
  'Ajani Vengeant', // one player's lands, on the -7
  'Dovin Baan', // locks two permanents of any kind
  // Cannot reach many lands.
  'Damping Sphere', // taxes mana and spells
  "Tsabo's Web", // only lands with a non-mana ability
  'Volcanic Awakening', // one land, unless other spells were cast first
]);

/**
 * Cards that meet the definition and the tag misses. Vorinclex, Voice of Hunger
 * is not one: the introduction's Q&A said it doesn't fully fit the description
 * and kept it out of low brackets as a Game Changer, which it no longer is.
 */
const MLD_MISSED_BY_TAG: ReadonlySet<string> = new Set(['Destructive Force', 'Sway of the Stars']);

/** Mass land denial: a tagged or listed card minus the curated false positives. */
export function isMassLandDenialFloor(name: string, tags: TagLookup): boolean {
  if (MLD_FALSE_POSITIVES.has(name)) return false;
  return MLD_MISSED_BY_TAG.has(name) || tags.isMassLandDenial(name);
}
