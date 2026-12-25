/**
 * Spend restrictions: mana that pays only for some spells ("Spend this mana
 * only to cast creature spells", "This mana can't be spent to cast nonartifact
 * spells"). Read from Oracle text once per card (`parseSpendRestriction`), then
 * weighed against a deck (`spendShare`): the share of the deck's spells the
 * mana can pay for. A Myr-only rock in a deck with no Myr is worth nothing; a
 * creature-only dork in a deck of creatures is worth nearly a whole rock.
 *
 * The goldfish casts spells and nothing else, so mana that pays only for
 * abilities, upkeep, unlocking doors or turning cards face up pays for nothing
 * here, and a wording this reader doesn't know pays for nothing too. Both read
 * low on purpose: an unread restriction must never read as free mana.
 *
 * The same share credits a cost the goldfish can't always pay (`costNeed` in
 * classify.ts): tapping another creature reads as the deck's share of
 * creatures, an unpayable cost as 0 (`sourceShare`).
 *
 * ponytail: a share, not a payment rule. The engine pays costs from a pool of
 * interchangeable color masks and measures castability per distinct cost, so a
 * restricted unit can't follow the one spell it may pay for; each game the
 * source works in full or not at all, with probability equal to its share
 * (engine.ts). That reads a creature-only dork in a half-creature deck as half
 * a dork, when the real card is a whole dork on the turns a creature is in
 * hand. The deck page counts it card by card instead (`./restricted.ts`); this
 * share is what the deck generator and the other goldfish runs still read.
 */

import type { ManaCard, ManaDeck, ManaMask } from './types';
import { maskOf } from './cost';
import { gameSeed } from './game-seed';
import { KIND_BITS } from './reducers';
import { mulberry32 } from '../playtest/rng';

/** One kind of spell the mana can pay for; a spell qualifies when it meets every set field. */
export interface SpendFilter {
  /** Spell has every one of these types (0 = any). */
  kinds: number;
  /** Spell has none of these types. */
  notKinds: number;
  /** Spell has at least one of these colors (0 = any). */
  colors: ManaMask;
  /** Spell has every one of these subtypes ("elf"; "time", "lord"). */
  tribes: readonly string[];
  legendary: boolean;
  colorless: boolean;
  multicolored: boolean;
  monocolored: boolean;
  /** Mana value at least this (0 = any). */
  minMv: number;
  /** {X} in the mana cost. */
  xCost: boolean;
  /** "Of the chosen type": a creature of the deck's best creature type. */
  chosenType: boolean;
  /** "Of that color": a monocolored spell of the deck's best color. */
  chosenColor: boolean;
  /** Your commander. */
  commander: boolean;
  /** With `chosenType`: the only types that may be chosen (Eclipsed Realms). Deck page only. */
  among?: readonly string[];
  /** Spell has devoid. Deck page only. */
  devoid?: boolean;
}

export interface SpendRestriction {
  /** The spells the mana can pay for (any filter). Empty: none the goldfish casts. */
  filters: readonly SpendFilter[];
}

/** A restriction sentence in normalized (lowercased) Oracle text. */
export const RESTRICTION =
  /spend (?:this|that) mana only [^.\n]*|(?:this|that) mana can't be spent [^.\n]*/;

const COLOR_WORDS: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

/** A filter with nothing set: any spell. */
export const blankFilter = (): SpendFilter => ({
  kinds: 0,
  notKinds: 0,
  colors: 0,
  tribes: [],
  legendary: false,
  colorless: false,
  multicolored: false,
  monocolored: false,
  minMv: 0,
  xCost: false,
  chosenType: false,
  chosenColor: false,
  commander: false,
});

/** One "colorless eldrazi" / "dragon creature" / "noncreature" phrase before "spell". */
function itemFilter(item: string, extra: Partial<SpendFilter>): SpendFilter {
  const f: SpendFilter = { ...blankFilter(), ...extra };
  const tribes: string[] = [];
  for (const w of item.split(/\s+/).filter(Boolean)) {
    const non = /^non-?(\w+)$/.exec(w);
    if (COLOR_WORDS[w]) f.colors |= maskOf([COLOR_WORDS[w]]);
    else if (w in KIND_BITS) f.kinds |= KIND_BITS[w as keyof typeof KIND_BITS];
    else if (non && non[1] in KIND_BITS) f.notKinds |= KIND_BITS[non[1] as keyof typeof KIND_BITS];
    else if (w === 'legendary') f.legendary = true;
    else if (w === 'colorless') f.colorless = true;
    else if (w === 'multicolored') f.multicolored = true;
    else if (w === 'monocolored') f.monocolored = true;
    // Anything else is read as a subtype. A word that is not one ("kicked",
    // "face-down", "outlaw") then matches no spell, which is the safe reading.
    else tribes.push(w);
  }
  f.tribes = tribes;
  return f;
}

