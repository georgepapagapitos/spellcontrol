/**
 * Types for the goldfish manabase simulator. See `./index.ts` for the model,
 * its assumptions and the API contract.
 */

import type { Utilization } from './engine-helpers';
import type { SimCard } from './opening-hand-sim';
import type { ManaGate } from './gates';
import type { CostReducer } from './reducers';
import type { SpendRestriction } from './spend';

/**
 * A set of mana types as bits: W U B R G, then C for colourless-specific mana
 * ({C} costs and the {C} a Wastes or Sol Ring makes). A land that taps for
 * {W} or {U} is `W | U`; a hybrid {W/U} pip is `W | U` too.
 */
export type ManaMask = number;

export const MANA_W = 1;
export const MANA_U = 2;
export const MANA_B = 4;
export const MANA_R = 8;
export const MANA_G = 16;
export const MANA_C = 32;
/** Every color (a Treasure, Birds of Paradise). Not {C}. */
export const ANY_COLOR = 31;
/** Every mana type, colorless included. */
export const ALL_MANA = 63;

/** The mana symbols a mask is built from, in bit order. */
export const MANA_SYMBOLS = ['W', 'U', 'B', 'R', 'G', 'C'] as const;
export type ManaSymbol = (typeof MANA_SYMBOLS)[number];

/** One Hall's-theorem condition of a cost: at least `need` units must be able to make a mana in `mask`. */
export interface CostCheck {
  mask: ManaMask;
  need: number;
}

/** A castable face's mana cost, reduced to what paying it requires. */
export interface ManaCost {
  /** The printed cost, `{2}{W}{W}`. */
  text: string;
  /** Mana value of this face, X counted as 0. */
  mv: number;
  /** Generic mana (numbers, snow), payable by any unit. */
  generic: number;
  /** One entry per colored or {C} pip: the mask of mana that can pay it. */
  pips: readonly ManaMask[];
  /** Units needed to pay the cost: `generic + pips.length` (Phyrexian pips are paid with life). */
  units: number;
  /** Every union of the pips' masks with the pips it must cover, for the Hall check. */
  checks: readonly CostCheck[];
  /** Canonical identity of the cost: two cards with the same key are equally castable. */
  key: string;
}

/**
 * How a land enters. Every conditional wording the simulator recognizes has its
 * own kind; an `unless` clause it does not recognize is `conditional` and is
 * treated as tapped (the conservative reading).
 */
export type LandEntry =
  | { kind: 'untapped' }
  | { kind: 'tapped' }
  /** "you may pay 2 life. If you don't, it enters tapped": a goldfish always pays. */
  | { kind: 'shock' }
  /** "unless you control a Plains or an Island" (check lands, castles). */
  | { kind: 'check'; types: ManaMask }
  /** "unless you control two or fewer other lands". */
  | { kind: 'fast' }
  /** "unless you control two or more other lands". */
  | { kind: 'slow' }
  /** "unless you control two or more basic lands". */
  | { kind: 'basics'; count: number }
  /** "unless you have two or more opponents": untapped in multiplayer. */
  | { kind: 'bond' }
  /** "you may reveal a Plains or Island card from your hand" (snarls). */
  | { kind: 'reveal'; types: ManaMask }
  /** "unless you control a legendary creature". */
  | { kind: 'legendary' }
  /** "If you control two or more other lands, it enters tapped" (Den of the Bugbear). Deck page only. */
  | { kind: 'early' }
  /** "you may reveal an Elf card from your hand" (Gilt-Leaf Palace). Deck page only. */
  | { kind: 'revealTribe'; tribe: string }
  /** "unless you control three or more other Islands". Deck page only. */
  | { kind: 'typed'; types: ManaMask; count: number }
  /** "unless your opponents control eight or more lands". Deck page only. */
  | { kind: 'table'; count: number }
  | { kind: 'conditional' };

