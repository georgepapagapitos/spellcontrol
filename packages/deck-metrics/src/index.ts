export { checkRoleEvidence } from './roleEvidence';
export { diffGameChangers, GAME_CHANGERS_AS_OF, type GameChangerDrift } from './gameChangersDrift';
export * from './gameChangers';
import { isPermanentFastManaGameChanger } from './gameChangers';
export * from './bracketScheme';
import type { BracketScheme } from './bracketScheme';
export { isIncidentalRampByTags, isRampByTags } from './rampRole';
import { isRampByTags } from './rampRole';
export {
  readSpeed,
  SPEED_MIN_RUNS,
  TURN_EXPECTATIONS,
  usableClock,
  type ClockSignal,
  type SpeedReading,
} from './speed.js';

// ── Types ──────────────────────────────────────────────────────────────────

/**
 * Tag membership, INJECTED rather than imported.
 *
 * The estimator's signals (mass land denial, extra turns, tutors,
 * counterspells) are tag lookups, and in the frontend those live in
 * `deck-builder/services/tagger/client.ts` — a ~1000-line module that lazily
 * `fetch`es `tagger-tags.json` into a module-global `tagSets`. Importing it
 * here would drag network I/O into an isomorphic package AND, worse, fail
 * SILENTLY on the server: every predicate there returns `false`/`null` when
 * `tagSets` is null, so a backend caller would score every deck as having no
 * mass land denial, no extra turns and no roles. It would not throw — it would
 * just be wrong.
 *
 * So the two primitives are parameters. Each caller binds its own source: the
 * frontend passes the tagger client, the backend passes a lookup over its own
 * copy of the tag data. This mirrors `gameChangerNames`, which was already
 * threaded in as a parameter for exactly this reason.
 */
export interface TagLookup {
  /** Does `name` carry the tagger tag `tag` (e.g. 'tutor', 'counterspell')? */
  hasTag(name: string, tag: string): boolean;
  /** Primary role, or null when untagged / tag data unavailable. */
  getCardRole(name: string): RoleKey | null;
  /** otag:mass-land-denial membership. */
  isMassLandDenial(name: string): boolean;
  /** otag:extra-turn membership. */
  isExtraTurn(name: string): boolean;
}

export type RoleKey = 'ramp' | 'removal' | 'boardwipe' | 'cardDraw';

/**
 * A Spellbook combo as the deck's combo detection reports it. Structurally
 * identical to the frontend's `DetectedCombo` (deck-builder/types) — redeclared
 * here so the package stays dependency-free; the frontend type is assignable.
 */
export interface DetectedCombo {
  comboId: string;
  cards: string[];
  results: string[];
  isComplete: boolean;
  missingCards: string[];
  deckCount: number;
  bracket: number | null;
  bracketTag?: string | null;
  cardCount: number;
  /** Does the deck satisfy every unnamed-card ("template") requirement this
   *  combo carries (see `resolveComboTemplates` in template-query.ts)? Unset
   *  on combos with no `--` suffix (nothing to resolve) and on estimations
   *  persisted before this field existed — both read as "unresolved" by
   *  `needsUnnamedCard`, which is the conservative default. */
  templatesSatisfied?: boolean;
}

export interface BracketEstimation {
  bracket: 1 | 2 | 3 | 4 | 5;
  label: string;
  hardFloors: BracketFloor[];
  softScore: number;
  breakdown: BracketBreakdown;
  /** The bracket scheme the estimate was computed under, stamped where the
   *  app persists it (`stampEstimate`), never by the estimator. Absent =
   *  legacy. Read the number through `normalizeEstimatedBracket` (E1153). */
  scheme?: BracketScheme;
}

export interface BracketFloor {
  bracket: number;
  reason: string;
  detail?: string;
  /**
   * Set on a Bracket 4 combo floor that rests on Commander Spellbook's
   * Ruthless rating alone: the list has too few tutors and fast mana to count
   * as fast, the combos aren't redundant, and none uses the commander. Holds
   * the Ruthless two-card combos, one array of pieces each. Whether such a
   * combo comes together early is a judgment the rating makes for us, so the
   * estimate reads borderline (see `ratingOnlyComboFloor`).
   */
  ruthlessCombos?: string[][];
}

export interface BracketBreakdown {
  gameChangerCount: number;
  gameChangerNames: string[];
  massLandDenialCount: number;
  massLandDenialNames: string[];
  extraTurnCount: number;
  extraTurnNames: string[];
  /** Game Changers that are also Permanent Fast Mana Game Changers (Dec 2026
   *  update): any one floors at 4, four or more at 5. Optional: estimations
   *  persisted before the update don't carry it. */
  fastManaGameChangerCount?: number;
  fastManaGameChangerNames?: string[];
  twoCardComboCount: number;
  multiCardComboCount: number;
  /** Pieces of the combos counted above, deduped, for the floor's card chips.
   *  Optional: estimations persisted before it existed don't carry it. */
  comboPieceNames?: string[];
  /** Complete combos Spellbook rates Exhibition/Core: shown, never a floor. */
  lowPowerComboCount?: number;
  /** Every complete combo that set no floor (those loops, plus a lone combo
   *  under the floor gate), one array of pieces per combo, for the Bracket panel. */
  loopCombos?: string[][];
  /** Independent engines among them (lines through one card count once);
   *  drives the power signal's combo-engine points. */
  loopEngineCount?: number;
  fastManaCount: number;
  fastManaNames: string[];
  tutorCount: number;
  tutorNames: string[];
  staxPieceCount: number;
  staxPieceNames: string[];
  averageCmc: number;
  interactionCount: number;
}

// ── Constants ──────────────────────────────────────────────────────────────

/** The bracket names of the Commander Brackets Beta Update of 2026-12-14. */
export const BRACKET_LABELS: Record<number, string> = {
  1: 'Exhibition',
  2: 'Battlecruiser',
  3: 'Clash',
  4: 'High-Power',
  5: 'Unlimited',
};

/** Human label for a bracket number (1–5). Falls back to the number itself. */
export function bracketLabel(bracket: number): string {
  return BRACKET_LABELS[bracket] ?? String(bracket);
}

