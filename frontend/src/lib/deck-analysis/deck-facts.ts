/**
 * A few plain, measured facts about one deck (E1232): when the commander can be
 * cast, how often the first three land drops happen, and how many lands can
 * enter tapped. No grade, no target, no comparison. Each fact is null unless it
 * can be known, and a null fact is not shown.
 */

import type { ScryfallCard } from '@/deck-builder/types';
import { compileManaDeck } from '@/lib/mana-sim';
import type { ManaCard, ManaDeck } from '@/lib/mana-sim/types';
import { simulateSliced } from './castability';
import { alwaysOnMana, givesUpALand, sacrificesALandToRamp } from './goldfish-limits';
import { unjudgedCost } from './unjudged-cost';
import type { CardTally } from './card-tally';

/** Games behind the commander figure: about two points of noise at most. */
export const COMMANDER_GAMES = 2000;

/** A commander costing this much is mostly reached by things the goldfish doesn't count. */
export const BIG_COMMANDER_MV = 7;
/** This many cards making the commander cheaper move the figure, and the goldfish skips them. */
export const TOO_MANY_REDUCERS = 3;
/** Lands are how a deck gets its mana when they are this share of it... */
const LAND_SHARE = 0.25;
/** ...and at least this many times its other mana sources. */
const LANDS_PER_OTHER_SOURCE = 2;

/** Where the figure for turn N reads better one turn later. */
const LATER_TURN_UNDER = 0.5;
/** Below this the line would read "about 0 games in 10": say nothing. */
const TOO_RARE = 0.05;

export interface DeckFactsInput {
  commanders: readonly ScryfallCard[];
  /** The mainboard without the command zone, one entry per copy. */
  library: readonly ScryfallCard[];
  /** Whether the format has a commander. */
  hasCommander: boolean;
  /** The format's deck size, command zone included. */
  deckSize: number;
  /** A format played one on one (Brawl): no draw on turn 1 on the play. */
  twoPlayer?: boolean;
}

export interface TappedFact {
  /** Lands that can enter tapped, a land fetched tapped included. */
  tapped: number;
  /** Cards that can be played as a land. */
  lands: number;
  /** Of `lands`, the ones that are a spell or a land. */
  spellLands: number;
  /** Of `tapped`, the ones that enter untapped and fetch a land tapped. */
  fetchTapped: number;
  /** Lands that ask for life to enter untapped, not counted as tapped. */
  payLife: number;
  cards: CardTally[];
}

export interface DeckFacts {
  /** The chance of the first three land drops, keeping the first seven; null when not stated. */
  landDrops: number | null;
  /** Null when there are no lands. */
  tapped: TappedFact | null;
  /** The commanders whose first cast can be judged. */
  castable: ScryfallCard[];
  /** The deck as the simulator reads it, for the commander games. */
  deck: ManaDeck;
  /** Cards draw from turn 1 (multiplayer), or the game is counted on the play. */
  onDraw: boolean;
}

// A reversible card keeps both its type line and its text on the faces.
const unread = (c: ScryfallCard): boolean =>
  !(c.type_line || c.card_faces?.[0]?.type_line) ||
  (c.oracle_text == null && !c.card_faces?.some((f) => f.oracle_text != null));

/** P(at least `k` of `copies` among `seen` cards of a library of `size`). */
export function chanceAtLeast(k: number, size: number, copies: number, seen: number): number {
  const n = Math.min(seen, size);
  const choose = (a: number, b: number): number => {
    if (b < 0 || b > a) return 0;
    let out = 1;
    for (let i = 0; i < b; i++) out *= (a - i) / (i + 1);
    return out;
  };
  let under = 0;
  for (let i = 0; i < k; i++) under += choose(copies, i) * choose(size - copies, n - i);
  return Math.max(0, 1 - under / choose(size, n));
}

