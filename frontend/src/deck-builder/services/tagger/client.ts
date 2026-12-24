import { logger } from '@/lib/util/logger';
import { grantsToHolderText, grantsToTargetText } from '../deckBuilder/protectionReading';
import {
  checkRoleEvidence,
  isIncidentalRampByTags,
  isRampByTags,
} from '@spellcontrol/deck-metrics';
const TAG_REPO_URL =
  (import.meta.env.VITE_TAG_REPO_URL as string | undefined) ?? '/tagger-tags.json';

export interface TaggerData {
  generatedAt: string;
  tags: Record<string, string[]>;
}

// In-memory cache — lives for the entire session
let cached: TaggerData | null = null;
let fetchPromise: Promise<TaggerData | null> | null = null;

// Precomputed Set lookups for O(1) card-name checks
let tagSets: Record<string, Set<string>> | null = null;

/**
 * Fetch tagger data from S3 (or return cached).
 * Safe to call multiple times — deduplicates in-flight requests.
 */
export async function loadTaggerData(): Promise<TaggerData | null> {
  if (cached) return cached;
  if (fetchPromise) return fetchPromise;
  if (!TAG_REPO_URL) {
    logger.warn('[Tagger] No VITE_TAG_REPO_URL configured, skipping tagger data');
    return null;
  }

  fetchPromise = (async () => {
    try {
      // A connection that never answers is dropped, so a retry asks again.
      const res = await fetch(TAG_REPO_URL, {
        cache: 'no-cache',
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error("Couldn't load the tagger snapshot.");
      const data: TaggerData = await res.json();
      cached = data;
      // Build Set lookups
      tagSets = {};
      for (const [tag, names] of Object.entries(data.tags)) {
        tagSets[tag] = new Set(names);
      }
      const tagSummary = Object.entries(data.tags)
        .map(([k, v]) => `${k}:${v.length}`)
        .join(', ');
      logger.debug(
        `[Tagger] Loaded ${Object.keys(data.tags).length} tags (generated ${data.generatedAt}): ${tagSummary}`
      );
      // The build-time refresh script (scripts/refresh-tagger.mjs) re-fetches
      // when local data is >30d old; 60d at runtime means either the build
      // pipeline hasn't run in a month or the S3 fetch was failing through
      // multiple builds. Either way it's worth surfacing.
      const ageDays = (Date.now() - new Date(data.generatedAt).getTime()) / 86_400_000;
      if (Number.isFinite(ageDays) && ageDays > 60) {
        logger.warn(
          `[Tagger] Data is ${ageDays.toFixed(0)} days old (generated ${data.generatedAt}); role/tag detection may be drifting from upstream`
        );
      }
      return data;
    } catch (err) {
      logger.warn('[Tagger] Failed to load tagger data — role detection will be unavailable:', err);
      return null;
    } finally {
      fetchPromise = null;
    }
  })();

  return fetchPromise;
}

/** Check if a card has a specific tagger tag. Returns false if tagger data isn't loaded. */
export function hasTag(cardName: string, tag: string): boolean {
  return tagSets?.[tag]?.has(cardName) ?? false;
}

/**
 * All tagger tags a card carries (e.g. ['mana-rock', 'ramp']). Used as a
 * functional fingerprint for card-similarity (Jaccard overlap). Empty when
 * tagger data isn't loaded. O(#tags) — there are ~two dozen tags, so cheap.
 */
export function getCardTags(cardName: string): string[] {
  if (!tagSets) return [];
  const out: string[] = [];
  for (const tag in tagSets) if (tagSets[tag].has(cardName)) out.push(tag);
  return out;
}

/** Check if tagger data is available */
export function hasTaggerData(): boolean {
  return tagSets !== null;
}

/** Check if a land has meaningful non-mana abilities (Scryfall otag:utility-land). */
export function isUtilityLand(cardName: string): boolean {
  return tagSets?.['utility-land']?.has(cardName) ?? false;
}

/** Check if a land enters the battlefield tapped (Scryfall otag:tapland). */
export function isTapland(cardName: string): boolean {
  return tagSets?.['tapland']?.has(cardName) ?? false;
}

/** Check if a card denies mass land resources — Armageddon, Winter Orb, Blood Moon, etc. (Scryfall otag:mass-land-denial). */
export function isMassLandDenial(cardName: string): boolean {
  return tagSets?.['mass-land-denial']?.has(cardName) ?? false;
}

/** Check if a card grants extra turns — Time Warp, Expropriate, etc. (Scryfall otag:extra-turn). */
export function isExtraTurn(cardName: string): boolean {
  return tagSets?.['extra-turn']?.has(cardName) ?? false;
}

export type RoleKey = 'ramp' | 'removal' | 'boardwipe' | 'cardDraw';
export type RampSubtype = 'mana-producer' | 'mana-rock' | 'cost-reducer' | 'ramp';
export type RemovalSubtype = 'counterspell' | 'bounce' | 'spot-removal' | 'removal';
export type BoardwipeSubtype = 'bounce-wipe' | 'boardwipe';
export type CardDrawSubtype = 'tutor' | 'wheel' | 'cantrip' | 'card-draw' | 'card-advantage';

// ── Private role-membership predicates ──────────────────────────────────────
// These consolidate the repeated tag-set checks used by getCardRole,
// cardMatchesRole, hasMultipleRoles, and getAllCardRoles.

function isRampCard(cardName: string): boolean {
  return isRampByTags((tag) => hasTag(cardName, tag));
}

/**
 * E476: the card carries Scryfall's generic `ramp` tag but its job is
 * something else (Mana Drain, Sword of Feast and Famine), so it never fills
 * the ramp role anywhere. The rule lives in `@spellcontrol/deck-metrics`.
 */
export function isIncidentalRamp(cardName: string): boolean {
  return isIncidentalRampByTags((tag) => hasTag(cardName, tag));
}

function isCardDrawCard(cardName: string): boolean {
  return !!(
    tagSets?.['card-advantage']?.has(cardName) ||
    tagSets?.['tutor']?.has(cardName) ||
    tagSets?.['draw']?.has(cardName) ||
    tagSets?.['wheel']?.has(cardName) ||
    tagSets?.['looting']?.has(cardName) ||
    tagSets?.['cantrip']?.has(cardName)
  );
}

/**
 * The card's only card-advantage evidence is a land search: a fetchland, Elven
 * Passage, Evolving Wilds. Coach never labels or counts such a card as card
 * advantage (T171 round 3: Elven Passage was offered as a "Card advantage
 * staple"). The generator's own role reading is unchanged.
 */
export function drawsOnlyLands(cardName: string): boolean {
  if (!tagSets?.['land-tutor']?.has(cardName)) return false;
  return !['card-advantage', 'draw', 'wheel', 'looting', 'cantrip'].some((t) =>
    tagSets?.[t]?.has(cardName)
  );
}

/** Categorize a card by its tagger tags. Returns the best-fit deck role, or null if no tag matches / data unavailable. */
export function getCardRole(cardName: string): RoleKey | null {
  if (!tagSets) return null;
  // Check in priority order — boardwipe before removal (it's more specific)
  if (tagSets['boardwipe']?.has(cardName)) return 'boardwipe';
  if (tagSets['removal']?.has(cardName)) return 'removal';
  if (isRampCard(cardName)) return 'ramp';
  if (isCardDrawCard(cardName)) return 'cardDraw';
  return null;
}

/**
 * Role label for cube generation. `getCardRole` folds cost-reducers into `ramp`
 * (they cut spell costs, not produce mana) — in a cube that reads as mana
 * acceleration a drafter won't actually get (Puresteel Paladin, Starfield
 * Mystic, Cloud Key…). Demote cost-reducer-only "ramp" to no role so the card
 * falls back to its curve descriptor instead of a misleading one. (Real ramp —
 * mana dorks/rocks and the raw `ramp` tag — is unaffected.)
 */
export function cubeRole(cardName: string): RoleKey | null {
  const r = getCardRole(cardName);
  if (r === 'ramp' && getRampSubtype(cardName) === 'cost-reducer') return null;
  return r;
}

/** Check if a card matches a specific role (regardless of priority). */
export function cardMatchesRole(cardName: string, role: RoleKey): boolean {
  if (!tagSets) return false;
  switch (role) {
    case 'boardwipe':
      return !!tagSets['boardwipe']?.has(cardName);
    case 'removal':
      return !!tagSets['removal']?.has(cardName);
    case 'ramp':
      return isRampCard(cardName);
    case 'cardDraw':
      return isCardDrawCard(cardName);
    default:
      return false;
  }
}

/** Check if a card matches more than one role category. */
export function hasMultipleRoles(cardName: string): boolean {
  if (!tagSets) return false;
  let count = 0;
  if (tagSets['boardwipe']?.has(cardName) || tagSets['removal']?.has(cardName)) count++;
  if (isRampCard(cardName)) count++;
  if (isCardDrawCard(cardName)) count++;
  return count > 1;
}

/** Get ALL roles a card matches (not just the primary one). */
export function getAllCardRoles(cardName: string): RoleKey[] {
  if (!tagSets) return [];
  const roles: RoleKey[] = [];
  if (tagSets['boardwipe']?.has(cardName)) roles.push('boardwipe');
  if (tagSets['removal']?.has(cardName)) roles.push('removal');
  if (isRampCard(cardName)) roles.push('ramp');
  if (isCardDrawCard(cardName)) roles.push('cardDraw');
  return roles;
}

/**
 * A card's generation-stamped `deckRole`, minus a stale `ramp` stamp. Saved
 * decks keep frozen card copies, so a deck generated before E476 still says
 * Mana Drain is ramp; read the stamp through this, never `card.deckRole`.
 */
export function stampedRole(card: {
  name: string;
  deckRole?: string;
  cardDrawSubtype?: string;
}): string | undefined {
  if (card.deckRole === 'ramp' && isIncidentalRamp(card.name)) return undefined;
  // A card stamped as a tutor that the tagger no longer reads as one (a
  // Partner with card, whose only library search was its reminder text) and
  // that fills no other card-draw slot: the stamp is the only thing left.
  if (card.deckRole === 'cardDraw' && isStaleTutorStamp(card) && !isCardDrawCard(card.name)) {
    return undefined;
  }
  return card.deckRole;
}

/**
 * Saved decks keep the generator's frozen `cardDrawSubtype`. A deck built while
 * the tutor tag still counted Partner with reminder text says `tutor` for
 * Alphinaud Leveilleur; read the subtype through this so the badge follows the
 * tagger. Only a `tutor` stamp is second-guessed, and only once tags load.
 */
export function stampedCardDrawSubtype(card: {
  name: string;
  cardDrawSubtype?: CardDrawSubtype;
}): CardDrawSubtype | undefined {
  return isStaleTutorStamp(card) ? undefined : card.cardDrawSubtype;
}

function isStaleTutorStamp(card: { name: string; cardDrawSubtype?: string }): boolean {
  return card.cardDrawSubtype === 'tutor' && !!tagSets && !tagSets['tutor']?.has(card.name);
}

/** For cards with the 'ramp' role, return the specific subtype. */
export function getRampSubtype(cardName: string): RampSubtype | null {
  // Stamped on every card for secondary-role badges, so incidental ramp must
  // get no subtype here either.
  if (!tagSets || !isRampCard(cardName)) return null;
  if (tagSets['mana-dork']?.has(cardName)) return 'mana-producer';
  if (tagSets['mana-rock']?.has(cardName)) return 'mana-rock';
  if (tagSets['cost-reducer']?.has(cardName)) return 'cost-reducer';
  if (tagSets['ramp']?.has(cardName)) return 'ramp';
  return null;
}

/** For cards with the 'removal' role, return the specific subtype. */
export function getRemovalSubtype(cardName: string): RemovalSubtype | null {
  if (!tagSets) return null;
  if (tagSets['counterspell']?.has(cardName)) return 'counterspell';
  if (tagSets['bounce']?.has(cardName)) return 'bounce';
  if (tagSets['spot-removal']?.has(cardName)) return 'spot-removal';
  if (tagSets['removal']?.has(cardName)) return 'removal';
  return null;
}

/** For cards with the 'boardwipe' role, return the specific subtype via cross-referencing. */
export function getBoardwipeSubtype(cardName: string): BoardwipeSubtype | null {
  if (!tagSets) return null;
  if (!tagSets['boardwipe']?.has(cardName)) return null;
  if (tagSets['bounce']?.has(cardName)) return 'bounce-wipe';
  return 'boardwipe';
}

/** For cards with the 'cardDraw' role, return the specific subtype. */
export function getCardDrawSubtype(cardName: string): CardDrawSubtype | null {
  if (!tagSets) return null;
  if (tagSets['tutor']?.has(cardName)) return 'tutor';
  if (tagSets['wheel']?.has(cardName)) return 'wheel';
  if (tagSets['cantrip']?.has(cardName)) return 'cantrip';
  if (tagSets['draw']?.has(cardName)) return 'card-draw';
  return 'card-advantage';
}

// Positive-evidence patterns per role (E77 iter-4 sanity layer, used by
// `validateCardRole` below) now live in `@spellcontrol/deck-metrics` as
// `checkRoleEvidence` — the backend's `check_bracket` tool needs the exact
// same gate, and a second hand-maintained copy would drift.

// Positive-evidence classifier for the protection/free-interaction class
// (iter-7 Slice A, E87-new). Unlike ROLE_EVIDENCE, there is no tagger tag to
// gate on first — refresh-tagger.mjs has no otag fetch list to add to, and
// the shipped `protection` otag is sparse (29 cards) and mixed-signal (mostly
// "mentions the protection keyword," not "protects your stuff"). Pure
// oracle-text classification, a PARALLEL flag rather than a 5th RoleKey — no
// pick-time target/cap/floor, called directly wherever a "never evict this"
// signal is needed (see computeTrimResistance, phaseCoherenceRepair,
// phaseBudgetConverge, phaseBracketConverge, the Combo Integrity Audit).
//
// Branches (each an independent OR-alternative):
//  1. Mass/anthem grant to YOUR stuff — "permanents/creatures you control
//     have/gain hexproof/shroud/indestructible" (Heroic Intervention, Avacyn
//     Angel of Hope, Sigarda Font of Blessings).
//  2. Equipment granting the keyword to its bearer (Lightning Greaves,
//     Swiftfoot Boots).
//  3. Single-target protection grant, one-shot or activated (Mother of
//     Runes, Faith's Shield, Tamiyo's Safekeeping).
//  4. Free alternative-cost counter/redirect template — "without paying its
//     mana cost ... counter target spell / choose new targets" (Fierce
//     Guardianship). `[\s\S]*?` (not `[^.]` like the other branches)
//     deliberately crosses the sentence boundary between the alt-cost clause
//     and the effect clause — real cards in this template put them in
//     separate sentences.
//  5. Unconditional spell/ability redirect (Deflecting Swat — its actual
//     alt-cost phrasing is "rather than pay," not "without paying," so this
//     branch (not #4) is what catches it).
//  6. A granting subject's spells can't be countered — "spells you control"
//     or "target spell," NOT a bare self-clause. This is the amended form:
//     a plain `can'?t be countered` would also match a boardwipe's own
//     self-protection line (Supreme Verdict, Carnage Tyrant, Loxodon
//     Smiter's "This spell can't be countered") and silently grant them
//     trim immunity they were never meant to have. Requiring a "you
//     control"/"target" subject excludes that self-clause while still
//     catching Prowling Serpopard ("Creature spells you control can't be
//     countered") and Vexing Shusher ("Target spell can't be countered").
//  7. Teferi's-Protection-style phasing / "can't lose the game" fog.
//
// False-positive guard: Progenitus's bare "Protection from everything" static
// keyword line matches none of the above — every branch requires a grant verb
// (have/gain(s)) or an explicit target/subject qualifier adjacent to the
// keyword, not a standalone "Protection from X" line.
//
// Slice-A fix (iter-10): the counter-clause literal was `counter target
// spell`, which misses `Counter target NONCREATURE spell` — Fierce
// Guardianship's and Force of Negation's exact live wording (verified
// against Scryfall) — so both silently fell through this branch. Widened to
// `counter target(?: noncreature)? spell`; only widens matches, never narrows.
//
// E137 fix: branch 7's `in` alternative was un-anchored to the phasing verb,
// so ANY sentence containing both "phase" and a bare "in" nearby matched —
// "there is an additional combat phase followed by an additional main
// phase" (Aggravated Assault, World at War, Seize the Day), "during your
// main phase, you gain 2 life" (Sphinx's Insight), "your first main phase,
// add four mana IN any combination" (Cosmic Crucible), "the first combat
// phase of the turn" (Karlach, Fury of Avernus) all wrongly tripped this and
// granted trim immunity. Requiring `out`/`in` immediately follow the
// phasing verb (`phas(?:es?|ing|ed)\s+(?:out|in)\b`) fixes all six while
// still matching Teferi's Protection ("permanents you control phase out" /
// "They phase in before you untap") and Reality Ripple ("phases out" /
// "phases in") — verified against real Scryfall oracle text. The
// long-range "along with you" alternative is unaffected/kept as-is.
const PROTECTION_EVIDENCE =
  /(permanents?|creatures?) you control[^.]*?(have|gains?)[^.]*?(hexproof|shroud|indestructible)|equipped (creature|permanent)[^.]*?(has|have)[^.]*?(hexproof|shroud|indestructible)|target (creature|permanent)[^.]*?gains? (hexproof|shroud|indestructible|protection from)|without paying (its|this spell.?s) mana cost[\s\S]*?(counter target(?: noncreature)? spell|choose new targets)|choose new targets for target spell or ability|(spells? you control|target spell)[^.]*?can'?t be countered|phas(?:es?|ing|ed)\s+(?:out|in)\b|phas(?:e|ing)[^.]*?along with you|can'?t lose the game/i;

/**
 * Positive-evidence protection/free-interaction classifier (E87-new Slice A).
 * Pure oracle-text check, independent of `RoleKey`/`getCardRole` — see
 * PROTECTION_EVIDENCE above for the branch-by-branch rationale. Unlike
 * `validateCardRole`, there is no tag to fall back to, so a text-less card
 * simply returns false (can't confirm a class we can't read evidence for —
 * the opposite fallback direction from validateCardRole, which trusts the
 * tag when text is unavailable; this classifier has no tag to trust).
 */
export function isProtectionPiece(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  return PROTECTION_EVIDENCE.test(text);
}

/**
 * E563: every card that reads as protection, the ONE predicate the report, the
 * deck objective and every generation phase that protects a piece from
 * eviction share: `isProtectionPiece`, plus a grant whose target is named in
 * the sentence before (Snakeskin Veil), plus a keyword granted to the card's
 * holder (Flickering Ward, Solitary Confinement), read by protectionReading.ts.
 * Phases read this, never the narrow `isProtectionPiece` (it let a combo audit
 * cut Solitary Confinement).
 */
export function readsAsProtection(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  if (isProtectionPiece(card)) return true;
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  return text !== '' && (grantsToTargetText(text) || grantsToHolderText(text));
}

// Free-interaction / reflexive alt-cost pieces (iter-10 Slice A) — cards whose
// OWN oracle text lets you cast THEM without their printed mana cost
// (reflexively, not as a favor granted to other spells) AND whose payoff is
// itself interaction. Boundary and every branch below is live-verified
// against real Scryfall oracle text — see the build spec for the full
// candidate table; summarized per branch:
//
// Branch A — reflexive "rather than pay this/its OWN mana cost": Commandeer
// ("You may exile two blue cards from your hand rather than pay this
// spell's mana cost."), Force of Will, Force of Negation, Misdirection,
// Foil, Daze, Snuff Out. Requires "this spell's"/"its" immediately after
// "rather than pay ... mana cost" — this is what excludes Dream Halls
// ("...for A SPELL"), As Foretold/Fist of Suns/Omniscience/Aluren ("...for
// spells you cast"/"spells from your hand"), which grant the discount to
// spells OTHER than themselves (enablers, not free-interaction spells).
//
// E137 fix: "free" means zero mana, but this branch didn't check what the
// alt cost actually WAS — Baleful Mastery ("pay {1}{B} rather than pay this
// spell's mana cost") and Admiral's Order ("pay {U} rather than pay this
// spell's mana cost") both still cost real mana and wrongly flagged as
// free. The negative lookbehind rejects a mana-symbol token (other than
// {0}) immediately before "rather than pay" — Ravenous Trap/Mindbreak Trap
// ("pay {0} rather than pay...") stay free, Baleful Mastery/Admiral's
// Order/Runeflare Trap ({1}{B}/{U}/{R}) are excluded, and non-mana
// alt-costs (sacrifice/life/exile-a-card — Unmask, Force of Will, ...) are
// untouched since no mana token precedes "rather than pay" there at all.
const ALT_COST_REFLEXIVE =
  /(?<!\{(?!0\})[^}]*\}\s)rather than pay (?:this spell'?s|its) mana cost/i;

// Branch B — commander-gated free cast: Deadly Rollick, Deflecting Swat,
// Fierce Guardianship, Flawless Maneuver all share this exact live wording.
const COMMANDER_FREE_CAST =
  /if you control a commander,? you may cast this spell without paying its mana cost/i;

// Branch D — Evoke cycle: Fury/Solitude/Subtlety/Endurance/Grief all print
// "Evoke—Exile a <color> card from your hand." verbatim (live-verified).
const EVOKE = /\bevoke\s*[—-]\s*exile a .{0,25} card from your hand/i;

// Branch E — Pact deferred-payment cycle: Pact of Negation / Slaughter Pact
// ("At the beginning of your next upkeep, pay {cost}. If you don't, you
// lose the game.", live-verified).
const PACT_DEFERRED =
  /at the beginning of your next upkeep,? pay [^.]*\. if you don'?t,? you lose the game/i;

const ALT_COST_EVIDENCE = new RegExp(
  [ALT_COST_REFLEXIVE, COMMANDER_FREE_CAST, EVOKE, PACT_DEFERRED].map((r) => r.source).join('|'),
  'i'
);

// Interaction gate — the payoff itself must be counter/destroy/exile/steal/
// redirect/damage-sweep/library-tuck/graveyard-hate/hand-disruption. Every
// branch cites the live text it exists for:
//  - "counter target"             → Force of Will/Negation, Fierce
//                                    Guardianship ("Counter target
//                                    noncreature spell"), Foil, Daze, Pact
//                                    of Negation
//  - "destroy target"             → Snuff Out, Slaughter Pact
//  - "exile target"                → Deadly Rollick
//  - "exile up to ... target"      → Solitude ("exile up to one other
//                                    target creature")
//  - "gain control of target"      → Commandeer
//  - "choose new targets"          → Commandeer, Deflecting Swat
//  - "change the target"           → Misdirection
//  - "deals ... damage ... target" → Fury
//  - "puts ... library"            → Subtlety ("puts it on ... top or
//                                    bottom of their library"), Endurance
//                                    ("puts all the cards from their
//                                    graveyard on the bottom of their
//                                    library")
//
// E137 fix — the contract is interaction = counterspell / threat removal /
// protection, not discard/graveyard-hate/player-burn. Three narrowings, all
// verified against real Scryfall oracle text:
//  - Dropped the "target player/opponent ... reveals/discards" branch
//    outright — its only real cards, Grief ("target opponent reveals their
//    hand ... discards that card") and Unmask (same shape), are pure
//    targeted discard, not interaction with a threat.
//  - "puts...library" narrowed from `(?:it|them|all the cards)` to
//    `(?:it|them)` — drops the "all the cards" arm, which existed only for
//    Endurance's graveyard-hate ("puts all the cards from their graveyard
//    on the bottom of their library"); Subtlety's genuine spell-tuck ("puts
//    it on the top or bottom of their library") still matches via "it".
//  - "exile target" gets a same-sentence negative lookahead against
//    "graveyard" — Ravenous Trap ("Exile target player's graveyard") no
//    longer trips the bare phrase; Deadly Rollick/Baleful Mastery ("exile
//    target creature or planeswalker") are untouched.
//  - The damage branch gets a same-position negative lookahead against
//    "target player" — Runeflare Trap ("deals damage to target player")
//    is excluded; Fury ("deals 4 damage ... among any number of target
//    creatures and/or planeswalkers") is untouched.
//  - Added "exile ... target spell(s)" as its own branch — Mindbreak Trap
//    ("Exile any number of target spells") is genuine free interaction
//    (counterspell-adjacent) but was missing evidence entirely (known FN).
const INTERACTION_EVIDENCE =
  /counter target|destroy target|exile target(?![^.]*?graveyard)|exile up to [^.]*?target|exile[^.]*?target spells?\b|gain control of target|choose new targets|change the target|deals? [^.]*?damage[^.]*?target(?!\s+player\b)|puts? (?:it|them)[^.]*?library/i;

/**
 * Positive-evidence free-interaction classifier (iter-10 Slice A). Pure
 * oracle-text check, same shape as isProtectionPiece/isUntapProducer — no
 * tag to fall back to, so a text-less card returns false.
 *
 * Scoped to the non-protection remainder by construction: some in-scope
 * candidates (Deflecting Swat, Flawless Maneuver) already trip
 * isProtectionPiece, so this guards `isProtectionPiece(card) → false` up
 * front rather than requiring every one of the ~6 consumer call sites to
 * OR/max the two classifiers themselves — a single `return false` here
 * applies uniformly everywhere and can't drift out of sync at a call site.
 * (With the PROTECTION_EVIDENCE noncreature-branch fix above, Fierce
 * Guardianship trips isProtectionPiece and IS excluded here; Force of
 * Negation is NOT — its counter clause follows "rather than pay", not
 * "without paying", so it never reaches the protection counter branch and
 * stays free-interaction.)
 */
export function isFreeInteraction(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  if (isProtectionPiece(card)) return false; // never double-boost — see overlap ruling above
  return ALT_COST_EVIDENCE.test(text) && INTERACTION_EVIDENCE.test(text);
}

// Untap producers (E89, iter-7 Slice E) — cards whose own oracle text untaps
// OTHER permanents, or repeats your untap step. Same shape as
// isProtectionPiece: a pure oracle-text predicate, no tagger tag to fall
// back to (a text-less card returns false). Deliberately producer-only — see
// packageBoost.ts's computeUntapVisibilityBoosts doc for why a payoff side
// isn't viable (the only structurally-true "untap payoff," a bare {T}-only
// activated ability, matches nearly every mana rock/dork in the format).
//
// Three verified shapes (against real Scryfall oracle text):
//  1. "untap [up to N/another] target X" — Aphetto Alchemist ("Untap target
//     artifact or creature."), Vizier of Tumbling Sands ("Untap another
//     target permanent."), Fatestitcher ("tap or untap another target
//     permanent"), Kelpie Guide, Kiora's Follower, and Tezzeret, Cruel
//     Captain's loyalty ability ("0: Untap target artifact or creature...")
//     — loyalty text is plain oracle_text for a single-faced card, no
//     special-casing needed.
//  2. "untap all [nonland] X you control" — Dramatic Reversal ("Untap all
//     nonland permanents you control."), Drumbellower, Seedborn Muse,
//     Unwinding Clock (each "Untap all <permanents|creatures|artifacts> you
//     control during each other player's untap step" — matched on the
//     "untap all ... you control" prefix, the untap-step clause isn't
//     required).
//  3. A bare "untap them" callback — Valley Floodcaller ("... get +1/+1
//     until end of turn. Untap them.").
//
// False-positive guards, all verified against real cards: the tap-down
// idiom ("doesn't untap during its controller's ... untap step" — Frost
// Titan, Icefall Regent) puts "untap" before "during", never before
// "target"/"all"/"them", so it can't satisfy any branch by construction. The
// self-only "you may choose not to untap this ~ during your untap step"
// idiom (Amber Prison) is the same shape. Winter Orb's "players can't untap
// more than one land" fails likewise (no "target"/"all ... you control"
// object). An exert creature's own boilerplate ("An exerted creature won't
// untap during your next untap step" — Ahn-Crop Crasher) is the tap-down
// idiom again. (Known accepted miss, not in scope for v1: a rarer exert
// payoff that untaps OTHER creatures, e.g. Ahn-Crop Champion's "untap all
// OTHER creatures you control" — the extra "other" breaks branch 2's fixed
// word sequence. Low-stakes since this is a visibility boost, not a gate.)
const UNTAP_PRODUCER =
  /\buntap (?:up to (?:one|two|three|four|x|\d+) |another )?target (?:artifact|creature|land|permanent)|\buntap all (?:nonland )?(?:permanents|creatures|artifacts|lands) you control|\buntap them\b/i;

// E137 fix (measured 55% precision) — two exclusion classes, both verified
// against real Scryfall oracle text:
//  (a) Threaten-style untap+steal — Spinal Embrace ("Untap target creature
//      you don't control and gain control of it") and Overtaker ("Untap
//      target creature and gain control of it until end of turn") untap an
//      OPPONENT's creature as incidental setup for stealing it; the untap
//      isn't an engine, it's a Threaten effect. A same-sentence "gain
//      control of" co-occurrence catches both regardless of activated-
//      ability shape (Overtaker has a real `{cost}, {T}:` activation, so a
//      repeatability heuristic alone wouldn't exclude it).
const UNTAP_STEAL_EXCLUSION = /\buntap[^.]*?\bgain control of\b/i;

//  (b) One-shot riders bolted onto an unrelated card — Pestermite ("When
//      this creature enters, you may tap or untap target permanent"),
//      Granite Witness ("When this creature is turned face up, you may tap
//      or untap target creature"), Rally to Battle ("Creatures you control
//      get +1/+3 until end of turn. Untap them."), and Molten Note ("...
//      Untap all creatures you control.") are textually identical in shape
//      to genuine untap engines (Kiora's Follower, Dramatic Reversal) — the
//      difference is "is untapping this card's whole purpose or an ETB/
//      combat-trick afterthought," which isn't reliably regex-detectable
//      (Dramatic Reversal's ENTIRE text is a bare "Untap all nonland
//      permanents you control." with no repeatable-ability marker either,
//      so a marker-presence heuristic would wrongly exclude it too). A
//      curated exclusion — same shape as EXTRA_COMBAT_CURATED_NAMES above —
//      is the honest minimal fix for this specific FP class.
const UNTAP_ONE_SHOT_RIDER_NAMES: ReadonlySet<string> = new Set([
  'Pestermite',
  'Granite Witness',
  'Rally to Battle',
  'Molten Note',
]);

/**
 * Positive-evidence untap-producer classifier (E89, iter-7 Slice E). Pure
 * oracle-text check, independent of `RoleKey`/`getCardRole` — see
 * UNTAP_PRODUCER above. No tag to fall back to, so a text-less card simply
 * returns false (mirrors isProtectionPiece's fallback direction, not
 * validateCardRole's).
 */
export function isUntapProducer(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  if (UNTAP_ONE_SHOT_RIDER_NAMES.has(card.name)) return false;
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  if (!UNTAP_PRODUCER.test(text)) return false;
  return !UNTAP_STEAL_EXCLUSION.test(text);
}

// Blink/flicker producers (iter-8 Slice B) — same shape as isUntapProducer: a
// pure oracle-text predicate, producer-only (see packageBoost.ts's
// computeBlinkVisibilityBoosts doc for why an ETB-payoff side isn't viable —
// it's satisfied by roughly half of all EDH creatures, same precision-~0
// failure class as untap's rejected payoff signal).
//
// The discriminator that actually matters is the PRONOUN, not a "you
// control/own" clause: true blink always returns the just-exiled thing via
// an anaphoric pronoun ("it"/"that card"/"those cards"/"them"), never a
// fresh noun phrase. This is what separates a true blink effect (Flickerwisp:
// "exile another target permanent. Return that card to the battlefield
// under its owner's control") from an O-Ring-style soft-removal card (Fiend
// Hunter: "return THE EXILED CARD to the battlefield" — a noun phrase, and
// conditioned on itself dying) or a graveyard-reanimation card (Nethroi,
// Apex of Death: "return any number of target creature cards ... from your
// graveyard to the battlefield" — no exile at all in the return step). Cast
// Out and Banisher Priest don't even reach the pronoun check: neither
// contains "return" at all (they use "until this leaves the battlefield"
// duration wording).
//
// Verified against real Scryfall oracle text: Ephemerate, Momentary Blink,
// Conjurer's Closet, Thassa Deep-Dwelling, Teleportation Circle, Charming
// Prince, Restoration Angel, Felidar Guardian, Ghostly Flicker, Displacer
// Kitten, Brago King Eternal, Aminatou the Fateshifter, Flickerwisp, Eerie
// Interlude, Cloudshift all match; Fiend Hunter, Cast Out, Banisher Priest,
// Nethroi Apex of Death, Yarok the Desecrated (no "exile" at all) all reject.
const BLINK_PRODUCER =
  /\bexile\b[\s\S]{0,80}?\breturn (?:it|that card|those cards|them) to the battlefield\b/i;

// E137 fix (measured 55% precision) — two exclusion classes, both verified
// against real Scryfall oracle text:
//  (a) Saga/Class self-transform reminder text — every transforming Saga's
//      chapter III reads "Exile this Saga, then return it to the
//      battlefield transformed under your control" verbatim (The Modern
//      Age, Era of Enlightenment, Azusa's Many Journeys, Boseiju Reaches
//      Skyward, Befriending the Moths all confirmed identical wording) —
//      this trips BLINK_PRODUCER's exile/return-to-battlefield shape but is
//      a one-time self-transform, not a return-for-ETB-value blink. Real
//      blink return clauses never say "transformed" there, so that single
//      word is a clean, generalizable exclusion.
const SAGA_TRANSFORM_EXCLUSION =
  /\breturn (?:it|that card|those cards|them) to the battlefield transformed\b/i;

//  (b) One-shot self-saves and opponent-permanent tempo/O-Ring removal —
//      Anurid Brushhopper ("Exile this creature. Return it to the
//      battlefield under its owner's control...") and Cosmic Intervention
//      (same shape, as a death-replacement effect) only ever target their
//      OWN permanent to dodge removal — a one-shot save, not a return-for-
//      value blink engine. Vizier of Deferment ("you may exile target
//      creature if it attacked or blocked this turn...") is combat-
//      conditioned tempo removal of a creature that just attacked/blocked,
//      the same O-Ring/tempo idiom as Koya, Death from Above (which is
//      already excluded by BLINK_PRODUCER's own {0,80}-char return-clause
//      gap — verified, no change needed there). None of these three are
//      textually distinguishable from genuine blink (Essence Flux, Flicker
//      of Fate, ...) by the pronoun/return-clause shape alone — same
//      curated shape as EXTRA_COMBAT_CURATED_NAMES / UNTAP_ONE_SHOT_RIDER_NAMES
//      above.
const BLINK_CURATED_EXCLUSION_NAMES: ReadonlySet<string> = new Set([
  'Anurid Brushhopper',
  'Cosmic Intervention',
  'Vizier of Deferment',
]);

export function isBlinkProducer(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  if (BLINK_CURATED_EXCLUSION_NAMES.has(card.name)) return false;
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  if (!BLINK_PRODUCER.test(text)) return false;
  return !SAGA_TRANSFORM_EXCLUSION.test(text);
}

// Exile-matters (impulse draw) producers (iter-8 Slice B) — same shape again:
// a pure oracle-text predicate, producer-only. Bounded to the "exile the top
// [N] card(s) of your library ... you may play/cast" impulse shape (Prosper's
// Mystic Arcanum, Light Up the Stage, Jeska's Will, Valakut Exploration,
// Laelia the Blade Reforged all verified matching). Discard-based impulse
// (Anje's Ravager + Madness) and foretell/suspend/adventure (Alrund's
// Epiphany) are out of scope for v1 — no "top ... library" phrase, same
// "accepted miss, low stakes for an additive boost" framing as untap's
// Ahn-Crop Champion note.
//
// Urianger Augurelt's own Draw/Play Arcanum text is a verified non-match by
// construction: his "exile" clause ("You may exile it face down") is never
// immediately followed by "the top ... cards of your library" (that phrase
// belongs to the PRIOR clause, describing what was looked at) — see
// hasExilePayoffIdentity in deckGenerator.ts for how he's still caught via
// the commander gate instead.
const EXILE_PRODUCER =
  /\bexile the top (?:\w+ )?cards? of your library\b[\s\S]{0,60}?\byou may (?:play|cast)\b/i;

export function isExileProducer(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  return EXILE_PRODUCER.test(text);
}

// Extra-combat producers (E102, iter-11 Slice C) — same shape again: a pure
// oracle-text predicate, producer-only. Bounded to the "additional combat
// phase" idiom every real extra-combat card shares verbatim — verified
// against real Scryfall oracle text for: Aggravated Assault ("After this
// main phase, there is an additional combat phase followed by an additional
// main phase."), Combat Celebrant ("after this phase, there is an additional
// combat phase"), Moraug, Fury of Akoum ("there's an additional combat phase
// after this phase"), Port Razer, Scourge of the Throne, World at War,
// Aurelia, the Warleader, Karlach, Fury of Avernus, Response // Resurgence
// (Resurgence half), Seize the Day, Waves of Aggression, and Breath of Fury —
// all twelve match. Verified NON-matches: Vitalize ("Untap all creatures you
// control.", no combat-phase clause at all) and Windcrag Siege (the Mardu
// mode is the "attacking causes ... triggers an additional time" DOUBLER
// idiom — commanderProfile.ts's attack-trigger detector, not this one — its
// text never says "combat phase").
const EXTRA_COMBAT_PRODUCER = /\badditional combat phases?\b/i;

// Curated inclusion: Helm of the Host is EDHREC's #1 "Extra Combats" card
// (844/29k Isshin decks) but its own oracle text never says "additional
// combat phase" — it duplicates the attacker instead of adding a combat step
// ("At the beginning of combat on your turn, create a token that's a copy of
// equipped creature, except the token isn't legendary. That token gains
// haste." — verified against Scryfall). No other real card shares this
// "beginning of combat" + "copy of equipped creature" shape, so a generic
// regex branch here would just be a one-card rule wearing a regex costume;
// a name-set is the honest, minimal version of the same rule. Same idiom as
// STAPLE_ROCK_NAMES (phaseStapleManaRocks.ts) — a curated allowlist beside a
// regex, not a replacement for one.
const EXTRA_COMBAT_CURATED_NAMES: ReadonlySet<string> = new Set(['Helm of the Host']);

export function isExtraCombatPiece(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): boolean {
  if (EXTRA_COMBAT_CURATED_NAMES.has(card.name)) return true;
  const text = (
    card.oracle_text ??
    card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ??
    ''
  ).trim();
  if (!text) return false;
  return EXTRA_COMBAT_PRODUCER.test(text);
}

export { isOneSidedWipe, isColoredOnlyWipe, getWipeScope, type WipeScope } from './wipeScope';

/**
 * Positive-evidence-gated role classification. Walks the card's tagged roles
 * in `getCardRole`'s priority order and returns the first one the card's own
 * oracle text corroborates, or null when none is. Guards against upstream
 * tagger mistags and corrupt/mismatched Scryfall records (a cached card whose
 * oracle_text doesn't match its type, inflating a role count with an effect
 * it doesn't have). Falls back to trusting the primary tag when no oracle
 * text is available to check against (can't validate what we can't read), so
 * a face with no text doesn't lose a real role for lack of data.
 *
 * E476: checking only the primary role dropped real roles. Liliana,
 * Dreadhorde General is tagged boardwipe, removal and draw; her text isn't a
 * wipe, so she counted as nothing, though her -4 is an edict and her static
 * draws. Smart Trim then read removal as short and cut ramp instead.
 *
 * NOTE: shared with live generation (categorize.ts, scryfallFill.ts,
 * cardPicking.ts, deckGenerator.ts) — this is not report-only, so evidence
 * text stays "join every face" here. A DFC-aware tightening (e.g. front-face
 * primacy for a transforming card's back-face-only payoff) belongs in a
 * report-only wrapper instead; see `reportRoleOf` in commanderDeckAnalysis.ts.
 */
export function validateCardRole(card: {
  name: string;
  oracle_text?: string;
  card_faces?: Array<{ oracle_text?: string }>;
}): RoleKey | null {
  const text = card.oracle_text ?? card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ?? '';
  for (const role of getAllCardRoles(card.name)) {
    if (checkRoleEvidence(role, text)) return role;
  }
  return null;
}

/** Get the subtype of a card for `role`, its primary role by default. */
export function getCardSubtype(
  cardName: string,
  role: RoleKey | null = getCardRole(cardName)
): string | null {
  if (!role) return null;
  switch (role) {
    case 'ramp':
      return getRampSubtype(cardName);
    case 'removal':
      return getRemovalSubtype(cardName);
    case 'boardwipe':
      return getBoardwipeSubtype(cardName);
    case 'cardDraw':
      return getCardDrawSubtype(cardName);
    default:
      return null;
  }
}