/**
 * Build a {@link TagLookup} over raw tagger data (`{ tag: [cardName, …] }`).
 *
 * The role PRECEDENCE encoded here is the thing worth sharing — not the lookup
 * itself. `getCardRole` folds four tags into `ramp` (minus incidental ramp, see
 * `rampRole.ts`) and six into `cardDraw`, and
 * checks boardwipe before removal because boardwipe is the more specific claim.
 * A second copy of those rules on the server would not fail loudly when it
 * drifted; it would quietly classify cards differently and hand back a bracket
 * that disagrees with the one the user is looking at.
 *
 * The frontend's tagger client keeps its own copy of these predicates because it
 * also serves cube roles, subtypes and UI labels — but
 * `taglookup-parity.test.ts` pins the two against each other.
 */
export function createTagLookup(tags: Record<string, readonly string[]>): TagLookup {
  const sets: Record<string, Set<string>> = {};
  for (const tag in tags) sets[tag] = new Set(tags[tag]);
  const has = (tag: string, name: string) => sets[tag]?.has(name) ?? false;

  return {
    hasTag: (name, tag) => has(tag, name),
    isMassLandDenial: (name) => has('mass-land-denial', name),
    isExtraTurn: (name) => has('extra-turn', name),
    getCardRole: (name) => {
      // Priority order — boardwipe before removal, it is the more specific tag.
      if (has('boardwipe', name)) return 'boardwipe';
      if (has('removal', name)) return 'removal';
      if (isRampByTags((tag) => has(tag, name))) return 'ramp';
      if (
        has('card-advantage', name) ||
        has('tutor', name) ||
        has('draw', name) ||
        has('wheel', name) ||
        has('looting', name) ||
        has('cantrip', name)
      ) {
        return 'cardDraw';
      }
      return null;
    },
  };
}

/**
 * Mana acceleration sources used as a power-density soft signal. The UI calls
 * this "mana acceleration", not "fast mana": since the December 2026 update
 * "fast mana" names the official Permanent Fast Mana Game Changers
 * (`PERMANENT_FAST_MANA_GAME_CHANGERS`), a different and much shorter list
 * that sets hard floors. This set includes rituals and Spirit Guides and only
 * moves the soft score.
 *
 * Excludes Sol Ring: the RC and the wider community treat it as a
 * precon-staple exempt from "fast mana" — it appears in every precon
 * and is explicitly allowed in brackets 1–2. Including it here would
 * penalize every casual deck unfairly.
 *   - https://tcgprotectors.com/blogs/mtg-deck-building-guides/mtg-commander-bracket-system-2026-explained
 */
const FAST_MANA = new Set([
  'Mana Crypt',
  'Mana Vault',
  'Grim Monolith',
  'Chrome Mox',
  'Mox Diamond',
  "Lion's Eye Diamond",
  'Lotus Petal',
  'Mox Opal',
  'Mox Amber',
  'Dark Ritual',
  'Cabal Ritual',
  'Simian Spirit Guide',
  'Elvish Spirit Guide',
  'Rite of Flame',
  'Pyretic Ritual',
  'Desperate Ritual',
  'Culling the Weak',
  'Gemstone Caverns',
  'Ancient Tomb',
  'Jeweled Lotus',
]);

/**
 * Extra-turn floor: two or more extra-turn cards floor at Bracket 4.
 *
 * The December 14, 2026 update sets Brackets 1-3 at "no intent to take
 * multiple extra turns": a single Time Warp is fine, two are not, and neither
 * is one Time Warp in a deck that can recur it. Bracket 4 allows extra turns
 * outright. A count can't see recursion, so a lone extra-turn card never
 * floors, whatever recursion the deck runs (a known gap, ruling D6; the Bracket
 * panel says so).
 *   - https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-december-14-2026
 */
const EXTRA_TURN_FLOOR_THRESHOLD = 2;
const EXTRA_TURN_FLOOR_BRACKET = 4;

/**
 * Cards the upstream Scryfall `mass-land-denial` oracle tag mislabels — they are
 * not mass land denial, but the tag (108 cards) sweeps in a planeswalker, a
 * spot-land-destruction walker, an untap-lock walker, and a spell-tax artifact.
 * Because mass land denial is the single harshest floor (→ Bracket 5), one bad
 * tag turns a Bracket 2 precon into Bracket 5. Guard the known false positives here.
 *
 * Gideon, Champion of Justice and Whims of the Fates are deliberately NOT here
 * (ruling of 2026-09-23): Gideon's −15 exiles every land, and Whims can take a
 * whole pile of them, and Commander Spellbook's land-denial list counts both.
 * Matching it keeps our floor the one players see on Spellbook and Archidekt.
 */
const MLD_FALSE_POSITIVES = new Set([
  'Ajani Vengeant', // -2 destroys a *single* land — spot, not mass
  'Dovin Baan', // -7 locks untap of permanents — not land-specific
  'Damping Sphere', // taxes spells / slows fast mana — a tax, not land denial
  // -9 forces "sacrifice all but one permanent of each type" — lands are only
  // incidental collateral in a whole-board wipe, not a dedicated land-denial effect
  'Liliana, Dreadhorde General',
  // -6 forces a *single* target player to sac half their permanents (their own
  // choice of pile) — same "not actually land-specific" overreach as above
  'Liliana of the Veil',
]);

/**
 * Interaction-percentage thresholds (proportion of non-land cards that are
 * removal or boardwipes). Derived from ScrollVault's bracket calculator,
 * which buckets bracket 1–2 decks at 8–15% interaction density and
 * bracket 4–5 decks at 15–28%.
 *   - https://scrollvault.net/tools/commander-bracket/
 *
 * Linearly map [0.10, 0.22] to [0, INTERACTION_CAP] points.
 */
const INTERACTION_PCT_MIN = 0.1;
const INTERACTION_PCT_MAX = 0.22;
const INTERACTION_CAP = 15;
/** Roles `roleCounts` already counts as interaction. */
const INTERACTION_ROLES: ReadonlySet<RoleKey | null> = new Set(['removal', 'boardwipe']);
/** Approximate non-land count for a 100-card Commander deck (37 lands). */
const COMMANDER_NONLAND_COUNT = 63;