/** Corrupted Crossroads. Read for the deck page only, so the generator's reading stays. */
const DEVOID: [RegExp, () => Partial<SpendFilter>] = [/^ with devoid/, () => ({ devoid: true })];

const SUFFIXES: ReadonlyArray<[RegExp, (m: RegExpMatchArray) => Partial<SpendFilter>]> = [
  [/^ with mana value (\d+) or_greater/, (m) => ({ minMv: Number(m[1]) })],
  [/^ with \{x\} in (?:its|their) mana costs?/, () => ({ xCost: true })],
  [/^ of the chosen type/, () => ({ chosenType: true })],
  [/^ of that colou?r/, () => ({ chosenColor: true, monocolored: true })],
];

/** The filters of a "cast …" alternative: "an instant or sorcery spell", "Myr spells". */
function castFilters(part: string, deckPage: boolean): SpendFilter[] {
  if (/^(?:your commander|a commander spell|commander spells)\b/.test(part)) {
    return [{ ...blankFilter(), commander: true }];
  }
  const out: SpendFilter[] = [];
  // "Or greater" would otherwise split as an alternative.
  let rest = part.replace(/ or greater/g, ' or_greater');
  while (rest) {
    const m = rest.match(/^(?:a |an )?(.*?)\bspells?\b/);
    if (!m) break;
    rest = rest.slice(m[0].length);
    let extra: Partial<SpendFilter> = {};
    for (const [re, read] of deckPage ? [...SUFFIXES, DEVOID] : SUFFIXES) {
      const s = rest.match(re);
      if (s) {
        extra = read(s);
        rest = rest.slice(s[0].length);
        break;
      }
    }
    const sep = rest.match(/^(?:,\s*(?:and\/or |and |or )?| (?:and\/or|or|and) )/);
    // An unread tail ("spells from your graveyard", "spells you don't own")
    // narrows the spell in a way this reader can't follow: drop that phrase.
    if (rest !== '' && !sep) break;
    const items = m[1].trim()
      ? m[1].trim().split(/,\s*(?:and\/or |and |or )?|\s+and\/or\s+|\s+and\s+|\s+or\s+/)
      : [''];
    for (const item of items) out.push(itemFilter(item, extra));
    if (!sep) break;
    rest = rest.slice(sep[0].length);
  }
  return out;
}

const VERB = '(?:to\\s+)?(?:cast|activate|pay|turn|unlock|foretell|gain|put)\\b';
const ALTERNATIVES = new RegExp(
  `,\\s*(?:and\\/or |and |or )?(?=${VERB})|\\s+(?:or|and)\\s+(?=${VERB})`
);

/**
 * The restriction on a mana ability's output, from its normalized text, or
 * null when the mana is unrestricted. `text` is the ability's line (or the
 * whole face) lowercased, as `classify.ts` normalizes it.
 */
export function parseSpendRestriction(text: string, deckPage = false): SpendRestriction | null {
  const m = text.match(RESTRICTION);
  if (!m) return null;
  const sentence = m[0];
  const only = /^spend (?:this|that) mana only (.*)$/.exec(sentence);
  if (only) {
    const body = only[1].trim();
    const xOnly = /^on costs that contain \{x\}/.test(body);
    if (xOnly) return { filters: [{ ...blankFilter(), xCost: true }] };
    const filters: SpendFilter[] = [];
    for (const alt of body.split(ALTERNATIVES)) {
      const cast = /^(?:to\s+)?cast\s+(.*)$/.exec(alt.trim());
      if (cast) filters.push(...castFilters(cast[1].trim(), deckPage));
      // "activate abilities …", "pay cumulative upkeep costs", "unlock a door":
      // nothing the goldfish casts.
    }
    return { filters };
  }
  // "This mana can't be spent to cast nonartifact spells": artifact spells only.
  const not = /^(?:this|that) mana can't be spent to cast (?:a |an )?non-?(\w+) spells?$/.exec(
    sentence.trim()
  );
  if (not && not[1] in KIND_BITS) {
    return {
      filters: [{ ...blankFilter(), kinds: KIND_BITS[not[1] as keyof typeof KIND_BITS] }],
    };
  }
  // ponytail: "can't be spent to cast spells (from your hand)" and "can't be
  // spent to pay generic mana costs" (Jegantha) read as paying for nothing;
  // the second pays colored pips. Model it as a pips-only unit if one matters.
  return { filters: [] };
}

