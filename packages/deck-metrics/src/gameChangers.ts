import { gcFrontFace } from './gameChangersDrift';

/**
 * Official Commander Game Changers list (Commander Brackets Beta Update,
 * Dec 14, 2026: 59 cards, 60 names).
 *
 * Lives here rather than in either app because BOTH need it and neither can
 * derive it: the frontend uses it as the offline floor under its live
 * `is:gamechanger` Scryfall query, and the backend has no other source at all —
 * the card cache stores a trimmed field set that does not include Scryfall's
 * `game_changer` flag. A second hand-maintained copy would drift, and a drifting
 * game-changer list moves a HARD bracket floor, so the two apps would disagree
 * about a deck's bracket rather than about a detail.
 *
 * Update when the RC publishes a new list: bump GAME_CHANGERS_AS_OF, replace
 * GAME_CHANGER_UPDATE with that announcement's adds and removals, and re-check
 * PERMANENT_FAST_MANA_GAME_CHANGERS (Scryfall has no flag for it, so the drift
 * job can't). Names must match Scryfall exactly ("Narset, Parter of Veils").
 *
 * A double-faced card carries BOTH names, the way the live list is built
 * (`liveGetGameChangerNames` adds the full name and the front face): the full
 * Scryfall name is what a deck card, the tagger and the backend card cache
 * use, the front face is what EDHREC sends. Only the front face used to be
 * here, so wherever this list stood in for the live one (the backend's
 * `check_bracket`, offline, a failed live fetch) a deck running Tergrid
 * counted no Game Changer and read a bracket low. The calibration benchmark
 * (`src/calibration`) checks this list against the official one it was built
 * from, by front face.
 */
export const HARDCODED_GAME_CHANGERS: ReadonlySet<string> = new Set([
  // White
  'Drannith Magistrate',
  'Enlightened Tutor',
  'Farewell',
  'Humility',
  "Serra's Sanctum",
  'Smothering Tithe',
  "Teferi's Protection",
  // Blue
  'Cyclonic Rift',
  'Displacer Kitten',
  'Fierce Guardianship',
  'Force of Will',
  'Gifts Ungiven',
  'Intuition',
  'Mana Drain',
  'Mystical Tutor',
  'Narset, Parter of Veils',
  'Rhystic Study',
  "Thassa's Oracle",
  // Black
  'Ad Nauseam',
  "Bolas's Citadel",
  'Braids, Cabal Minion',
  'Demonic Consultation',
  'Demonic Tutor',
  'Entomb',
  'Griselbrand',
  'Imperial Seal',
  'Necropotence',
  'Opposition Agent',
  'Orcish Bowmasters',
  'Tainted Pact',
  'Tergrid, God of Fright',
  "Tergrid, God of Fright // Tergrid's Lantern",
  'Vampiric Tutor',
  // Red
  'Gamble',
  "Jeska's Will",
  'Underworld Breach',
  // Green
  'Crop Rotation',
  "Gaea's Cradle",
  'Natural Order',
  'Seedborn Muse',
  'Survival of the Fittest',
  'Sylvan Primordial',
  'Worldly Tutor',
  // Multicolor
  'Aura Shards',
  'Grand Arbiter Augustin IV',
  'Notion Thief',
  // Colorless / Lands
  'Ancient Tomb',
  'Chrome Mox',
  'Field of the Dead',
  'Gemstone Caverns',
  'Glacial Chasm',
  'Grim Monolith',
  "Lion's Eye Diamond",
  'Mana Vault',
  "Mishra's Workshop",
  'Mox Amber',
  'Mox Diamond',
  'Mox Opal',
  'The One Ring',
  'The Tabernacle at Pendrell Vale',
]);

/**
 * The Game Changers the Dec 14, 2026 update calls "Permanent Fast Mana":
 * permanents that accelerate how much mana you have access to. Bracket 3 allows
 * none of them and Bracket 4 at most three. Sol Ring is not one.
 *
 * This is the official 12-card sub-list, hand-kept from the article because
 * Scryfall has no flag for it. It is NOT the estimator's soft `FAST_MANA` set
 * (rituals, Spirit Guides and the like), which only feeds the power score.
 * Read by the estimator's fast mana Game Changer floor and the generator's guard.
 */
export const PERMANENT_FAST_MANA_GAME_CHANGERS: ReadonlySet<string> = new Set([
  'Ancient Tomb',
  'Chrome Mox',
  "Gaea's Cradle",
  'Gemstone Caverns',
  'Grim Monolith',
  "Lion's Eye Diamond",
  'Mana Vault',
  "Mishra's Workshop",
  'Mox Amber',
  'Mox Diamond',
  'Mox Opal',
  "Serra's Sanctum",
]);

/** Whether a card is one of the official Permanent Fast Mana Game Changers (by front face). */
export function isPermanentFastManaGameChanger(name: string): boolean {
  return PERMANENT_FAST_MANA_GAME_CHANGERS.has(gcFrontFace(name));
}

/**
 * What the latest announcement (GAME_CHANGERS_AS_OF) changed, front-face names.
 * Replace it, not append to it, with each new announcement.
 */
export const GAME_CHANGER_UPDATE: {
  readonly added: readonly string[];
  readonly removed: readonly string[];
} = {
  added: [
    'Griselbrand',
    'Sylvan Primordial',
    'Entomb',
    'Demonic Consultation',
    'Tainted Pact',
    'Displacer Kitten',
    'Mana Drain',
    'Mox Opal',
    'Mox Amber',
    'Gemstone Caverns',
  ],
  removed: ['Biorhythm', 'Coalition Victory', 'Consecrated Sphinx', 'Panoptic Mirror'],
};

/**
 * Apply the latest announcement to an upstream Game Changer name list
 * (Scryfall's `is:gamechanger`, a cached copy of it, or EDHREC's flag).
 *
 * PRECEDENCE: the committed announcement wins over an upstream flag that has
 * not caught up. Upstream lags the RC by days (Scryfall) or longer (EDHREC),
 * and in that window it would keep flooring a card the RC removed and miss one
 * it added. So a removed card is dropped and an added card is included, and
 * every other upstream name passes through. Once upstream reflects the
 * announcement this is a no-op, and later upstream changes flow as before.
 *
 * ponytail: the delta is only the latest announcement. If upstream re-adds a
 * card this update removed before we ship the next update, the card stays off
 * until GAME_CHANGER_UPDATE is replaced; the weekly drift job flags that case.
 */
export function reconcileGameChangers(upstream: Iterable<string>): Set<string> {
  const removed = new Set(GAME_CHANGER_UPDATE.removed);
  const out = new Set<string>();
  for (const name of upstream) if (!removed.has(gcFrontFace(name))) out.add(name);
  for (const name of GAME_CHANGER_UPDATE.added) out.add(name);
  return out;
}

/**
 * One card's upstream Game Changer flag with the latest announcement applied
 * (the per-card form of {@link reconcileGameChangers}): an added card is a Game
 * Changer whatever the flag says, a removed one is not.
 */
export function reconcileGameChangerFlag(name: string, flagged: boolean | undefined): boolean {
  const front = gcFrontFace(name);
  if (GAME_CHANGER_UPDATE.added.includes(front)) return true;
  return !!flagged && !GAME_CHANGER_UPDATE.removed.includes(front);
}

/** A card the latest announcement took off the list, so an upstream flag naming it is stale (see {@link reconcileGameChangers}). */
export function isRemovedGameChanger(name: string): boolean {
  return GAME_CHANGER_UPDATE.removed.includes(gcFrontFace(name));
}