/**
 * Canonical "stax piece" cards — resource-denial / lock / tax effects that
 * either slow opponents significantly or lock the game.
 *
 * Scryfall's only related oracle tag is `otag:stasis`, which covers ~12
 * tap-down effects (Winter Orb, Static Orb, Stasis, etc.) and misses the
 * larger spell-tax / cost-tax / strategy-hate body of stax cards. The
 * SpellControl tagger doesn't carry a stax tag either. So we maintain a
 * curated list here — the cEDH/competitive Commander community treats
 * these as the canonical pool. None of them currently overlap with the
 * Game Changers list (Trinisphere is neither list — cut from both after
 * calibration); if a future list update puts one on both, that's harmless,
 * since the floors stack.
 *
 * Floor thresholds parallel the combo logic:
 *  - 3+ pieces → bracket 3 floor (deliberate stax presence)
 *  - 5+ pieces → bracket 4 floor (stax-focused strategy)
 */
// Only genuine *lock / resource-denial* pieces floor the bracket. We deliberately
// exclude single-bodied "hatebears" / spell-tax creatures (Thalia, Esper Sentinel,
// Aven Mindcensor, Archon of Emeria, Eidolon of Rhetoric, Spirit of the Labyrinth,
// Vryn Wingmare, Glowrider, Notion Thief): these appear in plenty of casual Bracket
// 2 decks, and counting three of them as a "stax strategy" over-rated white/blue
// fair decks to Bracket 3 (audit P2 #8). What stays here are effects that, in
// numbers, actually lock the game (tap-down, sphere taxes, artifact/ability denial).
const STAX_PIECES = new Set([
  // Tap-down / mana denial (otag:stasis subset)
  'Winter Orb',
  'Static Orb',
  'Stasis',
  'Rising Waters',
  'Damping Field',
  'Smoke',
  'Imi Statue',
  // Sphere / cost-tax stax staples
  'Sphere of Resistance',
  'Thorn of Amethyst',
  'Lodestone Golem',
  'Damping Sphere',
  'Rule of Law',
  // Cumulative-upkeep / artifact stax
  'Smokestack',
  'Tangle Wire',
  // Activated-ability / artifact hate
  'Cursed Totem',
  'Null Rod',
  'Stony Silence',
  'Collector Ouphe',
  'Linvala, Keeper of Silence',
]);

const STAX_FLOOR_BRACKET_3_THRESHOLD = 3;
const STAX_FLOOR_BRACKET_4_THRESHOLD = 5;

/**
 * The estimator's default/minimum auto-assigned bracket: Battlecruiser (2), not
 * Exhibition (1). See the rationale at the `floor` computation in
 * `estimateBracket`. Bracket 1 is a theme-build intent, never inferred from card
 * power, so the estimator floors here.
 */
export const BASELINE_BRACKET = 2;

/** The bracket the hard floors force: the strongest one, or the baseline when none fire. */
export function floorOf(hardFloors: readonly BracketFloor[]): number {
  return hardFloors.length > 0 ? Math.max(...hardFloors.map((f) => f.bracket)) : BASELINE_BRACKET;
}

/**
 * The soft score's weights and thresholds. Exported so the breakdown UI reads
 * the same numbers instead of mirroring them by hand.
 */
export const SOFT_SCORE = {
  fastManaPer: 8,
  fastManaCap: 40,
  tutorPer: 5,
  tutorCap: 25,
  curveThreshold: 3.5,
  curvePer: 15,
  curveCap: 20,
  interactionCap: 15,
  /** Per complete loop that sets no floor (drawing your library, say). A precon
   *  run (2026-09-23) topped out at 50 with these, well under `bumpAt`. */
  enginePer: 10,
  engineCap: 20,
  /** A deck below floor 4 moves up one bracket at this score. */
  bumpAt: 66,
  /** A deck at floor 4 reads as Bracket 5 (Unlimited) at this score: the
   *  power route to 5 (ruling D5). Most of Bracket 5 is reached by contents
   *  instead (seven Game Changers, four fast-mana Game Changers, land denial).
   *  Refit 2026-12-15 on the relabeled corpus: every floor-4 deck labeled 4
   *  scores 56 or less (precons 40 or less), the two floor-4 tournament lists
   *  score 81 and 95, so 70 sits in the middle of that gap. It was 80 when 5
   *  meant cEDH alone; old Optimized decks now belong at 5 too. */
  unlimitedAt: 70,
  /** How close the power signal has to sit to `bumpAt`/`unlimitedAt` (either
   *  side) to call the deck borderline between its bracket and the neighboring
   *  one — see {@link bracketBorderline}. */
  borderlineWithin: 6,
  /** ...and runs at least this many Game Changers. The premier tutors and fast
   *  mana top-end decks are built on are mostly on the list: all 17 decks
   *  declared cEDH in a 71-deck Archidekt corpus (2026-09-23) ran 5 or more. */
  unlimitedMinGameChangers: 4,
} as const;

/** The soft-score components computable from the breakdown alone
 *  (interaction needs the deck's non-land count, so it isn't here). */
export function softScorePoints(
  b: Pick<BracketBreakdown, 'fastManaCount' | 'tutorCount' | 'averageCmc' | 'loopEngineCount'>
): { fastMana: number; tutors: number; curve: number; engines: number } {
  const s = SOFT_SCORE;
  return {
    fastMana: Math.min(s.fastManaCap, b.fastManaCount * s.fastManaPer),
    tutors: Math.min(s.tutorCap, b.tutorCount * s.tutorPer),
    curve: Number.isFinite(b.averageCmc)
      ? Math.min(s.curveCap, Math.max(0, (s.curveThreshold - b.averageCmc) * s.curvePer))
      : 0,
    engines: Math.min(s.engineCap, (b.loopEngineCount ?? 0) * s.enginePer),
  };
}

