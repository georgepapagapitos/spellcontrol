/**
 * Rules-grounded oracle-text primitives for the synergy engine.
 *
 * MtG oracle text is highly templated, so functional classification is
 * pattern-matching — but only if the well-known traps are handled. Everything
 * here is built and validated against *real* Scryfall text (see
 * `classify.fixtures.ts`), not memory. Pure + isomorphic: no DOM, no network.
 */

export interface ParsedCard {
  name: string;
  typeLine: string;
  /** Lowercased, reminder-stripped, both faces joined. */
  oracle: string;
  /** Raw oracle (lowercased) WITH reminder text — for the rare predicate that needs it. */
  oracleRaw: string;
  keywords: string[];
}

/** Card shape we accept — a subset of ScryfallCard, plus DFC faces. */
export interface CardLike {
  name: string;
  type_line?: string;
  oracle_text?: string;
  keywords?: string[];
  card_faces?: Array<{ oracle_text?: string; type_line?: string }>;
}

/** Remove reminder text — parenthetical glosses never change function. */
export function stripReminder(text: string): string {
  return text.replace(/\([^)]*\)/g, ' ');
}

/** Lowercase + collapse whitespace. */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Join both faces' oracle text (front+back) into one lowercased blob. */
function joinFaces(card: CardLike): { withReminder: string; typeLine: string } {
  const parts: string[] = [];
  if (card.oracle_text) parts.push(card.oracle_text);
  for (const f of card.card_faces ?? []) if (f.oracle_text) parts.push(f.oracle_text);
  const typeLine = card.type_line ?? card.card_faces?.[0]?.type_line ?? '';
  // Newline → clause break; "//" between faces.
  return { withReminder: normalize(parts.join('\n')), typeLine: typeLine.toLowerCase() };
}

export function parseCard(card: CardLike): ParsedCard {
  const { withReminder, typeLine } = joinFaces(card);
  return {
    name: card.name,
    typeLine,
    oracle: normalize(stripReminder(withReminder)),
    oracleRaw: withReminder,
    keywords: (card.keywords ?? []).map((k) => k.toLowerCase()),
  };
}

/** Split into clauses on sentence / ability / bullet / face boundaries. */
export function splitClauses(oracle: string): string[] {
  return oracle
    .split(/[.;\n•]|\s\/\/\s/)
    .map((c) => c.trim())
    .filter(Boolean);
}

// ── Token creation, with controller + kind detection ────────────────────────

const NONCREATURE_TOKEN =
  /\b(treasure|food|clue|blood|gold|powerstone|map|incubator|junk|shard|walker|gem)\b token/;

/**
 * Subjects that mean the token is made by someone OTHER than you — these are
 * removal / political effects, not producers ("Its controller creates a 3/3…").
 * We only look at the words immediately before the `create` verb.
 */
const OPPONENT_SUBJECT =
  /(its controller|that player|target opponent|target player|each opponent|each player|defending player|that opponent|enchanted [a-z]+'s controller)\s*$/;

export interface TokenCreation {
  /** Makes creature tokens under your control. */
  creaturesForYou: boolean;
  /** Makes noncreature (Treasure/Food/Clue/…) tokens under your control. */
  noncreatureForYou: boolean;
  /** Distinct token kinds detected ("creature", "treasure", …). */
  kinds: string[];
}

/**
 * Detect token creation by *you*, distinguishing creature vs noncreature
 * tokens and excluding opponent-attributed creation ("its controller creates").
 */
export function tokenCreation(oracle: string): TokenCreation {
  const kinds = new Set<string>();
  let creaturesForYou = false;
  let noncreatureForYou = false;

  const re = /\bcreates?\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(oracle)) !== null) {
    const before = oracle.slice(Math.max(0, m.index - 32), m.index);
    const after = oracle.slice(m.index, m.index + 90);
    if (!/\btokens?\b/.test(after)) continue;

    // The token belongs to you unless the nearest preceding subject is an
    // opponent AND "you" doesn't also appear right before the verb (handles
    // "…that player… , you create a Treasure token").
    const sinceLastComma = before.split(',').pop() ?? before;
    const opponent = OPPONENT_SUBJECT.test(before) && !/\byou\b\s*$/.test(sinceLastComma);
    if (opponent) continue;

    if (/creature token/.test(after)) {
      creaturesForYou = true;
      kinds.add('creature');
    }
    const nc = after.match(NONCREATURE_TOKEN);
    if (nc) {
      noncreatureForYou = true;
      kinds.add(nc[1]);
    }
    // Bare "create … token" with a P/T but no explicit "creature token" → still
    // a creature token (e.g. "create a 1/1 … token"). A *Vehicle* token with a
    // P/T (Mu Yanling, The Bus Runner) is NOT a go-wide creature — it's an
    // artifact until crewed — so it must not read as a tokens-axis producer.
    if (
      !/creature token/.test(after) &&
      !nc &&
      /\d+\/\d+/.test(after) &&
      !/\bvehicle\b/.test(after)
    ) {
      creaturesForYou = true;
      kinds.add('creature');
    }
    // Copy tokens — "create a token that's a copy of …" (Kiki-Jiki, Helm of the
    // Host, Rite of Replication) carry no P/T or "creature token" wording but are
    // go-wide creature producers. The opponent-subject guard above still applies
    // (Fractured Identity's "each player other than its controller creates"). A
    // copy of an ARTIFACT (Osgir, Saheeli's Artistry) is NOT a creature — the
    // artifacts axis handles those — so don't tag a creature token for it.
    if (
      /tokens? that(?:'s| are)(?: a)? cop/.test(after) &&
      !/cop(?:y|ies) of (?:target |that |the )?(?:a )?(?:nonland permanent|artifact)/.test(after)
    ) {
      creaturesForYou = true;
      kinds.add('creature');
    }
  }
  return { creaturesForYou, noncreatureForYou, kinds: [...kinds] };
}

