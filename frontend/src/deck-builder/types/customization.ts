// The generation settings a player picks (Customization) and the types they are
// made of. Split out of types/index.ts (file-size ratchet).

/**
 * Alternative deck-generation strategies. `edhrec` (default) sources the card
 * pool from EDHREC's per-commander recommendation lists; the others synthesize
 * the pool from deterministic Scryfall searches instead — leaning into card
 * function (oracle tags), illustration (art tags), or print date. All reuse the
 * same downstream picking/curve/role/combo/analytics pipeline.
 */
export type GenerationMode = 'edhrec' | 'oracle-role' | 'art-theme' | 'historical';

// Deck size (used by the generation engine for scaling)
export type DeckSize = number;

// MTG format that a deck is built for
export type DeckFormat =
  | 'commander'
  | 'brawl'
  | 'paupercommander'
  | 'standard'
  | 'pauper'
  | 'modern'
  | 'pioneer'
  | 'legacy'
  | 'vintage';

export interface DeckFormatConfig {
  format: DeckFormat;
  label: string;
  description: string;
  deckSize: number;
  mainboardSize: number;
  sideboardSize: number;
  defaultLands: number;
  landRange: [number, number];
  hasCommander: boolean;
  isSingleton: boolean;
  maxCopies: number;
  legalityKey: string;
  supportsGeneration: boolean;
}

// EDHREC budget filter
export type BudgetOption = 'any' | 'budget' | 'expensive';

// Game changer limit: 'none' = 0, 'unlimited' = no cap, or a specific number
export type GameChangerLimit = 'none' | 'unlimited' | number;

/**
 * Target Bracket — the power-level tier the user is aiming for during
 * generation. Used as an EDHREC card-pool filter (selects the
 * exhibition/core/upgraded/optimized/cedh card list). This is build-time
 * intent and is distinct from the computed `BracketEstimation` (which
 * scores the resulting deck contents).
 */
export type TargetBracket = 'all' | 1 | 2 | 3 | 4 | 5;

// Max card rarity filter
export type MaxRarity = 'common' | 'uncommon' | 'rare' | 'mythic' | null;

// Salt level — discrete 0..3 slider. Uses EDHREC salt scores (vote-based
// "most-hated" data). 0=unsalted (strict filter), 1=low (moderate filter),
// 2=any (no filter, default), 3=extra (no filter + boost salty cards).
export type SaltTolerance = 0 | 1 | 2 | 3;

// 'full'/'available' hard-filter to owned cards; 'partial' is a percentage
// quota; 'prefer' is a soft owned-first ranking bias (best deck, leaning on
// your cards — no forced ratio, no hard filter). See cardPicking.ts.
// 'exclude' is the inverse: every card you own except basics is banned, so
// the deck is all cards you'd go and get (see skipsOwnedCards in deckFilters).
export type CollectionStrategy = 'full' | 'partial' | 'available' | 'prefer' | 'exclude';

// Ban list (preset or custom)
export interface BanList {
  id: string;
  name: string;
  cards: string[];
  isPreset: boolean;
  enabled: boolean;
}

// Reference to a user list applied as exclude or include
export interface AppliedList {
  listId: string;
  enabled: boolean;
}

export type Pacing = 'aggressive-early' | 'fast-tempo' | 'balanced' | 'midrange' | 'late-game';

/** Mana-philosophy wheel weights — see manaPhilosophy.ts for the semantics and
 *  the normalization rule (sum to 1, per-axis floor, no axis ever 0). */
export interface ManaPhilosophy {
  reliable: number;
  greedy: number;
  spelllands: number;
  budget: number;
}