/**
 * How many independent combo engines the deck has: every group of lines that
 * runs through one shared card counts once, since one cut or one counterspell
 * stops them all. Four combos that all need Gorma, the Gullet are one engine
 * (that floored the Witherbloom Pestilence precon at B4); two separate packages
 * of four are two engines, not five. Hubs are taken heaviest first, ties by
 * name so the answer doesn't depend on input order. An exempt piece (the
 * commander) is always available, so lines through it don't collapse.
 */
function independentLines(
  combos: readonly DetectedCombo[],
  weight: (c: DetectedCombo) => number,
  exempt: ReadonlySet<string>
): number {
  let remaining = [...combos];
  let lines = 0;
  for (;;) {
    const shared = new Map<string, { weight: number; count: number }>();
    for (const c of remaining) {
      for (const piece of new Set(c.cards)) {
        if (exempt.has(piece)) continue;
        const e = shared.get(piece) ?? { weight: 0, count: 0 };
        e.weight += weight(c);
        e.count += 1;
        shared.set(piece, e);
      }
    }
    const hub = [...shared.entries()]
      .filter(([, e]) => e.count >= 2)
      .sort(([a, x], [b, y]) => y.weight - x.weight || a.localeCompare(b))[0];
    if (!hub) break;
    const [piece, e] = hub;
    lines += Math.min(1, e.weight);
    remaining = remaining.filter((c) => !c.cards.includes(piece));
  }
  return lines + remaining.reduce((sum, c) => sum + weight(c), 0);
}

/**
 * Why the deck sits where it does, strongest first: each hard floor, then the
 * power signal when it lifted the bracket above the floors. Works on persisted
 * estimations too, since it reads only fields every estimation carries.
 */
export function bracketReasons(est: BracketEstimation): string[] {
  const reasons = [...est.hardFloors].sort((a, b) => b.bracket - a.bracket).map((f) => f.reason);
  if (est.bracket > floorOf(est.hardFloors)) {
    reasons.push(`power signal ${est.softScore}/100`);
  }
  return reasons;
}

/**
 * Where a deck's bracket comes from, for the "borderline" / source line shown
 * beside the estimate: `'contents'` when a hard floor set it (the certain
 * case — specific cards are why), `'power'` when the soft power signal is
 * what lifted it above the floor (a bump or a cEDH read), or `'baseline'`
 * when neither fired and it sits at the Core default. Works on persisted
 * estimations too, since it reads only fields every estimation carries.
 */
export function bracketSource(est: BracketEstimation): 'contents' | 'power' | 'baseline' {
  const floor = floorOf(est.hardFloors);
  if (est.bracket > floor) return 'power';
  if (est.hardFloors.length > 0) return 'contents';
  return 'baseline';
}

/**
 * The Bracket 4 combo floor, when it is the only thing holding the deck at 4
 * and it rests on Spellbook's Ruthless rating alone (`BracketFloor.ruthlessCombos`).
 * Without it the deck would read Bracket 3: its other floors are 3 or lower.
 * The Bracket panel argues this call both ways, and `bracketBorderline` reads 3/4.
 *
 * Only an estimate persisted before the December 2026 update carries it: since
 * then every counted two-card combo floors at 4 whatever its rating, so the
 * estimator no longer sets `ruthlessCombos`.
 */
export function ratingOnlyComboFloor(est: BracketEstimation): BracketFloor | null {
  const atFour = est.hardFloors.filter((f) => f.bracket >= 4);
  return atFour.length === 1 && atFour[0].ruthlessCombos?.length ? atFour[0] : null;
}

/**
 * The neighboring bracket when the estimate could reasonably read one
 * bracket over — else `null`. A Bracket 4 that rests on Spellbook's rating
 * alone (`ratingOnlyComboFloor`, only on an estimate persisted before the
 * December 2026 update) is borderline 3. Otherwise only the soft power signal
 * can make a deck borderline:
 *   - floor < 4: `bumpAt` (66) is the threshold, either side. Below it, the
 *     neighbor is the bump target (`floor + 1`, capped at 4); at/above it
 *     (already bumped), the neighbor is the floor itself.
 *   - floor 4: `unlimitedAt` applies only when the deck also clears
 *     `unlimitedMinGameChangers` — without enough Game Changers the power
 *     route to 5 isn't reachable at any score, so there's no borderline to
 *     report. Below the threshold the neighbor is 5; at/above it the neighbor is 4.
 *   - floor 5: the contents set it, so no score moves it.
 */
export function bracketBorderline(est: BracketEstimation): number | null {
  if (est.bracket === 4 && ratingOnlyComboFloor(est)) return 3;
  const floor = floorOf(est.hardFloors);
  const { softScore } = est;
  const within = SOFT_SCORE.borderlineWithin;

  if (floor < 4) {
    if (Math.abs(softScore - SOFT_SCORE.bumpAt) > within) return null;
    const bumped = Math.min(floor + 1, 4);
    return softScore >= SOFT_SCORE.bumpAt ? floor : bumped;
  }
  if (floor >= 5) return null;

  if (est.breakdown.gameChangerCount < SOFT_SCORE.unlimitedMinGameChangers) return null;
  if (Math.abs(softScore - SOFT_SCORE.unlimitedAt) > within) return null;
  return softScore >= SOFT_SCORE.unlimitedAt ? 4 : 5;
}

/**
 * True when `name` is a canonical stax / lock piece (the same curated pool the
 * estimator counts for its stax floors). Exposed so the Bracket Fit replacement
 * finder can refuse to swap in another stax piece — which would re-trigger the
 * very floor the cut was meant to lower.
 */
export function isStaxPiece(name: string): boolean {
  return STAX_PIECES.has(name);
}

// Mass-land-denial as the bracket floor counts it: a tagged MLD card minus the
// curated false-positives. Exported so generation can gate on the exact same
// signal the estimator uses (one source of truth for the floor).
export function isMassLandDenialFloor(name: string, tags: TagLookup): boolean {
  return tags.isMassLandDenial(name) && !MLD_FALSE_POSITIVES.has(name);
}