// ── Sacrifice, with outlet vs. reward detection ──────────────────────────────

export interface SacrificeSignals {
  /** A sac OUTLET you control — imperative "Sacrifice a creature" that feeds payoffs. */
  outlet: boolean;
  /** Rewards a sacrifice happening ("Whenever you sacrifice …") — a payoff, not an outlet. */
  rewards: boolean;
}

// Bare imperative "Sacrifice <quantifier> <object>:" is an activated-ability
// COST — the colon is the tell (MtG always templates cost:effect this way), and
// the missing "s" on "sacrifice" (vs. third-person "sacrifices") means the
// implicit subject is always the ability's own controller, so no opponent-
// subject clause can ever match here. The object is intentionally unrestricted
// (not just creature/permanent/artifact/token) — lands, Treasures, Birds,
// Goblins, "this creature/artifact/enchantment/Aura/token" self-sac, and
// multi-word objects ("two other artifacts and/or creatures") all template the
// same way.
const SAC_OUTLET_COST_RE =
  /\bsacrifice (?:a|an|another|one or more|two|three|four|five|x|this|these) (?:other )?[^:]*:/;
// Bare, unconditional "sacrifice a creature" as a recurring triggered effect
// (no colon cost) — e.g. "At the beginning of your upkeep, sacrifice a
// creature." (Smothering Abomination). Kept to the original narrow noun list —
// broadening this (unlike the colon-cost form above) risks catching the
// conditional/opponent-subject phrasings excluded below, since there's no
// colon boundary to lean on.
const SAC_OUTLET_SIMPLE_RE =
  /\bsacrifice (?:a|an|another|one or more|two|three|x) (?:other )?(?:creatures?|permanents?|artifacts?|tokens?)\b/;
// "You may sacrifice <fodder>" as a triggered/optional effect (no colon cost) —
// tribal-flexible fodder consumption you choose to operate (Ravenous Rotbelly).
const SAC_OUTLET_VOLUNTARY_RE =
  /\byou may sacrifice (?:a|an|another|one or more|up to [a-z0-9]+|two|three|four|five|x)\b/;
// Cast-time / alternate-cost sacrifice is a one-shot casting tax that consumes
// fodder, not a repeatable outlet (Dread Return's flashback, Life's Legacy,
// Kazuul's Fury, Arbiter of Woe, Plumb the Forbidden, Delraich's "rather than
// pay…", Emerge/Morph alt-costs — including the em-dash "Flashback—Sacrifice …"
// / "Morph—Sacrifice …" templating). Never counts as outlet OR payoff.
const SAC_ALT_COST_RE =
  /as an additional cost to cast this spell|rather than pay(?:ing)?|\b(?:flashback|morph|emerge|ninjutsu)—/;