/** A library search that puts lands onto the battlefield (a fetch land, Cultivate). */
export interface LandSearch {
  /** Only basic lands qualify ("basic land card", "basic Forest card"). */
  basicOnly: boolean;
  /** Basic land types that qualify, as color bits (Plains = W). ANY_COLOR for "basic land card". */
  types: ManaMask;
  /** Lands put onto the battlefield. */
  count: number;
  /** Further lands put into the hand (Cultivate, Kodama's Reach). */
  toHand: number;
  /** "put it onto the battlefield tapped". */
  tapped: boolean;
  /** Fabled Passage: the land untaps if you control this many lands. 0 = never. */
  untapAtLands: number;
}

/** Choose-on-entry production: Thriving lands, Pathways, Coldsteel Heart. */
export interface ManaChoice {
  /** Always produced (Thriving Isle's {U}). */
  fixed: ManaMask;
  /** The colors one may be chosen from. */
  options: ManaMask;
}

/**
 * A mana ability that takes another source's mana: a filter land, a Signet,
 * Great Hall of the Citadel. Deck page only.
 */
export interface ManaFilter {
  /** What the mana fed in must be (a filter land's {B/G}); 0 = any. */
  feed: ManaMask;
  /** What comes out, one entry per mana. */
  out: readonly ManaMask[];
  /** What its other abilities make with nothing fed in; 0 = nothing (a Signet). */
  alone: ManaMask;
}

/** The playable land side of a card: a land, or the back of a spell//land MDFC. */
export interface LandFace {
  /** One entry per mana the land makes when tapped (Ancient Tomb: `[C, C]`). Empty for a land that makes none. */
  units: readonly ManaMask[];
  entry: LandEntry;
  /** Basic land types on its type line, as color bits. */
  types: ManaMask;
  /** Has the Basic supertype. */
  basic: boolean;
  /** A fetch land: sacrificed on entry for the searched land(s). */
  fetch: LandSearch | null;
  /** Karoo: returns a land you control to hand on entry. */
  bounce: boolean;
  /**
   * The basic land type the returned land must have, untapped, or the Karoo is
   * sacrificed (Coral Atoll's Island); 0 = any land. Deck page only.
   */
  returns?: ManaMask;
  /** Its mana ability needs this many lands in play (Temple of the False God: 5). 0 = none. */
  minLands: number;
  choice: ManaChoice | null;
  /** Mana that needs something else first (`./gates.ts`). Deck page only. */
  gate?: ManaGate;
  /** Deck page only. */
  filter?: ManaFilter;
  /** An artifact land (turns on "control an artifact"). Deck page only. */
  artifact?: boolean;
  /** Gemstone Caverns: any color only when it starts in play. Deck page only. */
  luck?: boolean;
}

/** What casting a nonland card does to the mana supply. */
export type RampEffect =
  /** A mana rock or dork. `delay` 1 = usable from next turn (summoning sick, enters tapped). */
  | {
      kind: 'source';
      units: readonly ManaMask[];
      delay: 0 | 1;
      /** Doesn't untap (Mana Vault): its units are spent once. */
      oneShot: boolean;
      choice: ManaChoice | null;
      /** In-play bits it waits for (Mox Amber). Deck page only. */
      needs?: number;
      /** Deck page only. */
      filter?: ManaFilter;
      /** Costs nothing and taps at once: in hand it is already a source. Deck page only. */
      fromHand?: boolean;
    }
  /** Puts lands from the library onto the battlefield (Cultivate, Wood Elves). */
  | { kind: 'search'; search: LandSearch; sacrificeLand: boolean }
  /** Makes Treasures once (Big Score). */
  | { kind: 'treasure'; count: number };

/**
 * What casting a card does for the hand (see `./draw.ts`). Zeros are absent.
 * Applied in this order: scry (first when `scryFirst`), the draw or the look,
 * then putBack/discard, then scry (when not first).
 */