// Game Changer membership as both the estimator's floor and BracketGuard's
// pick-time ceiling count it — a thin wrapper (not a curated list, since GC
// membership is the live/hardcoded Set threaded in from getGameChangerNames())
// so the two never fork onto separately-inlined `.has()` checks (E104).
export function isGameChangerCard(name: string, gameChangerNames: Set<string>): boolean {
  return gameChangerNames.has(name);
}

// Fast mana / tutors drive the estimator's SOFT score (the `floor+1` bump),
// which the pick-time BracketGuard doesn't cap. Exported as the exact same
// predicates the estimator counts below, so the generation convergence pass can
// refuse to swap one back in and re-inflate the soft score it just lowered.
export function isFastMana(name: string): boolean {
  return FAST_MANA.has(name);
}

export function isTutor(name: string, tags: TagLookup): boolean {
  // Mirror the estimator's tutor count: only cardDraw-role tutors. Cards like
  // Cultivate carry the tutor tag but are primarily ramp, not tutoring. And not
  // a search that only finds lands (Expedition Map, Urza's Cave, fetch lands):
  // 84% of the "tutors" counted across 197 precons were those (2026-09-23), so
  // three-quarters of precons scored tutor points with no real tutor at all.
  return (
    tags.hasTag(name, 'tutor') &&
    !tags.hasTag(name, 'land-tutor') &&
    tags.getCardRole(name) === 'cardDraw'
  );
}

/**
 * Tutor handling — known divergence from current strict-RC text.
 *
 * The October 2025 RC update **removed tutor restrictions entirely** from
 * brackets 1-3 (relying on the Game Changers list to catch the most
 * powerful tutors: Demonic, Vampiric, Imperial Seal, Mystical, etc.):
 *   - https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-october-21-2025
 *
 * However, ScrollVault (the most-validated community bracket calculator,
 * claiming 97.2% exact-bracket accuracy) still uses tutor count as a soft
 * signal:
 *   - https://scrollvault.net/tools/commander-bracket/
 *
 * The December 14, 2026 update sets no tutor rule either; it only adds
 * Entomb, Demonic Consultation and Tainted Pact to the Game Changers.
 *
 * We follow ScrollVault here — tutors contribute to the soft score but
 * don't trigger any hard floor. The strict-RC interpretation can be
 * obtained by passing roleCounts that don't have a tutor signal, since
 * this only affects soft scoring, not floors.
 */

// ── Estimation ─────────────────────────────────────────────────────────────

/**
 * Deck-relative assembly speed score, mirroring ScrollVault's acceleration model.
 * B4 threshold is score >= 4.
 * - fastMana.length >= 5: +3; 3–4: +2; <3: +0
 * - tutors.length  >= 6: +2; 4–5: +1; <4: +0
 */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function accelerationScore(fastMana: string[], tutors: string[]): number {
  const fastScore = fastMana.length >= 5 ? 3 : fastMana.length >= 3 ? 2 : 0;
  const tutorScore = tutors.length >= 6 ? 2 : tutors.length >= 4 ? 1 : 0;
  return fastScore + tutorScore;
}

/**
 * Combo *redundancy* escalates a deck's multi-card lines to B4 the same way raw
 * speed does. The acceleration model gauges "can I assemble a combo early?" via
 * fast mana + tutors, but it misses that many *interchangeable* combos are
 * themselves a consistency engine: with this many lines a deck reliably draws
 * into one without needing tutors.
 *
 * Threshold 4 was calibrated against the E48 48-deck reference set for two-card
 * combos. Since the December 2026 update every two-card combo floors at 4 on
 * its own, so this only weighs three-card-or-larger lines, at
 * MULTI_CARD_COMBO_WEIGHT each (eight independent lines).
 */
const COMBO_REDUNDANCY_THRESHOLD = 4;

/**
 * Multi-card (3+) completed combos need one more live piece to assemble than
 * a 2-card combo, so they count toward the redundancy math above at half value. Previously
 * `multiCardComboCount` was computed and returned in `breakdown` but never
 * read by any floor or soft-score logic (E97): a deck could hold several
 * complete 3+-card infinite combos (each individually disclosed elsewhere in
 * the report) while the bracket estimate stayed as if none existed.
 *
 * A lone multi-card line sets no floor (ruling D3): an isolated 3+-card value
 * line shouldn't lift a casual deck. Two independent lines floor at 3, and
 * evidence of early assembly at 4.
 */
const MULTI_CARD_COMBO_WEIGHT = 0.5;

/**
 * Spellbook's bracket tags for combos it rates as fine at Bracket 1–2:
 * `E` Exhibition (a loop that does not end the game on its own, e.g. Hullbreaker
 * Horror + Sol Ring, Gravecrawler + Phyrexian Altar) and `C` Core (a
 * precon-level finisher, e.g. The World Tree + Maskwood Nexus). These never set
 * a floor.
 *
 * The December 2026 update bars two-card combos in Brackets 1-3 by intent
 * ("you intended for those combos to happen"), without saying "infinite" or
 * "wins", and leaves each combo's call to classification. These two tags stay
 * exempt by ruling D2 (2026-12-14): a Sol Ring + Hullbreaker Horror loop is not
 * what the ban targets, and counting one would now floor a precon at 4. Spellbook's per-combo tag IS that call,
 * so the floor follows the tag rather than re-deciding from produces[]: an
 * S-tagged loop that only draws cards still floors, and a two-card infinite-mana
 * combo does too. Measured 2026-09-24 (E382): overriding the tag from produces[]
 * moved 0 decks for draw-only loops and, for every non-winning label, took
 * Jump Scare! from 4 to 2 and broke the 195/197 floor agreement with Spellbook.
 * "Doesn't end the game" is the win-condition detector's question, not this one.
 *
 * Counting them did real damage: a 197-precon calibration run (2026-09-23)
 * floored 14 precons on E/C combos alone, and "Everyone's Invited!" reached
 * Bracket 4 on seven of them. Untagged combos still count (conservative).
 * They still add power: see SOFT_SCORE.enginePer.
 */
const LOW_POWER_COMBO_TAGS = new Set(['E', 'C']);