// "Unless … sacrifice" is always a conditional tax/punisher gating the
// sacrifice itself, never a controller-operated outlet — covers cast-
// resolution riders (Mana Vortex's "counter it unless you sacrifice a land")
// and opponent-subject "unless they discard … or sacrifice …" (Polygraph Orb).
// Positional (unless must precede sacrifice) so it doesn't catch an unrelated
// "unless" later in the same clause's effect text (Diversion Unit: "Sacrifice
// this creature: Counter … unless its controller pays {3}").
const SAC_CONDITIONAL_RE = /\bunless\b[^.]*\bsacrifice\b/;
// "Sacrifice this land:" is Scryfall's CURRENT templating for every fetchland
// (Arid Mesa, Marsh Flats, Evolving Wilds, Terramorphic Expanse…) — a
// mana-fixing cost that can only ever eat itself, never fodder you feed it.
// `this` is in SAC_OUTLET_COST_RE's determiner list on purpose (self-saccing
// creatures/tokens ARE aristocrats fodder), so without this exclusion every
// fetchland reads as a sacrifice outlet: a fetch-heavy deck then gets a bogus
// "Aristocrats" win condition built out of four fetchlands, and the assembly
// clock has to draw all four (measured turn 60 on a real Kaalia list, turn 46
// on Sliver Overlord). Lands that eat OTHER permanents (High Market,
// Phyrexian Tower: "Sacrifice a creature:") template differently and are
// unaffected — this is per-clause, so their outlet clause still counts.
const SAC_SELF_LAND_RE = /\bsacrifice this land\b/;
// "Whenever you/a player/another … sacrifices" — a sacrifice payoff. Deliberately
// NOT the bare "whenever an opponent sacrifices" (Tergrid), which is a punisher
// keyed on opponents, not your aristocrats engine. The sacrifice must be the
// trigger's own event, so the match stops at the condition's comma: "Whenever
// you cast a colorless spell ..., you may sacrifice this land" (Sanctum of
// Ugin) or a trigger that makes a token with "Sacrifice this creature: Add
// {C}" (Glaring Fleshraker) rewards casting, not sacrificing.
const SAC_REWARD_RE =
  /whenever (?:you|a player|another)[^,.]*\bsacrifices?\b|whenever[^,.]*\bis sacrificed\b/;

/**
 * Separate a sac OUTLET (imperative "Sacrifice a creature" you activate, or a
 * voluntary "you may sacrifice" trigger you operate) from a payoff that
 * triggers when a sacrifice happens ("Whenever you sacrifice …"). Mirrors
 * `discardSignals`: a "Whenever you sacrifice" trigger is a payoff and must not
 * be mistaken for an outlet (Prowling Geistcatcher, Smothering Abomination).
 */
export function sacrificeSignals(oracle: string): SacrificeSignals {
  let outlet = false;
  let rewards = false;
  for (const clause of splitClauses(oracle)) {
    if (SAC_REWARD_RE.test(clause)) {
      rewards = true;
      continue;
    }
    if (
      SAC_ALT_COST_RE.test(clause) ||
      SAC_CONDITIONAL_RE.test(clause) ||
      SAC_SELF_LAND_RE.test(clause)
    )
      continue;
    if (
      SAC_OUTLET_COST_RE.test(clause) ||
      SAC_OUTLET_SIMPLE_RE.test(clause) ||
      SAC_OUTLET_VOLUNTARY_RE.test(clause)
    )
      outlet = true;
  }
  return { outlet, rewards };
}

/** True when text references a creature entering that you'd benefit from. */
export function hasCreatureEtbTrigger(oracle: string): boolean {
  // "Whenever a/another creature (you control) enters" — exclude "this creature"
  // (a self-ETB, not a go-wide payoff).
  return /whenever (?:a|another|one or more) (?:nontoken )?creatures?(?: you control)? enter/.test(
    oracle
  );
}

/**
 * Static anthem scoped to TOKENS specifically ("creature tokens you control
 * get +…"). A generic "creatures you control get +1/+1" anthem (Glorious
 * Anthem, Craterhoof Behemoth, Beastmaster Ascension) isn't token-specific —
 * it helps a two-creature board exactly as much as a wide one, so it's not a
 * go-wide/tokens payoff signal (E139: was reading any creature anthem as
 * "tokens", 47% precision).
 */
export function hasCreatureAnthem(oracle: string): boolean {
  return /(?:other )?creature tokens? you control get \+/.test(oracle);
}

/** Scales with your board ("for each creature", "equal to the number of creatures").
 *  A count narrowed to "the chosen type" (Banner of Kinship) is typal, not go-wide. */
export function scalesWithCreatures(oracle: string): boolean {
  return (
    /for each creature you control(?! of the chosen type)/.test(oracle) ||
    /equal to the number of creatures you control/.test(oracle) ||
    /\+1\/\+1 counter on each creature you control/.test(oracle)
  );
}