export interface DrawEffect {
  /** Cards drawn. */
  draw: number;
  /** Cards from the hand put back on top of the library afterwards (Brainstorm). */
  putBack: number;
  /** Cards discarded afterwards (Faithless Looting). */
  discard: number;
  /** Cards looked at (Impulse, Dig, Ponder); 0 = none. */
  look: number;
  /** Of the cards looked at, how many go to the hand; 0 with a draw = the drawn cards are the best of the look. */
  take: number;
  /** The cards taken must be lands (Satyr Wayfinder). */
  landOnly?: boolean;
  /** Scry or surveil this many. */
  scry: number;
  scryFirst: boolean;
  /** Cards drawn every turn from the turn after this is cast (Phyrexian Arena). */
  perTurn: number;
}

/** A card reduced to what the simulator reads. Built once by `classifyManaCard`. */
export interface ManaCard {
  name: string;
  /** Front face is a land (a land drop, never cast). */
  landCard: boolean;
  /** The land it can be played as (front land, or MDFC back). */
  land: LandFace | null;
  /** Spell front with a land back: played as whichever the turn needs. */
  mdfc: boolean;
  /** Cost of the castable front face; null for lands and cards with no mana cost. */
  cost: ManaCost | null;
  ramp: RampEffect | null;
  /**
   * Mana an instant or sorcery adds for this turn only (Dark Ritual). Kept
   * apart from `ramp`: only a goal run casts it, and only when it lets a piece
   * or tutor be cast that turn. The castability numbers never see it.
   */
  ritual: readonly ManaMask[] | null;
  /** Draw and selection when cast; null for a card the text does not show drawing. */
  draw: DrawEffect | null;
  /** Card types of the front face as `KIND_BITS` (a spell's type for cost reducers). */
  kinds: number;
  /** Colors of the front face (what a "red spells" reducer reads); not the color identity. */
  colors: ManaMask;
  /** Lowercased subtypes of the front face, and `*` for a changeling. */
  tribes: readonly string[];
  /** Static "spells you cast cost {N} less" this card gives once cast (`./reducers.ts`). */
  reducers: readonly CostReducer[];
  /** Legendary creature (turns on "unless you control a legendary creature"). */
  legendaryCreature: boolean;
  /** Legendary front face (a "legendary spells" restriction reads it). */
  legendary: boolean;
  /** Has devoid (a "spell with devoid" restriction reads it). */
  devoid?: boolean;
  /**
   * Mana that carries a spend restriction ("Spend this mana only to cast Myr
   * spells") or a cost the goldfish can't always pay (Springleaf Drum's other
   * creature, Cryptex's graveyard). `land`, `ramp` and `ritual` above read the
   * card WITHOUT that mana; these read it with it, for a game where the deck
   * can spend and pay for it. The engine picks one per game by the share of
   * the deck (`sourceShare` in `spend.ts`). Absent when neither applies.
   */
  spend?: {
    /** The spells the mana pays for; null when it pays for any. */
    restriction: SpendRestriction | null;
    /** What the cost needs in play, as the cards that supply it; no filters = unpayable. */
    needs?: SpendRestriction;
    land: LandFace | null;
    ramp: RampEffect | null;
    ritual: readonly ManaMask[] | null;
  };
  /** The reduction `isKeepableHand` reads, so the keep rule matches the app's panels. */
  sim: SimCard;
}

/** A deck ready to simulate. Build with `buildManaDeck` or `compileManaDeck`. */
export interface ManaDeck {
  /** The command zone, in canonical (name) order. */
  commanders: readonly ManaCard[];
  /** The library in canonical (name) order, so input order never moves a result. */
  library: readonly ManaCard[];
}

/** One simulated game, turn by turn (see `ManaSimOptions.onGame`). */
export interface GameTrace {
  /** Index = turn: spells cast so far, the commander and ramp included. */
  casts: number[];
  /** Index = turn: land drops made so far. */
  drops: number[];
  /** The turn the goal was met, or `horizon + 1` (no goal: `maxTurn + 1`) when it was not. */
  online: number;
}