/**
 * Does this combo need a card we can't name? Spellbook variant ids are the named
 * card ids, then `--` and the ids of "template" requirements ("an instant or
 * sorcery that untaps a creature"). A template is a Scryfall query, resolved
 * against the deck by `resolveComboTemplates` (template-query.ts) wherever the
 * caller has the deck's cards to check it against — `templatesSatisfied` is
 * that answer. Without it (deck generation's EDHREC-sourced combos, or an
 * estimation persisted before the field existed) the requirement stays
 * unverified, the same conservative default this had before resolution shipped.
 */
export function needsUnnamedCard(
  combo: Pick<DetectedCombo, 'comboId' | 'templatesSatisfied'>
): boolean {
  return combo.comboId.includes('--') && combo.templatesSatisfied !== true;
}

/** Does this combo count toward the combo floor? One predicate for the
 *  estimator and for Bracket Fit's "break this combo" list, so the coach never
 *  cuts a piece of a combo that isn't raising the bracket. */
export function countsTowardComboFloor(combo: DetectedCombo): boolean {
  return (
    combo.isComplete &&
    !LOW_POWER_COMBO_TAGS.has(combo.bracketTag ?? '') &&
    !needsUnnamedCard(combo)
  );
}

/**
 * A counted combo that uses the commander plus at most this many other cards
 * floors at Bracket 4 outright. The commander is always available, so the deck
 * only has to draw the rest, and Commander Spellbook rates every such combo
 * Ruthless (it did for Satya + Lightning Runner and for Zimone + Yedora + one
 * more). Matched to Spellbook by ruling of 2026-09-23.
 */
const COMMANDER_COMBO_MAX_OTHER_PIECES = 2;

/** Is this the commander plus at most two other cards (see above)? */
function isCommanderCombo(combo: DetectedCombo, commanders: ReadonlySet<string>): boolean {
  return (
    combo.cards.some((p) => commanders.has(p)) &&
    combo.cards.filter((p) => !commanders.has(p)).length <= COMMANDER_COMBO_MAX_OTHER_PIECES
  );
}

/**
 * Does this combo floor the deck at Bracket 4 by itself, whatever else the deck
 * runs? True for every counted two-card combo (the December 2026 update bars
 * two-card combos in Brackets 1-3, whatever Spellbook rates them) and for a
 * commander combo. (A deck can also reach the B4 combo floor through several
 * three-card lines plus tutors, mana acceleration or redundancy; that depends
 * on the whole list, so it isn't a property of one combo.) Bracket Fit breaks
 * these first when the target is Bracket 3 or lower.
 */
export function floorsAtFourAlone(
  combo: DetectedCombo,
  commanderNames: readonly string[] = []
): boolean {
  if (!countsTowardComboFloor(combo)) return false;
  if (combo.cardCount <= 2) return true;
  return isCommanderCombo(combo, new Set(commanderNames));
}