/** Token doubler / replacer ("twice that many of those tokens", Divine Visitation). */
export function isTokenDoubler(oracle: string): boolean {
  return (
    /twice that many of those tokens/.test(oracle) ||
    /one or more (?:creature )?tokens would be created/.test(oracle)
  );
}

// ── Discard, with subject + trigger detection ───────────────────────────────

export interface DiscardSignals {
  /** Causes cards to be discarded — your own loot/rummage OR forced opponent discard. */
  causes: boolean;
  /** The causation targets opponents ("target player/each opponent discards") — hand attack. */
  forced: boolean;
  /** Rewards a discard *happening* (a triggered ability keyed on discarding). */
  rewards: boolean;
  /** That reward keys off *opponents* discarding (Megrim / Waste Not punishers). */
  rewardsOpponents: boolean;
}

// "Each opponent / target player … discards" — a forced-discard (hand-attack)
// engine. Deliberately excludes (a) the bare "an opponent discards" TRIGGER form
// ("Whenever an opponent discards …"), a payoff handled below, and (b) the
// SYMMETRIC "each player … discards" wheel (Geier Reach Sanitarium), which is
// group draw, not a hand-attack you build around — that reads as `grouphug`.
const FORCED_DISCARD =
  /\b(?:target player|target opponent|each opponent|that player|they)\b[^.]*\bdiscards?\b/;
// Imperative "Discard a card" — a cost or one-shot loot/rummage that fuels you.
const SELF_DISCARD_IMPERATIVE = /\bdiscard (?:a|an|two|three|four|your|that|x|\d+|cards?)\b/;
// Triggered abilities keyed on a discard — these are payoffs, never producers.
const DISCARD_TRIGGER_OPPONENT =
  /whenever (?:a|an|each|another)?\s*(?:opponent|player)s?\b[^.]*\bdiscards?\b/;
const DISCARD_TRIGGER_SELF = /whenever you (?:cycle or )?discards?\b|\bif you discards?\b/;

/**
 * Classify a card's relationship to discarding, distinguishing the engine that
 * *causes* discards (your loot/rummage or forced opponent discard) from the
 * payoff that *rewards* a discard. Mirrors `tokenCreation`'s subject awareness:
 * forced opponent discard (Mind Rot, Tergrid's Lantern) is a deliberate enabler,
 * whereas a "Whenever … discards" trigger (Megrim, Bone Miser) is a payoff — so a
 * card that only triggers on discards is never mistaken for one that makes them.
 */
export function discardSignals(oracle: string): DiscardSignals {
  let causes = false;
  let forced = false;
  let rewards = false;
  let rewardsOpponents = false;
  for (const clause of splitClauses(oracle)) {
    // Triggers win the clause: "Whenever you discard a card, …" is a payoff, not
    // an instruction to discard — checking it first stops the imperative regex
    // from also tagging the same clause as a producer.
    if (DISCARD_TRIGGER_OPPONENT.test(clause)) {
      rewards = true;
      rewardsOpponents = true;
      continue;
    }
    if (DISCARD_TRIGGER_SELF.test(clause)) {
      rewards = true;
      continue;
    }
    if (FORCED_DISCARD.test(clause)) {
      causes = true;
      forced = true;
      continue;
    }
    if (SELF_DISCARD_IMPERATIVE.test(clause)) causes = true;
  }
  return { causes, forced, rewards, rewardsOpponents };
}

// ── Mill, with subject detection (self-mill ≠ opponent mill) ─────────────────

export interface MillSignals {
  /** You mill your OWN library — that fills your graveyard (the `graveyard` axis). */
  selfMill: boolean;
  /** You mill OPPONENTS — a deck-out / attrition plan (the `mill` axis). */
  opponentMill: boolean;
  /** Amplifies milling ("mill twice that many") — a mill payoff. */
  doubler: boolean;
}

// Subject-aware opponent mill. "Target player mills" can hit yourself, but as a
// strategy signal it reads as the deck-out plan; the symmetric/self cases below
// stay with the graveyard axis. "Each player mills" (Sphinx's Tutelage-style
// symmetric decking, distinct from the `grouphug` "each player draws" wheel) is
// still an opponent-deck-out signal even though it also mills you — it belongs
// here, not silently uncovered. Excludes nothing by `you` here because the
// clause loop checks opponent subjects first and self-mill second.
const OPPONENT_MILL =
  /\b(?:target opponent|each opponent|each player|target player|that player|an opponent|opponents|enchanted player|defending player)\b[^.]*\bmills?\b/;