export interface ManaSimOptions {
  /** Games to simulate. Default 1000. */
  games?: number;
  /** Index of the first game simulated. Default 0. Only `simulateGoalTurns` slices use it. */
  firstGame?: number;
  /**
   * `simulateGoalSteps` only: the generator yields between turns once
   * `performance.now()` passes `until`. The caller moves `until` before each step.
   */
  budget?: { until: number };
  /** PRNG seed. Default: derived from the card names, so the same list always gives the same numbers. */
  seed?: number;
  /**
   * Costs to measure that no card in the deck carries: "had you drawn a card
   * costing this, could you cast it on curve?". They ride the same games and
   * change nothing about how the deck plays, so one run answers any number of
   * candidates. Results come back in `ManaSimResult.probes`, in this order.
   */
  probes?: readonly ManaCost[];
  /**
   * Ask only "when can the commanders be cast?": the goldfish never casts them,
   * so what would pay for them (a one-shot included) is still there on the turn
   * measured, and no other cost is measured.
   */
  holdCommanders?: boolean;
  /** Last turn simulated. Default 10. Castability is measured for mana values up to this turn. */
  maxTurn?: number;
  /**
   * Keep rule. `app` (default) keeps by `isKeepableHand`, the rule the deck
   * view's test hand and the playtest sheet use. `karsten` is Frank Karsten's
   * land-count rule from his 2022 colour-source article, for reproducing his
   * tables.
   */
  mulligan?: 'app' | 'karsten';
  /** The first mulligan is free (CR 103.4c, multiplayer). Default true. */
  freeMulligan?: boolean;
  /** Counted mulligans allowed after the free one. Default 2 (`app`) or 3 (`karsten`, down to four cards). */
  mulliganDepth?: number;
  /**
   * Play on from a given opening instead of mulliganing to a keepable hand:
   * `hand` is the cards dealt, by name (one copy each; the rest of the seven
   * are random if it names fewer than seven), and `bottom` cards go to the
   * library bottom London-style (0 keeps all seven). The hand is kept as
   * dealt: no keep rule, no further mulligans. Without `hand`, a fresh seven
   * each game, so `bottom: 0` is a free mulligan and `bottom: 1` a counted one.
   */
  opening?: { hand?: readonly string[]; bottom?: number };
  /**
   * A cost standing for the deck's typical spell. It is measured on every turn
   * (as if held in hand), and `ManaSimResult.tipping` comes back.
   */
  typicalCost?: ManaCost;
  /** Turns 1 through this are counted in `ManaSimResult.utilization`. Default 8. */
  utilTurns?: number;
  /**
   * Called once per game with what happened by the end of each turn, indexed
   * by turn (0 unused). A goal run keeps playing after the goal is met, to
   * `goal.horizon`, so the other counts cover the whole game.
   */
  onGame?: (game: GameTrace) => void;
  /** The starting player draws on turn 1 (CR 800.7, multiplayer). Default true. */
  drawOnTurnOne?: boolean;
  /** Opponents at the table (bond lands). Default 3. */
  opponents?: number;
  /**
   * The deck page's readings, which the deck generator leaves off: restricted
   * mana is counted card by card (`./restricted.ts`), and a land search takes
   * a random copy, not the one about to be drawn.
   */
  deckPage?: boolean;
  /** With `deckPage`, the card behind each of `probes`, in order. */
  probeCards?: readonly ManaCard[];
}

/** Castability of one cost across the simulated games. Rates are 0–1; null when never measurable. */
export interface CastRates {
  /** P(castable on the turn equal to its mana value). */
  onCurve: number | null;
  /**
   * P(castable on curve | the mana amount was there). Only color can fail
   * this: the Karsten measure, with ramp counted as mana.
   */
  onCurveGivenMana: number | null;
  /** P(castable by the turn after). */
  nextTurn: number | null;
  nextTurnGivenMana: number | null;
  /**
   * Per mana type, the share of on-curve games with enough mana where that
   * type was short. A two-colour shortfall blames both.
   */
  shortBy: Partial<Record<ManaSymbol, number>>;
}