/** Other ways to pay, or words that change what the first cast costs. */
// The keyword has to be the card's own ("Blitz {2}{R}"), not a rule about it
// ("Blitz costs you pay cost {1} less").
const OTHER_WAY =
  /^(?:eminence|commander ninjutsu|ninjutsu|sneak|blitz|dash|evoke|emerge|spectacle|prowl|surge|madness|mutate|morph|megamorph|disguise|foretell|suspend|miracle|overload|bestow|freerunning|impending|plot|warp|harmonize|web-slinging|mayhem)(?: \d+)? ?(?:\{|—)|^[a-z]+ offering\b/m;
const SELF_COST =
  /this spell costs [^.]*(?:less|more)|rather than pay (?:this spell's|its) mana cost|as an additional cost to cast this spell|you may cast this spell without paying|cast this spell only|this spell can't be cast/;

/**
 * Whether a commander is normally cast for its printed cost, early enough for a
 * goldfish to say when. X, cost cuts, another way in, a command-zone ability, a
 * double-faced card with a second castable side and very large commanders are
 * all left out rather than guessed.
 */
export function commanderCanBeJudged(card: ScryfallCard): boolean {
  const front = card.card_faces?.[0];
  const cost = front?.mana_cost ?? card.mana_cost ?? '';
  const type = (front?.type_line ?? card.type_line ?? '').toLowerCase();
  if (!cost || /\/p\}/i.test(cost) || unjudgedCost(card)) return false;
  if (!card.cmc || card.cmc >= BIG_COMMANDER_MV) return false;
  if (/\b(instant|sorcery|land)\b/.test(type)) return false;
  if (card.layout === 'modal_dfc' && card.card_faces?.[1]?.mana_cost) return false;
  const text = (front?.oracle_text ?? card.oracle_text ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(
      new RegExp(`\\b${escape(card.name.split(' //')[0].toLowerCase())}\\b`, 'g'),
      'this spell'
    );
  return !OTHER_WAY.test(text) && !SELF_COST.test(text);
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Cards in the library that make this commander cheaper to cast. */
function reducersFor(commander: ManaCard, library: readonly ManaCard[]): number {
  return library.filter((c) =>
    c.reducers.some((r) =>
      r.filters.some(
        (f) =>
          (!f.colors || f.colors & commander.colors) &&
          (!f.kinds || f.kinds & commander.kinds) &&
          !(f.notKinds & commander.kinds) &&
          (!f.tribe || commander.tribes.includes(f.tribe) || commander.tribes.includes('*'))
      )
    )
  ).length;
}

/** Everything known without simulating. Null while any card's text is missing. */
export function readDeckFacts({
  commanders,
  library,
  hasCommander,
  deckSize,
  twoPlayer,
}: DeckFactsInput): DeckFacts | null {
  if (library.length === 0 || [...commanders, ...library].some(unread)) return null;
  // Only a multiplayer game draws on turn 1 and lets a bond land enter untapped.
  const multiplayer = hasCommander && !twoPlayer;
  const onDraw = multiplayer;
  const compiled = compileManaDeck(
    { commanders, library: library.map(alwaysOnMana) },
    { deckPage: true }
  );
  const ramps = new Set(library.filter(sacrificesALandToRamp).map((c) => c.name));
  const deck: ManaDeck = {
    commanders: compiled.commanders,
    library: compiled.library.map((c) =>
      ramps.has(c.name) && c.ramp?.kind === 'search'
        ? { ...c, ramp: { ...c.ramp, sacrificeLand: true } }
        : c
    ),
  };
  const conditional = new Set(library.filter((c) => alwaysOnMana(c) !== c).map((c) => c.name));
  const untapped = new Set(multiplayer ? ['untapped', 'shock', 'bond'] : ['untapped', 'shock']);

  // The compiled deck is in its own order, so cards are matched back by name.
  const cardOf = new Map(library.map((c) => [c.name, c]));
  const byName = new Map<string, CardTally>();
  let lands = 0;
  let spellLands = 0;
  let tapped = 0;
  let fetchTapped = 0;
  let payLife = 0;
  let others = 0;
  for (const mana of deck.library) {
    const face = mana.land;
    if (!face) {
      // A conditional source is still one of the ways the deck gets mana.
      if (mana.ramp || mana.ritual || mana.spend || conditional.has(mana.name)) others++;
      continue;
    }
    lands++;
    if (!mana.landCard) spellLands++;
    const itself = !untapped.has(face.entry.kind);
    const fetched = !itself && !!face.fetch?.tapped;
    if (face.entry.kind === 'shock') payLife++;
    if (!itself && !fetched) continue;
    tapped++;
    if (fetched) fetchTapped++;
    const row = byName.get(mana.name);
    if (row) row.count++;
    else byName.set(mana.name, { name: mana.name, count: 1, card: cardOf.get(mana.name) });
  }

  // A deck still being built has no odds: they are of a list that isn't there yet.
  const finished =
    commanders.length + library.length >= deckSize && (!hasCommander || commanders.length > 0);
  const landsAreTheMana =
    lands >= LAND_SHARE * library.length && lands >= LANDS_PER_OTHER_SOURCE * others;
  return {
    deck,
    onDraw,
    landDrops:
      finished && landsAreTheMana
        ? // Three lands among the cards seen by turn 3 means a drop on turns 1, 2 and 3.
          chanceAtLeast(3, library.length, lands, onDraw ? 10 : 9)
        : null,
    tapped:
      lands > 0
        ? {
            tapped,
            lands,
            spellLands,
            fetchTapped,
            payLife,
            cards: [...byName.values()],
          }
        : null,
    castable:
      finished && hasCommander && !library.some(givesUpALand)
        ? commanders.filter(
            (card) =>
              commanderCanBeJudged(card) &&
              deck.commanders.every(
                (c) => c.name !== card.name || reducersFor(c, deck.library) < TOO_MANY_REDUCERS
              )
          )
        : [],
  };
}

/**
 * The deck as a player heading for the commander plays it: lands and mana
 * sources only. Other spells are held, so they never use up a one-shot (Lotus
 * Petal) or keep a spell-or-land card out of the land drop.
 */
function savingForCommander(deck: ManaDeck): ManaDeck {
  return {
    commanders: deck.commanders,
    library: deck.library.map((c) =>
      c.landCard || c.ramp || c.spend?.ramp ? c : { ...c, cost: null, ritual: null }
    ),
  };
}

export interface CommanderOdds {
  name: string;
  turn: number;
  /** 0 to 1. */
  chance: number;
}

/**
 * Games the commander can be cast, keeping the first seven cards: the goldfish
 * with no mulligans, saving for the commander and measuring only it. A commander is left out when
 * it can't be cast often enough to say anything. Null once cancelled.
 */
export async function commanderOdds(
  { deck, castable, onDraw }: Pick<DeckFacts, 'deck' | 'castable' | 'onDraw'>,
  isCancelled: () => boolean = () => false,
  games = COMMANDER_GAMES
): Promise<CommanderOdds[] | null> {
  const result = await simulateSliced(
    savingForCommander(deck),
    {
      games,
      holdCommanders: true,
      mulliganDepth: 0,
      freeMulligan: false,
      drawOnTurnOne: onDraw,
      opponents: onDraw ? 3 : 1,
    },
    isCancelled
  );
  if (!result) return null;
  const out: CommanderOdds[] = [];
  for (const card of castable) {
    const row = result.commanders.find((r) => r.name === card.name);
    if (!row || row.onCurve === null) continue;
    const later = row.onCurve < LATER_TURN_UNDER && row.nextTurn !== null;
    const chance = later ? (row.nextTurn as number) : row.onCurve;
    if (chance >= TOO_RARE) out.push({ name: card.name, turn: row.mv + (later ? 1 : 0), chance });
  }
  return out;
}

const CACHED_LISTS = 8;
const cache = new Map<string, Promise<CommanderOdds[]>>();

/** One run per card list, shared by every mount. */
export function sharedCommanderOdds(
  key: string,
  facts: Pick<DeckFacts, 'deck' | 'castable' | 'onDraw'>
): Promise<CommanderOdds[]> {
  let odds = cache.get(key);
  if (!odds) {
    if (cache.size >= CACHED_LISTS) cache.delete(cache.keys().next().value as string);
    odds = commanderOdds(facts) as Promise<CommanderOdds[]>;
    cache.set(key, odds);
  }
  return odds;
}

/** "about 7 games in 10". Never "10 in 10": a game can always go wrong. */
export function inTen(chance: number): string {
  if (chance >= 0.95) return 'more than 9 games in 10';
  const n = Math.max(1, Math.round(chance * 10));
  return `about ${n} ${n === 1 ? 'game' : 'games'} in 10`;
}