// Pre-"mill"-keyword templating: "<opponent> … puts those cards into their
// graveyard" (Mind Funeral, Mind Grind, Consuming Aberration). Paired in the loop
// with a reveal/library check (order-independent) so it can't catch
// discard-to-graveyard, which references the hand, not the library.
const OPPONENT_REVEAL_MILL =
  /\b(?:target opponent|each opponent|target player|that player|defending player|they)\b[^.]*\bputs?\b[^.]*into (?:their|his or her) graveyard/;
const MILL_DOUBLER = /mill (?:twice that many|that many cards plus)|they mill twice that many/;

/**
 * Classify milling by subject. Self-mill (Stitcher's Supplier, World Shaper) is
 * graveyard-fuel and belongs to the `graveyard` axis; opponent mill (Glimpse the
 * Unthinkable, Bruvac) is a deck-out plan and belongs to the `mill` axis. The old
 * bare `/\bmills?\b/` graveyard predicate conflated the two — every opponent-mill
 * card wrongly read as "fills your graveyard". This is the fix.
 */
export function millSignals(oracle: string): MillSignals {
  let selfMill = false;
  let opponentMill = false;
  const doubler = MILL_DOUBLER.test(oracle);
  for (const clause of splitClauses(oracle)) {
    if (
      OPPONENT_MILL.test(clause) ||
      (OPPONENT_REVEAL_MILL.test(clause) && /reveal|library/.test(clause))
    ) {
      opponentMill = true;
      continue;
    }
    // Subjectless "mill three cards" / "you (may) mill" = you mill yourself.
    // Self-mill commonly spells the number out ("mill three cards"), so accept a
    // word before "card(s)" too, not just digits.
    if (/\byou (?:may )?mill\b/.test(clause) || /\bmill (?:\w+ )?cards?\b/.test(clause))
      selfMill = true;
  }
  return { selfMill, opponentMill, doubler };
}

// ── Creature-death payoff, excluding opponent-only triggers ──────────────────

/**
 * True when the card rewards YOUR creatures dying (aristocrats). Excludes
 * triggers that fire ONLY on opponents' creatures dying (Massacre Wurm, Yahenni)
 * — those are removal/attrition punishers, not your sacrifice engine — unless the
 * same clause also covers creatures you control (Death Tyrant). Same-clause
 * scoping also tightens the old oracle-wide "creature mentioned anywhere" branch.
 * Also excludes the "bite" combat-trick template ("whenever a creature dealt
 * damage by ~ dies this turn, its controller loses …", Touch of Moonglove) — the
 * reward is opponent-facing life loss, not aristocrats value, regardless of
 * whose creature actually dies — and self-death-only triggers ("when this
 * creature dies", Voice of Resurgence) — a card that only reacts to its OWN
 * death is recursive resilience/value, not a deck-scale sacrifice payoff.
 */
export function paysOffCreatureDeath(oracle: string): boolean {
  for (const clause of splitClauses(oracle)) {
    if (!/\bdies\b/.test(clause) || !/\bcreature/.test(clause)) continue;
    if (!/\bwhenever\b/.test(clause)) continue;
    if (/dealt damage by[^.]*dies this turn/.test(clause)) continue;
    if (/\bthis (?:creature|permanent) dies\b/.test(clause)) continue;
    const opponentOnly =
      /creatures? an opponent controls? dies|creatures? your opponents control[^.]*dies/.test(
        clause
      ) && !/you control[^.]*dies|dies[^.]*you control/.test(clause);
    if (opponentOnly) continue;
    return true;
  }
  return false;
}

// ── Creature types (typal) ────────────────────────────────────────────────────

/**
 * Every creature type, from Comprehensive Rules 205.3m (effective August 7,
 * 2026). `text.typal.test.ts` pins it to the committed rules snapshot
 * (public/comprehensive-rules.json), so a type a new set adds fails that test
 * until it lands here.
 */