export interface CardCastability extends CastRates {
  name: string;
  mv: number;
  cost: string;
  /** Copies in the library. */
  copies: number;
  /** Karsten's bar for this mana value: (89 + mv)%, mv clamped to 1–7. */
  karstenBar: number;
}

export interface ManaSimResult {
  /** The `probes` asked for, in order (`copies` is 0). */
  probes: CardCastability[];
  games: number;
  seed: number;
  maxTurn: number;
  mulligan: {
    /** Share of games whose first seven was kept. */
    keepRate7: number;
    /** Mean size of the hand kept. */
    avgKeptSize: number;
    /** Share of games by kept hand size. */
    keptSizeShare: Record<number, number>;
  };
  landDrops: {
    /** Index = turn (0 unused): share of games that played a land from hand that turn. */
    hitRate: number[];
    /** Index = turn: share of games that had made every land drop through that turn. */
    onCurveRate: number[];
    /** Index = turn: mean lands on the battlefield at end of turn, ramped lands included. */
    avgLandsInPlay: number[];
  };
  /** Missed land drops: fewer than 3 lands played by the end of turn 3, fewer than 4 by turn 4. */
  screw: { missedDropBy3: number; missedDropBy4: number };
  /**
   * Flood, measured at the end of turn 6: `surplusLands` = at least two land
   * cards stuck in hand (drawn beyond the six drops); `rate` = that AND no
   * nonland card left in hand, so the extra mana has nothing to buy.
   */
  flood: { rate: number; surplusLands: number };
  mana: {
    /** Index = turn: mean mana available after the land drop (lands, rocks, dorks, Treasures). */
    average: number[];
    /** Index = turn: share of games with at least `turn` mana available that turn. */
    atLeastTurn: number[];
    /** Index = turn: mean mana spent on spells that turn. */
    spent: number[];
    /** Index = turn: mean mana available that turn, ramp cast that turn included. */
    available: number[];
  };
  /** Mana spent ÷ mana available over turns 1 to `ManaSimOptions.utilTurns`, across games. */
  utilization: Utilization;
  /**
   * With `ManaSimOptions.typicalCost`: index = turn, the share of games that could
   * cast the typical spell on that turn (mana and colors both); else null.
   */
  tipping: number[] | null;
  /** Deck-level castability: the per-card rates averaged over nonland spells, each copy weighing one. */
  castability: {
    onCurve: number | null;
    onCurveGivenMana: number | null;
    nextTurn: number | null;
    nextTurnGivenMana: number | null;
    /** Nonland spells with a measurable mana value (≤ maxTurn). */
    measured: number;
    /** Measured spells whose on-curve rate given the mana is below Karsten's (89 + mv)% bar. */
    belowKarstenBar: number;
  };
  commanders: CardCastability[];
  /** Every distinct nonland spell, hardest to cast on curve first. */
  cards: CardCastability[];
}

/**
 * A goal for `simulateGoal`: on what turn is the deck's win path assembled and
 * paid for? Any one option met ends the game for that run.
 */
export interface ManaGoal {
  /** `need` distinct `names` of a complete combo, a single alt-win card, or a strategic mass. */
  options: ReadonlyArray<{ names: readonly string[]; need: number }>;
  /**
   * Tutor names. A cast tutor fetches the cheapest still-missing piece of the
   * option closest to done into HAND, where it still has to be cast.
   */
  tutors?: readonly string[];
  /**
   * Stop each game after this turn. A game still short of the goal is recorded
   * as `horizon + 1`. Default: play until the library is drawn out.
   */
  horizon?: number;
}