const bitCount = (m: number): number => {
  let n = 0;
  for (let v = m; v; v &= v - 1) n++;
  return n;
};

const COLORS = [1, 2, 4, 8, 16];

export function matches(
  f: SpendFilter,
  c: ManaCard,
  commander: boolean,
  chosenTribe: string | null,
  chosenColor: ManaMask,
  /** "A spell of the chosen type" is any card of it, a kindred one too (deck page). */
  anyCardType = false
): boolean {
  if (f.commander) return commander;
  if ((c.kinds & f.kinds) !== f.kinds || (c.kinds & f.notKinds) !== 0) return false;
  if (f.colors && (c.colors & f.colors) === 0) return false;
  const has = (t: string): boolean => c.tribes.includes(t) || c.tribes.includes('*');
  if (!f.tribes.every(has)) return false;
  if (f.chosenType && !(chosenTribe && has(chosenTribe))) return false;
  if (f.chosenType && !anyCardType && !(c.kinds & KIND_BITS.creature)) return false;
  if (f.legendary && !c.legendary) return false;
  if (f.devoid && !c.devoid) return false;
  if (f.colorless && c.colors !== 0) return false;
  if (f.multicolored && bitCount(c.colors) < 2) return false;
  if (f.monocolored && bitCount(c.colors) !== 1) return false;
  if (f.chosenColor && c.colors !== chosenColor) return false;
  const cost = c.cost;
  if (f.minMv && (!cost || cost.mv < f.minMv)) return false;
  if (f.xCost && !(cost && /\{x\}/i.test(cost.text))) return false;
  return true;
}

/** The deck's spells with their weights: library one per copy, a commander twice. */
function spellsOf(deck: ManaDeck): Array<{ c: ManaCard; w: number; cmd: boolean }> {
  const spells: Array<{ c: ManaCard; w: number; cmd: boolean }> = [];
  for (const c of deck.commanders) if (c.cost) spells.push({ c, w: 2, cmd: true });
  for (const c of deck.library) if (c.cost && !c.landCard) spells.push({ c, w: 1, cmd: false });
  return spells;
}

/**
 * The creature type a player would name: the most common, a commander's on a
 * tie, from `among` when the land offers only a list.
 */
export function chosenTribeOf(deck: ManaDeck, among?: readonly string[]): string | null {
  const weight = new Map<string, number>();
  for (const { c, w } of spellsOf(deck)) {
    if (!(c.kinds & KIND_BITS.creature)) continue;
    for (const t of c.tribes)
      if (t !== '*' && (among?.includes(t) ?? true)) weight.set(t, (weight.get(t) ?? 0) + w);
  }
  let best: string | null = null;
  for (const [t, w] of weight) if (!best || w > (weight.get(best) as number)) best = t;
  return best;
}

/** The color a player would name: the one most spells are alone in. */
export function chosenColorOf(deck: ManaDeck): ManaMask {
  const spells = spellsOf(deck);
  const weightOf = (col: ManaMask): number =>
    spells.reduce((s, x) => s + (x.c.colors === col ? x.w : 0), 0);
  return COLORS.reduce((best, col) => (weightOf(col) > weightOf(best) ? col : best));
}

/**
 * The share of the deck's spells the restricted mana can pay for, 0 to 1:
 * library spells one per copy, each commander counted twice (it is always in
 * reach, as the engine's color demand counts it). A chosen type or color
 * takes the deck's best choice.
 *
 * Mana only for your commander is the exception: it pays for one card, but a
 * card the goldfish casts in every game, so it reads as usable in every game
 * the deck has a commander to cast (share 1), not as that card's 2 of N+2.
 * ponytail: it overstates the turns after the commander resolves, when the
 * mana has nothing left to pay for; count those turns per game if a deck
 * leans on commander-only mana.
 */