export const CREATURE_TYPES: readonly string[] = [
  'Time Lord',
  'Advisor',
  'Aetherborn',
  'Alien',
  'Ally',
  'Angel',
  'Antelope',
  'Ape',
  'Archer',
  'Archon',
  'Armadillo',
  'Army',
  'Artificer',
  'Assassin',
  'Assembly-Worker',
  'Astartes',
  'Atog',
  'Aurochs',
  'Avatar',
  'Azra',
  'Badger',
  'Balloon',
  'Barbarian',
  'Bard',
  'Basilisk',
  'Bat',
  'Bear',
  'Beast',
  'Beaver',
  'Beeble',
  'Beholder',
  'Berserker',
  'Bird',
  'Bison',
  'Blinkmoth',
  'Boar',
  'Bringer',
  'Brushwagg',
  'Camarid',
  'Camel',
  'Capybara',
  'Caribou',
  'Carrier',
  'Cat',
  'Centaur',
  'Child',
  'Chimera',
  'Citizen',
  'Cleric',
  'Clown',
  'Cockatrice',
  'Construct',
  'Coward',
  'Coyote',
  'Crab',
  'Crocodile',
  'C’tan',
  'Custodes',
  'Cyberman',
  'Cyclops',
  'Dalek',
  'Dauthi',
  'Demigod',
  'Demon',
  'Deserter',
  'Detective',
  'Devil',
  'Dinosaur',
  'Djinn',
  'Doctor',
  'Dog',
  'Dragon',
  'Drake',
  'Dreadnought',
  'Drix',
  'Drone',
  'Druid',
  'Dryad',
  'Dwarf',
  'Echidna',
  'Efreet',
  'Egg',
  'Elder',
  'Eldrazi',
  'Elemental',
  'Elephant',
  'Elf',
  'Elk',
  'Employee',
  'Eternal',
  'Eye',
  'Faerie',
  'Ferret',
  'Fish',
  'Flagbearer',
  'Fox',
  'Fractal',
  'Frog',
  'Fungus',
  'Gamer',
  'Gamma',
  'Gargoyle',
  'Germ',
  'Giant',
  'Giraffe',
  'Gith',
  'Glimmer',
  'Gnoll',
  'Gnome',
  'Goat',
  'Goblin',
  'God',
  'Golem',
  'Gorgon',
  'Graveborn',
  'Gremlin',
  'Griffin',
  'Guest',
  'Hag',
  'Halfling',
  'Hamster',
  'Harpy',
  'Hedgehog',
  'Hellion',
  'Hero',
  'Hippo',
  'Hippogriff',
  'Homarid',
  'Homunculus',
  'Horror',
  'Horse',
  'Human',
  'Hydra',
  'Hyena',
  'Illusion',
  'Imp',
  'Incarnation',
  'Inhuman',
  'Inkling',
  'Inquisitor',
  'Insect',
  'Jackal',
  'Jellyfish',
  'Juggernaut',
  'Kangaroo',
  'Kavu',
  'Kirin',
  'Kithkin',
  'Knight',
  'Kobold',
  'Kor',
  'Kraken',
  'Kree',
  'Llama',
  'Lamia',
  'Lammasu',
  'Leech',
  'Lemur',
  'Leviathan',
  'Lhurgoyf',
  'Licid',
  'Lizard',
  'Lobster',
  'Manticore',
  'Masticore',
  'Mercenary',
  'Merfolk',
  'Metathran',
  'Minion',
  'Minotaur',
  'Mite',
  'Mole',
  'Monger',
  'Mongoose',
  'Monk',
  'Monkey',
  'Moogle',
  'Moonfolk',
  'Mount',
  'Mouse',
  'Mutant',
  'Myr',
  'Mystic',
  'Nautilus',
  'Necron',
  'Nephilim',
  'Nightmare',
  'Nightstalker',
  'Ninja',
  'Noble',
  'Noggle',
  'Nomad',
  'Nymph',
  'Octopus',
  'Ogre',
  'Ooze',
  'Orb',
  'Orc',
  'Orgg',
  'Otter',
  'Ouphe',
  'Ox',
  'Oyster',
  'Pangolin',
  'Peasant',
  'Pegasus',
  'Pentavite',
  'Performer',
  'Pest',
  'Phelddagrif',
  'Phoenix',
  'Phyrexian',
  'Pilot',
  'Pincher',
  'Pirate',
  'Plant',
  'Platypus',
  'Porcupine',
  'Possum',
  'Praetor',
  'Primarch',
  'Prism',
  'Processor',
  'Qu',
  'Rabbit',
  'Raccoon',
  'Ranger',
  'Rat',
  'Rebel',
  'Reflection',
  'Rhino',
  'Rigger',
  'Robot',
  'Rogue',
  'Sable',
  'Salamander',
  'Samurai',
  'Sand',
  'Saproling',
  'Satyr',
  'Scarecrow',
  'Scientist',
  'Scion',
  'Scorpion',
  'Scout',
  'Sculpture',
  'Seal',
  'Serf',
  'Serpent',
  'Servo',
  'Shade',
  'Shaman',
  'Shapeshifter',
  'Shark',
  'Sheep',
  'Shi’ar',
  'Siren',
  'Skeleton',
  'Skrull',
  'Skunk',
  'Slith',
  'Sliver',
  'Sloth',
  'Slug',
  'Snail',
  'Snake',
  'Soldier',
  'Soltari',
  'Sorcerer',
  'Spawn',
  'Specter',
  'Spellshaper',
  'Sphinx',
  'Spider',
  'Spike',
  'Spirit',
  'Splinter',
  'Sponge',
  'Spy',
  'Squid',
  'Squirrel',
  'Starfish',
  'Surrakar',
  'Survivor',
  'Symbiote',
  'Synth',
  'Tentacle',
  'Tetravite',
  'Thalakos',
  'Thopter',
  'Thrull',
  'Tiefling',
  'Toy',
  'Treefolk',
  'Trilobite',
  'Triskelavite',
  'Troll',
  'Turtle',
  'Tyranid',
  'Unicorn',
  'Utrom',
  'Vampire',
  'Varmint',
  'Vedalken',
  'Villain',
  'Volver',
  'Wall',
  'Walrus',
  'Warlock',
  'Warrior',
  'Weasel',
  'Weird',
  'Werewolf',
  'Whale',
  'Wizard',
  'Wolf',
  'Wolverine',
  'Wombat',
  'Worm',
  'Wraith',
  'Wurm',
  'Yeti',
  'Zombie',
  'Zubera',
];