// User customization
export interface Customization {
  deckFormat: DeckSize;
  /**
   * MTG format the build targets. Only commander-family formats generate;
   * 'paupercommander' (PDH) routes sourcing to a Scryfall pool constrained to
   * `f:paupercommander` and gates every pick on that legality. Optional: absent = 'commander'.
   */
  mtgFormat?: DeckFormat;
  landCount: number;
  nonBasicLandCount: number; // How many non-basic lands to include (rest will be basics)
  landsExplicit?: boolean; // Player typed lands/nonbasic: never auto-tuned, even at 37/15
  bannedCards: string[]; // Card names to exclude from deck generation
  banLists: BanList[]; // Named ban lists (preset + custom)
  mustIncludeCards: string[]; // Card names to force-include in deck generation (first priority)
  /** Cards the player locked in the deck this build regenerates
   *  (lib/deck/deck-locks). Seated like a must-include from that deck. */
  lockedCards?: string[];
  /** Cards to build the deck around (E1116): seated like a must-include, and
   *  the cards that play best with them join the pool (deckGeneration/buildAround). */
  buildAroundCards?: string[];
  tempBannedCards: string[]; // Temporary bans from deck toolbar (cleared on generation)
  /** Another take (E1116): the last build's picks, for one regenerate. The
   *  generator demotes the flexible ones (deckGeneration/anotherTake). Cleared
   *  after the build and never saved with it, like the other temp lists. */
  tempDemotedCards?: string[];
  /** Another take (E1116): the cards the takes behind the last build demoted,
   *  oldest first, and the settings they were built at (lib/deck/another-take).
   *  Tried last again, so a take never swings back to the build before it.
   *  Temp like the list above: cleared after the build, never saved as a setting.
   *  `combos` are the combo pieces the chain's first take kept, kept by every
   *  take after it; `swapped` is how many picks the last take swapped. */
  tempEarlierTakes?: {
    settings: string;
    takes: string[][];
    combos?: string[];
    swapped?: number;
    /** The locked cards the last take ran with: another lock removed frees a pick. */
    locks?: string[];
  };
  /** Another take (E1116): the last build's nonbasic lands, which a take keeps
   *  (deckGeneration/takeProtect.ts). Temp like the lists above. */
  tempTakeLands?: string[];
  tempMustIncludeCards: string[]; // Temporary must-includes from combo section (cleared on generation)
  maxCardPrice: number | null; // Max USD price per card, null = no limit
  deckBudget: number | null; // Total deck budget in USD, null = no limit
  budgetOption: BudgetOption; // EDHREC card pool: any (normal), budget, or expensive
  gameChangerLimit: GameChangerLimit; // How many game changer cards to allow
  targetBracket: TargetBracket; // Build-time power-level target (EDHREC card-pool filter)
  maxRarity: MaxRarity; // Max card rarity, null = no limit
  tinyLeaders: boolean; // Restrict all non-land cards to CMC <= 3
  collectionMode: boolean; // When true, constrain generation to owned cards
  collectionStrategy: CollectionStrategy; // 'full' = only owned cards, 'partial' = prioritize owned then fill with recommended
  collectionOwnedPercent: number; // 25-100, target % of non-land cards from collection in partial mode
  arenaOnly: boolean; // When true, only use cards available on MTG Arena
  scryfallQuery: string; // Additional Scryfall search syntax appended to all card queries (e.g. "set:mkm", "is:full-art")
  comboCount: number; // 0 = none, 1 = normal, 2 = a few extra, 3 = many combo pieces prioritized
  balancedRoles: boolean; // When true, boost cards that fill underrepresented functional roles (ramp, removal, etc.)
  // E80: price-sanity tie-break among comparable same-role candidates (see
  // cardPicking.ts's priceSanityTieBreak). This is a SMART DEFAULT, not a
  // plain boolean — the effective value (deckGenerator.ts's
  // `resolvePriceSanity`) is `priceSanity ?? (budgetOption !== 'expensive')`:
  // undefined defers to budgetOption (ON by default, OFF when the user
  // explicitly asked for premium/expensive picks), while an explicit
  // true/false always wins. No UI toggle yet — the live-eval harness can
  // still force either value via LIVE_GEN_PRICE_SANITY (deckGenerator.live.test.ts).
  priceSanity?: boolean;
  // E221: archetype tag-page blending — backfills a thin commander×theme pool
  // from the theme's own EDHREC tag page, weighted by how little local data
  // there is. `undefined` = OFF, and it STAYS off: E228 gated default-on
  // 2026-08-07 and rejected it (see archetypeBlend.ts). Correct for thin pools,
  // so the flag remains. No UI toggle — the live-eval harness forces it via
  // LIVE_GEN_ARCHETYPE_BLEND=1/0.
  archetypeBlend?: boolean;
  // E513: after the build, a whole-deck search makes a few swaps the objective
  // can justify (deckGeneration/phaseWholeDeckSearch.ts), disclosed in the
  // build report. ON unless `false` (default since 2026-10-06); no UI toggle.
  // The live harness turns it off with LIVE_GEN_OPTIMIZER=0.
  wholeDeckSearch?: boolean;
  // E515: discovery slot after the whole-deck search (discovery.ts). ON unless false.
  discoveryPicks?: boolean;
  // (Hyper Focus / `hyperFocus` was removed twice: E230 gated it 2026-08-07 and it
  // failed, its theme-exclusive predicate measuring EDHREC list truncation.
  // Not to return without a truncation-immune signal. See project_e230_hyper_focus_rejected.)
  // Mana-philosophy wheel (Manafoundry ranked item 22): four blendable weights
  // steering nonbasic land selection (reliable / greedy / spelllands / budget),
  // normalized to sum to 1 with a per-axis floor so no axis ever reaches 0.
  // `undefined` = OFF and the whole pass is skipped (byte-identical
  // generation). The wheel control shipped as E234 (#1518) and OFF is its
  // documented default — E231 default-on was answered 2026-08-07 and declined
  // (see manaPhilosophy.ts). The live-eval harness forces weights via
  // LIVE_GEN_MANA_PHILOSOPHY="r,g,s,b".
  manaPhilosophy?: ManaPhilosophy;
  ignoreOwnedBudget: boolean; // When true, owned cards don't count against budget limits
  ignoreOwnedRarity: boolean; // When true, owned cards skip max-rarity restriction
  currency: 'USD' | 'EUR'; // Price currency for budget filtering and display
  appliedExcludeLists: AppliedList[]; // User lists toggled on as exclude lists
  appliedIncludeLists: AppliedList[]; // User lists toggled on as must-include lists
  tempoAutoDetect: boolean;
  tempoPacing: Pacing;
  saltTolerance: SaltTolerance;
  // ── Alternative generators (Scryfall-driven) ──
  generationMode: GenerationMode; // 'edhrec' = default EDHREC pipeline; others synthesize the pool from Scryfall
  artThemeTag: string; // arttag: slug for 'art-theme' mode (e.g. 'dragon'); '' until chosen
  historicalYear: number; // print-year ceiling for 'historical' mode (cards printed on/before this year)
  permanentsOnly: boolean; // 'oracle-role' toggle: restrict the nonland pool to permanents (dodges counterspells)
  // Staples <-> Brew dial: 0 = Staples (amplify EDHREC inclusion, damp synergy),
  // 0.5 = Balanced (default — a mathematical no-op, every multiplier below
  // evaluates to 1x so generation is byte-identical to the pre-dial formula),
  // 1 = Brew (damp inclusion, amplify synergy/theme-fit/hidden-synergy lift).
  // See cardPicking.ts's calculateCardPriority for the multiplier math.
  brewLevel: number;
}