export function spendShare(r: SpendRestriction, deck: ManaDeck): number {
  if (r.filters.length === 0) return 0;
  if (r.filters.some((f) => f.commander) && deck.commanders.some((c) => c.cost)) return 1;
  const spells: Array<{ c: ManaCard; w: number; cmd: boolean }> = [];
  for (const c of deck.library) if (c.cost && !c.landCard) spells.push({ c, w: 1, cmd: false });
  for (const c of deck.commanders) if (c.cost) spells.push({ c, w: 2, cmd: true });
  const total = spells.reduce((s, x) => s + x.w, 0);
  if (total === 0) return 0;
  const tribes: Array<string | null> = [null];
  if (r.filters.some((f) => f.chosenType)) {
    const seen = new Set<string>();
    for (const { c } of spells)
      if (c.kinds & KIND_BITS.creature) for (const t of c.tribes) if (t !== '*') seen.add(t);
    tribes.push(...seen);
  }
  const colors = r.filters.some((f) => f.chosenColor) ? COLORS : [0];
  let best = 0;
  for (const t of tribes) {
    for (const col of colors) {
      let w = 0;
      for (const s of spells) if (r.filters.some((f) => matches(f, s.c, s.cmd, t, col))) w += s.w;
      best = Math.max(best, w / total);
    }
  }
  return best;
}

/**
 * The share of games a card's `spend` reading holds in this deck: the share
 * of spells its mana can pay for, times the share of cards that pay its cost
 * (another creature to tap: the deck's creatures, read like a restriction's
 * spells). A cost with no filters can't be paid: 0.
 */
export function sourceShare(spend: NonNullable<ManaCard['spend']>, deck: ManaDeck): number {
  const pays = spend.restriction ? spendShare(spend.restriction, deck) : 1;
  return spend.needs ? pays * spendShare(spend.needs, deck) : pays;
}

/**
 * How much of a card's ramp this deck can use: 1 for any card whose ramp
 * needs no restricted or costly mana, else that mana's share (`sourceShare`),
 * the same share the engine plays it at. For counting a card toward the ramp
 * role (the objective's roles term).
 */
export function rampShare(card: ManaCard, deck: ManaDeck): number {
  if (!card.spend || card.ramp || !card.spend.ramp) return 1;
  return sourceShare(card.spend, deck);
}

/** FNV-1a of a card name: the salt of its own per-game stream. */
function nameHash(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * The engine's per-game pick for restricted or costly mana. Each game such a
 * card reads as making that mana with probability equal to its share of the
 * deck (`sourceShare`), and as making none otherwise: the returned function
 * writes that reading into `cards` (the engine's card table, by id) and into
 * `commanders` (the engine's own copy, by seat), and returns the card ids it
 * wrote. The draw comes from a stream keyed by the game and the card's name,
 * never the game's shuffle stream, so a deck with none of this mana plays
 * exactly the games it always did and two decks a swap apart agree on every
 * other card.
 */
export function createSpendRoll(
  cards: ManaCard[],
  commanders: ManaCard[],
  deck: ManaDeck,
  seed: number,
  /** Restrictions are read card by card (`./restricted.ts`): only a cost's need is rolled. */
  perCard = false
): (game: number) => number[] {
  const shareOf = (spend: NonNullable<ManaCard['spend']>): number => {
    if (!perCard || !spend.restriction) return sourceShare(spend, deck);
    if (spendShare(spend.restriction, deck) === 0) return 0;
    return spend.needs ? spendShare(spend.needs, deck) : 1;
  };
  const rolled = (table: ManaCard[]) =>
    table.flatMap((c, id) =>
      c.spend
        ? [
            {
              table,
              id,
              base: c,
              usable: withSpendableMana(c),
              share: shareOf(c.spend),
              salt: nameHash(c.name),
            },
          ]
        : []
    );
  const fromCards = rolled(cards);
  const all = [...fromCards, ...rolled(commanders)];
  const ids = fromCards.map((r) => r.id);
  return (game) => {
    for (const r of all) {
      // A sure thing draws nothing: each card's stream is its own.
      const spendable =
        r.share >= 1 ||
        (r.share > 0 && mulberry32((gameSeed(seed, game) ^ r.salt) >>> 0)() < r.share);
      r.table[r.id] = spendable ? r.usable : r.base;
    }
    return ids;
  };
}

/** The card as it reads in a game where its restricted mana can be spent. */
export function withSpendableMana(card: ManaCard): ManaCard {
  const s = card.spend;
  if (!s) return card;
  return { ...card, land: s.land, ramp: s.ramp, ritual: s.ritual };
}