// Plurals English rules get wrong. Oracle text and EDHREC's typal pages both
// write these; the second spelling of a pair is the other one in use.
const IRREGULAR_PLURALS: Record<string, readonly string[]> = {
  Elf: ['Elves'],
  Dwarf: ['Dwarves'],
  Wolf: ['Wolves'],
  Werewolf: ['Werewolves'],
  Mouse: ['Mice'],
  Ox: ['Oxen'],
  Fungus: ['Fungi', 'Funguses'],
  Homunculus: ['Homunculi', 'Homunculuses'],
  Cyclops: ['Cyclopes', 'Cyclopses'],
  Pegasus: ['Pegasi', 'Pegasuses'],
  Octopus: ['Octopuses', 'Octopi'],
  Djinn: ['Djinn', 'Djinns'],
  Efreet: ['Efreets', 'Efreet'],
  Samurai: ['Samurai', 'Samurais'],
  Hero: ['Heroes'],
  Cyberman: ['Cybermen'],
};

// Types whose plural is the singular.
const INVARIANT_PLURALS = new Set([
  'Aetherborn',
  'Astartes',
  'Aurochs',
  'Bison',
  'C’tan',
  'Custodes',
  'Dauthi',
  'Eldrazi',
  'Elk',
  'Fish',
  'Kithkin',
  'Kor',
  'Kree',
  'Lammasu',
  'Merfolk',
  'Metathran',
  'Moonfolk',
  'Myr',
  'Nephilim',
  'Sheep',
  'Shi’ar',
  'Soltari',
  'Surrakar',
  'Thalakos',
  'Treefolk',
  'Vedalken',
  'Zubera',
]);

/** Every plural spelling of a creature type, the usual one first. */
export function creatureTypePlurals(type: string): string[] {
  if (INVARIANT_PLURALS.has(type)) return [type];
  const irregular = IRREGULAR_PLURALS[type];
  if (irregular) return [...irregular];
  if (/(?:s|x|z|ch|sh)$/.test(type)) return [`${type}es`];
  if (/[^aeiou]y$/.test(type)) return [`${type.slice(0, -1)}ies`];
  return [`${type}s`];
}

/** Lowercase, straight apostrophes, single spaces: how names get compared. */
function typalKey(name: string): string {
  return name.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
}

const TYPE_BY_FORM = new Map<string, string>();
for (const type of CREATURE_TYPES) {
  TYPE_BY_FORM.set(typalKey(type), type);
  for (const plural of creatureTypePlurals(type)) TYPE_BY_FORM.set(typalKey(plural), type);
}

/**
 * The creature type a typal name names, singular or plural, in any case:
 * "Elves", "elf", "Time Lords", "Shi’ar". Undefined when it names no type.
 */
export function resolveCreatureType(name: string): string | undefined {
  return TYPE_BY_FORM.get(typalKey(name));
}