export function estimateBracket(
  allCardNames: string[],
  detectedCombos: DetectedCombo[] | undefined,
  averageCmc: number,
  _deckScore: number | undefined,
  roleCounts: Record<string, number> | undefined,
  gameChangerNames: Set<string>,
  tags: TagLookup,
  /** The deck's commander(s). Optional; a combo they're part of assembles faster. */
  commanderNames: readonly string[] = []
): BracketEstimation {
  // ── 1. Count signals ──

  const gameChangers: string[] = [];
  const fastManaGameChangers: string[] = [];
  const massLandDenial: string[] = [];
  const extraTurns: string[] = [];
  const fastMana: string[] = [];
  const tutors: string[] = [];
  const staxPieces: string[] = [];
  // Counterspells whose only interaction role is countering (not also tagged
  // removal/boardwipe). getCardRole never emits a "counterspell" role, so these
  // are otherwise invisible to the interaction-density soft signal — which badly
  // undercounted blue control decks (audit P2 #6). Counted once, deduped.
  const counterspells = new Set<string>();

  // Each distinct card once: a name listed twice is still one Game Changer.
  for (const name of new Set(allCardNames)) {
    if (isGameChangerCard(name, gameChangerNames)) {
      gameChangers.push(name);
      if (isPermanentFastManaGameChanger(name)) fastManaGameChangers.push(name);
    }
    if (isMassLandDenialFloor(name, tags)) massLandDenial.push(name);
    if (tags.isExtraTurn(name)) extraTurns.push(name);
    if (FAST_MANA.has(name)) fastMana.push(name);
    if (STAX_PIECES.has(name)) staxPieces.push(name);
    if (tags.hasTag(name, 'counterspell') && !INTERACTION_ROLES.has(tags.getCardRole(name)))
      counterspells.add(name);
    // Only count as tutor if primary role is cardDraw — cards like Cultivate
    // have the tutor tag but their primary role is ramp, not tutoring.
    if (isTutor(name, tags)) tutors.push(name);
  }

  // ── 2. Classify combos ──

  let twoCardComboCount = 0;
  let multiCardComboCount = 0;
  const counted: DetectedCombo[] = [];
  // Complete loops Spellbook rates Exhibition/Core: no floor, but a deck that
  // can draw its library is stronger than one that can't, so they add to the
  // power signal as combo engines. A template variant is neither: we can't
  // tell whether its unnamed card is in the deck.
  const loops: DetectedCombo[] = [];

  for (const combo of detectedCombos ?? []) {
    if (!combo.isComplete || needsUnnamedCard(combo)) continue;
    if (!countsTowardComboFloor(combo)) {
      loops.push(combo);
      continue;
    }
    counted.push(combo);
    if (combo.cardCount <= 2) twoCardComboCount++;
    else multiCardComboCount++;
  }

  const commanders = new Set(commanderNames);
  const multiCard = counted.filter((c) => c.cardCount > 2);
  const commanderCombos = multiCard.filter((c) => isCommanderCombo(c, commanders));
  // Independent three-card-or-larger lines (lines through one card count once).
  // One sets no floor; two or more do (ruling D3, 2026-12-14).
  const multiCardLines = independentLines(multiCard, () => 1, commanders);
  const comboFloorFires =
    twoCardComboCount > 0 || commanderCombos.length > 0 || multiCardLines >= 2;

  // A complete combo raises the floor or adds power, never neither. A lone
  // three-card combo that wins sits under the floor gate, so it counts as an
  // engine like a loop does (it used to count for nothing while an Exhibition
  // loop earned 10). Three Sensei's Divining Top loops are one engine: cut the
  // Top and all stop.
  const engineCombos = comboFloorFires ? loops : [...loops, ...counted];
  const loopEngineCount =
    engineCombos.length === 0 ? 0 : independentLines(engineCombos, () => 1, commanders);

  // ── 3. Interaction count (removal + counterspell + boardwipe) ──

  const interactionCount =
    (roleCounts ? (roleCounts['removal'] ?? 0) + (roleCounts['boardwipe'] ?? 0) : 0) +
    counterspells.size;

  // ── 4. Hard floor rules ──

  const hardFloors: BracketFloor[] = [];

  // Game Changers (December 14, 2026 update): Brackets 1-2 allow none,
  // Bracket 3 up to three, Bracket 4 up to six, Bracket 5 any number.
  if (gameChangers.length >= 7) {
    hardFloors.push({
      bracket: 5,
      reason: `${gameChangers.length} Game Changer cards`,
      detail:
        'These cards take over a game on their own. Bracket 4 allows up to six, so seven or more is Bracket 5.',
    });
  } else if (gameChangers.length >= 4) {
    hardFloors.push({
      bracket: 4,
      reason: `${gameChangers.length} Game Changer cards`,
      detail:
        'These cards take over a game on their own. Bracket 3 allows up to three and Bracket 4 up to six.',
    });
  } else if (gameChangers.length > 0) {
    hardFloors.push({
      bracket: 3,
      reason: `${gameChangers.length} Game Changer card${gameChangers.length > 1 ? 's' : ''}`,
      detail:
        gameChangers.length > 1
          ? 'These cards can take over a game on their own. Bracket 3 allows up to three.'
          : 'This card can take over a game on its own. Bracket 3 allows up to three.',
    });
  }

  // Permanent Fast Mana Game Changers: none through Bracket 3, at most three of
  // Bracket 4's six. A separate floor so the reason names the cards.
  if (fastManaGameChangers.length >= 4) {
    hardFloors.push({
      bracket: 5,
      reason: `${fastManaGameChangers.length} fast mana Game Changers (${fastManaGameChangers.join(', ')})`,
      detail:
        'Permanents that speed up your mana, such as Mana Vault and Chrome Mox. Bracket 4 allows up to three, so four or more is Bracket 5.',
    });
  } else if (fastManaGameChangers.length > 0) {
    hardFloors.push({
      bracket: 4,
      reason: `${fastManaGameChangers.length === 1 ? 'A fast mana Game Changer' : `${fastManaGameChangers.length} fast mana Game Changers`} (${fastManaGameChangers.join(', ')})`,
      detail:
        'Permanents that speed up your mana, such as Mana Vault and Chrome Mox. Bracket 3 allows none, and Bracket 4 up to three.',
    });
  }

  if (massLandDenial.length > 0) {
    hardFloors.push({
      bracket: 5,
      reason: `Mass land denial (${massLandDenial.join(', ')})`,
      detail:
        'Destroying or locking every land stops opponents from playing at all. Brackets 1 to 4 allow none of it, so only Bracket 5 does.',
    });
  }

  if (twoCardComboCount > 0) {
    // Brackets 1-3 allow no two-card combos (December 14, 2026 update; the
    // October 2025 late-game carve-out for Bracket 3 is gone), whatever
    // Spellbook rates them. Spellbook's Exhibition/Core loops are exempt
    // upstream (LOW_POWER_COMBO_TAGS, ruling D2).
    const comboLabel =
      multiCardComboCount === 0
        ? `${twoCardComboCount} two-card combo${twoCardComboCount === 1 ? '' : 's'}`
        : `${twoCardComboCount} two-card + ${multiCardComboCount} multi-card combo${
            twoCardComboCount + multiCardComboCount === 1 ? '' : 's'
          }`;
    hardFloors.push({
      bracket: 4,
      reason: comboLabel,
      detail: 'Brackets 1 to 3 allow no two-card combos. Bracket 4 is the first that does.',
    });
  } else if (comboFloorFires) {
    // Three-card-or-larger lines (ruling D3; the update is silent on them). A
    // lone line sets no floor. Two or more independent lines floor at 3, and
    // evidence they come together early floors at 4: the commander as a piece
    // (always available, so the deck only has to draw the rest), heavy
    // acceleration (fast mana + tutors, ScrollVault's model), or enough
    // redundant lines that one turns up without tutoring.
    const accel = accelerationScore(fastMana, tutors);
    const independentComboCount = independentLines(
      multiCard,
      () => MULTI_CARD_COMBO_WEIGHT,
      commanders
    );
    const isComboDense = independentComboCount >= COMBO_REDUNDANCY_THRESHOLD;
    const usesCommander = commanderCombos.length > 0;
    const comboLabel = `${multiCardComboCount} multi-card combo${multiCardComboCount === 1 ? '' : 's'}`;

    if (accel >= 4 || isComboDense || usesCommander) {
      const byRedundancyOnly = isComboDense && accel < 4 && !usesCommander;
      const byCommanderOnly = usesCommander && accel < 4 && !isComboDense;
      // Name the evidence, not a verdict.
      const evidence: string[] = [];
      if (usesCommander) {
        evidence.push('your commander is a combo piece, so the deck only has to draw the rest');
      }
      if (accel >= 4) {
        if (tutors.length > 0) evidence.push(plural(tutors.length, 'tutor'));
        if (fastMana.length > 0) evidence.push(plural(fastMana.length, 'mana accelerant'));
      }
      if (isComboDense) {
        evidence.push(`${Math.floor(multiCardLines)} independent combo lines`);
      }
      hardFloors.push({
        bracket: 4,
        reason: byRedundancyOnly
          ? `${comboLabel} (highly redundant)`
          : byCommanderOnly
            ? `${comboLabel} with your commander`
            : `${comboLabel} (fast assembly)`,
        detail: `Early assembly is likely: ${evidence.join(', ')}. That plays like Bracket 4, where combos are allowed outright.`,
      });
    } else {
      hardFloors.push({
        bracket: 3,
        reason: comboLabel,
        detail:
          'Several separate three-card combo lines make a combo plan. Nothing here speeds up the assembly, so it reads as Bracket 3.',
      });
    }
  }

  if (extraTurns.length >= EXTRA_TURN_FLOOR_THRESHOLD) {
    // Brackets 1-3: "no intent to take multiple extra turns" (see
    // EXTRA_TURN_FLOOR_THRESHOLD).
    hardFloors.push({
      bracket: EXTRA_TURN_FLOOR_BRACKET,
      reason: `${extraTurns.length} extra turn spells`,
      detail:
        "Brackets 1 to 3 allow one extra turn, not a plan to take several, so two or more extra-turn cards read as Bracket 4. One extra-turn card the deck can recur counts too, and the estimate doesn't check for recursion yet.",
    });
  }

  if (staxPieces.length >= STAX_FLOOR_BRACKET_4_THRESHOLD) {
    hardFloors.push({
      bracket: 4,
      reason: `${staxPieces.length} stax / lock pieces`,
      detail: 'This much stax locks opponents out of the game, much like mass land denial.',
    });
  } else if (staxPieces.length >= STAX_FLOOR_BRACKET_3_THRESHOLD) {
    hardFloors.push({
      bracket: 3,
      reason: `${staxPieces.length} stax / lock pieces`,
      detail:
        'Several stax pieces make a resource-denial plan. Most tables accept it, but it raises the power.',
    });
  }

  // Default floor is Battlecruiser (2), NOT Exhibition (1). Bracket 2 is the
  // baseline for the vast majority of homebrewed/precon-level decks, while
  // Bracket 1 "Exhibition" is a deliberate theme-over-winning build that card
  // content alone cannot detect. So a deck with no power signals is Bracket 2,
  // not Exhibition: the estimator never auto-assigns Bracket 1. (Exhibition is
  // reachable only as a user-declared intent, e.g. a manual bracket override.)
  //   - https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-december-14-2026
  //   - https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-february-9-2026
  //   - https://edhrec.com/articles/adapting-your-decks-to-core-bracket-2
  const floor = floorOf(hardFloors);

  // ── 5. Soft score (0-100) ──

  // Interaction density as a proportion of non-land cards (per ScrollVault):
  // bracket 1–2 sits at 8–15%, bracket 4–5 at 15–28%. Linearly map
  // [INTERACTION_PCT_MIN, INTERACTION_PCT_MAX] to [0, INTERACTION_CAP] points.
  // Never below the Commander default: brackets are a Commander concept, and a
  // half-built deck of ten cards once divided its interaction by 1
  // (`Math.max(1, …)` made the old `|| 63` fallback unreachable), so a single
  // removal spell saturated the whole bonus.
  const nonLandCount = Math.max(COMMANDER_NONLAND_COUNT, allCardNames.length - 37);
  const interactionPct = interactionCount / nonLandCount;
  const interactionBonus = Math.min(
    INTERACTION_CAP,
    Math.max(
      0,
      ((interactionPct - INTERACTION_PCT_MIN) / (INTERACTION_PCT_MAX - INTERACTION_PCT_MIN)) *
        INTERACTION_CAP
    )
  );

  const pts = softScorePoints({
    fastManaCount: fastMana.length,
    tutorCount: tutors.length,
    averageCmc,
    loopEngineCount,
  });
  const softScore = Math.min(
    100,
    pts.fastMana + pts.tutors + pts.curve + pts.engines + interactionBonus
  );

  // ── 6. Final bracket ──

  let bracket: number = floor;

  if (
    floor === 4 &&
    softScore >= SOFT_SCORE.unlimitedAt &&
    gameChangers.length >= SOFT_SCORE.unlimitedMinGameChangers
  ) {
    bracket = 5;
  } else if (floor < 4 && softScore >= SOFT_SCORE.bumpAt) {
    bracket = Math.min(floor + 1, 4);
  }

  const clampedBracket = Math.max(1, Math.min(5, bracket)) as 1 | 2 | 3 | 4 | 5;

  return {
    bracket: clampedBracket,
    label: BRACKET_LABELS[clampedBracket],
    hardFloors,
    softScore: Math.round(softScore),
    breakdown: {
      gameChangerCount: gameChangers.length,
      gameChangerNames: gameChangers,
      massLandDenialCount: massLandDenial.length,
      massLandDenialNames: massLandDenial,
      extraTurnCount: extraTurns.length,
      extraTurnNames: extraTurns,
      fastManaGameChangerCount: fastManaGameChangers.length,
      fastManaGameChangerNames: fastManaGameChangers,
      twoCardComboCount,
      multiCardComboCount,
      comboPieceNames: [...new Set(counted.flatMap((c) => c.cards))],
      lowPowerComboCount: loops.length,
      loopCombos: engineCombos.map((c) => c.cards),
      loopEngineCount,
      fastManaCount: fastMana.length,
      fastManaNames: fastMana,
      tutorCount: tutors.length,
      tutorNames: tutors,
      staxPieceCount: staxPieces.length,
      staxPieceNames: staxPieces,
      averageCmc,
      interactionCount,
    },
  };
}

// ── Template query evaluator (combo `--` requirements) ──────────────────────
export {
  evaluateTemplate,
  resolveComboTemplates,
  EMPTY_ORACLE_TAGS,
  type TemplateCard,
  type OracleTagLookup,
  type TemplateResolution,
} from './template-query.js';

export * from './cover.js';
export * from './scryfall-images.js';

/**
 * Bumped whenever the estimator's rules or weights change, so a bracket
 * feedback label (E418) names the version that made the estimate it judges.
 * 2: the December 14, 2026 bracket scheme (new names, floors and Bracket 5).
 */
export const BRACKET_ESTIMATOR_VERSION = 2;