// Every singular and plural spelling as one alternation, longest first so
// "werewolves" wins over "wolves" at the same position.
const TYPE_ALTERNATION = [...TYPE_BY_FORM.keys()]
  .sort((a, b) => b.length - a.length)
  .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]"))
  .join('|');
// A type word as the subject: never the "Human" in "non-Human", and never a
// card name ("each other creature named Seven Dwarves you control").
const T = `(?<!non-)(?<!\\bnamed (?:[a-z'’-]+ ){0,4})\\b(${TYPE_ALTERNATION})\\b`;
const OF = '(?: creatures?| permanents?| cards?)?';

// Typal payoffs: a clause that rewards YOUR creatures of one named type. The
// type word is each pattern's one matched capture group. Opponents' creatures
// never match ("you control", not "your opponents control").
const TYPAL_PAYOFF_PATTERNS: readonly RegExp[] = [
  // "Other Elves you control get +1/+1", "each Zombie you control", "another Goblin you control"
  new RegExp(`${T}${OF} you control\\b`),
  // "for each Elf on the battlefield", "the number of Goblins you control"
  new RegExp(
    `(?:for each (?:other )?|number of )${T}${OF} (?:you control|on the battlefield|in your graveyard)`
  ),
  // Lords without "you control": "Other Goblins get +1/+1", "All Slivers have flying"
  new RegExp(`\\b(?:other|all) ${T}(?: creatures)? (?:get|have|gain)\\b`),
  // "Whenever another Elf you control enters", "Whenever a Warrior attacks"
  // (Najeela). Damage counts only toward a player or creature, so Mikaeus's
  // "Whenever a Human deals damage to you, destroy it" stays out.
  new RegExp(
    `whenever (?:a|an|another|one or more)(?: other)?(?: nontoken)? ${T}${OF}(?: you control)? (?:enters|attacks|dies|becomes|deals? (?:combat )?damage to (?:a player|an opponent|a creature|one or more|any target))`
  ),
  // "Dragon spells you cast cost {1} less", "Whenever you cast a Dragon spell"
  new RegExp(`${T} spells? you cast|\\bcast (?:a|an|another) ${T} spell`),
];

// Typal enablers that find or bring back one named type: "search your library
// for a Goblin card", "return target Zombie card from your graveyard".
const TYPAL_FINDER = new RegExp(
  `(?:search your library for|return|reveal)[^.]*?(?:a|an|any number of|all|up to \\w+|target|each) ${T}(?: creature| permanent)? cards?\\b`
);

/** The creature type a typal pattern matched: its one participating group. */
function matchedType(m: RegExpExecArray): string | undefined {
  const word = m.slice(1).find((g) => g !== undefined);
  return word === undefined ? undefined : TYPE_BY_FORM.get(typalKey(word));
}

/** The named creature type a card rewards YOUR creatures of, if any. */
export function typalPayoffType(oracle: string): string | undefined {
  for (const clause of splitClauses(oracle)) {
    for (const re of TYPAL_PAYOFF_PATTERNS) {
      const m = re.exec(clause);
      if (m) return matchedType(m);
    }
  }
  return undefined;
}

/** The named creature type a card tutors or recurs, if any. */
export function typalFinderType(oracle: string): string | undefined {
  for (const clause of splitClauses(oracle)) {
    const m = TYPAL_FINDER.exec(clause);
    // Revealing a card already in hand finds nothing (Gilt-Leaf Palace).
    if (m && /^reveal/.test(m[0]) && /^ from your hand/.test(clause.slice(m.index + m[0].length)))
      continue;
    if (m) return matchedType(m);
  }
  return undefined;
}

// The outlet forms above without "this" / "these": a card that can only eat
// itself (Lotus Petal, Mind Stone) is not an outlet for anything else.
const SAC_OTHER_COST_RE =
  /\bsacrifice (?:a|an|another|one or more|two|three|four|five|x) (?:other )?[^:]*:/;

/** Can this card sacrifice some other permanent? What the deck page counts as
 *  a sacrifice outlet. */
export function sacrificesAnother(oracle: string): boolean {
  return splitClauses(oracle).some(
    (clause) =>
      !SAC_REWARD_RE.test(clause) &&
      !SAC_ALT_COST_RE.test(clause) &&
      !SAC_CONDITIONAL_RE.test(clause) &&
      (SAC_OTHER_COST_RE.test(clause) ||
        SAC_OUTLET_SIMPLE_RE.test(clause) ||
        SAC_OUTLET_VOLUNTARY_RE.test(clause))
  );
}
