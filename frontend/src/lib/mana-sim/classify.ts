/**
 * ScryfallCard → ManaCard: everything the simulator needs, read from Oracle
 * text once per card so the game loop never touches a string.
 *
 * Land entry is classified from the wording, not a tag, so a land printed last
 * week reads the same as a staple: shocks ("you may pay 2 life"), check lands,
 * fast and slow lands, tango lands, bond lands, snarls, the legendary-creature
 * condition, and plain taplands. An `unless` clause it does not know reads as
 * tapped. Fetch lands are recognized by a sacrifice-and-search ability with no
 * mana in its cost; they are cracked on entry for the best land still in the
 * library.
 *
 * Ramp is recognized the same way: a nonland permanent with a mana ability (a
 * rock, a dork), a land search that puts lands onto the battlefield (Cultivate,
 * Wood Elves, Sakura-Tribe Elder), or a one-shot Treasure maker.
 *
 * Mana with a spend restriction (Myr Reservoir, Ancient Ziggurat, Eldrazi
 * Temple's second {C}) reads as no mana in `land`/`ramp`/`ritual`, and so does
 * a nonland ability whose cost asks for more than a goldfish always has
 * (`costNeed`: Springleaf Drum's other creature, Cryptex's graveyard). `spend`
 * holds the reading with that mana, and the engine credits it by the share of
 * the deck that can spend and pay for it (`spend.ts`).
 */

import type { ScryfallCard } from '@/deck-builder/types';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { parseDraw } from './draw';
import type { SimCard } from './opening-hand-sim';
import { maskOf, parseManaCost } from './cost';
import { CHOSEN_OTHER_THAN, costMana, unconditionalMana } from './unconditional-mana';
import { deckPageLand, filterOf, readyFromHand, rockNeeds } from './land-conditions';
import { kindsOf, KIND_BITS, parseReducers, subtypesOf } from './reducers';
import {
  blankFilter,
  parseSpendRestriction,
  RESTRICTION,
  type SpendFilter,
  type SpendRestriction,
} from './spend';
import {
  ANY_COLOR,
  type LandEntry,
  type LandFace,
  type LandSearch,
  type ManaCard,
  type ManaChoice,
  type ManaCost,
  type ManaMask,
  type RampEffect,
} from './types';

const BOUNCE = /return (?:a land|an untapped \w+) you control to its owner's hand/;
/** The Visions bounce lands: only an untapped land of one type will do. */
const BOUNCE_TYPE = /return an untapped (\w+) you control to its owner's hand/;
/** Thran Portal and Multiversal Passage: a basic land type named as they enter. */
const NAMES_A_TYPE = /\bthis land is the chosen type\b/;

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
};

const TYPE_WORDS: ReadonlyArray<[string, ManaMask]> = [
  ['plains', 1],
  ['island', 2],
  ['swamp', 4],
  ['mountain', 8],
  ['forest', 16],
];

const COLOR_WORDS: Record<string, ManaMask> = { white: 1, blue: 2, black: 4, red: 8, green: 16 };

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function countWord(word: string | undefined): number {
  if (!word) return 1;
  if (/^\d+$/.test(word)) return Number(word);
  return NUMBER_WORDS[word] ?? 0;
}

/** Basic land types named in a phrase, as color bits. */
function typesIn(phrase: string): ManaMask {
  let m = 0;
  for (const [word, bit] of TYPE_WORDS) if (new RegExp(`\\b${word}\\b`).test(phrase)) m |= bit;
  return m;
}

/** Oracle text lowered, quoted grants removed ("Creatures you control have "{T}: Add …"") and reminder parentheses opened. */
function normalise(text: string | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/"[^"]*"/g, '')
    .replace(/[()]/g, ' ');
}

/** "this land", "this artifact", "it" or the card's own name: the self subject of an entry clause. */
function selfSubject(names: readonly string[]): string {
  const own = names.filter(Boolean).map((n) => escapeRegExp(n.toLowerCase()));
  return `(?:this land|this artifact|this creature|this permanent|it|${own.join('|')})`;
}

interface ManaClause {
  /** Mana produced per activation, net of generic mana in the cost. */
  net: number;
  /** Per-unit masks when the clause names each mana ({C}{C}, {G}{U}); empty = one choice-of unit. */
  symbols: ManaMask[];
  /** Units of "any color" (Gilded Lotus's three). */
  anyCount: number;
  oneShot: boolean;
  /** What the cost asks for beyond what a goldfish always has (`costNeed`). */
  need: CostNeed;
  /** "Activate only if …" something no reader tracks (Fanatic of Rhonas's ferocious). */
  conditional: boolean;
}

/**
 * What a mana ability's cost asks for beyond mana, {T}, a sacrifice, life and
 * the card itself. Main's reading is kept for anything a goldfish can always
 * pay; only a resource it can't count on changes the card.
 * - `'free'`: read as it always was. Milling a card, exerting or exiling the
 *   card itself, removing the card's own counters (Channeler Initiate, the
 *   Mana Batteries), tapping any untapped permanent (a land always is: Gene
 *   Pollinator), and any wording not listed below.
 * - filters: another untapped permanent of that kind to tap (Springleaf
 *   Drum's creature, Citanul Stalwart's artifact or creature), credited by
 *   the deck's share of such cards, the way restricted mana is (`spend.ts`).
 * - `'never'`: what an early goldfish turn doesn't have or can't spare: cards
 *   in the graveyard (collect evidence, forage, exiling from the graveyard),
 *   a discard, counters the card doesn't put on itself. No mana.
 */
type CostNeed = 'free' | 'never' | SpendFilter[];

const TAP_KINDS: Record<string, number> = {
  creature: KIND_BITS.creature,
  artifact: KIND_BITS.artifact,
};

/** `cost` is one mana ability's cost; `self` matches the card's name for itself (`selfSubject`). */
function costNeed(cost: string, self: string): CostNeed {
  const parts = cost
    .replace(/\{[^}]*\}/g, '')
    .replace(/sacrifice [^,]*/g, '')
    .replace(/pay \w+ life/g, '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const ownCounters = new RegExp(` from ${self}$`);
  let need: CostNeed = 'free';
  for (const part of parts) {
    const tap = /^tap an(?:other)? untapped (.+?) you control$/.exec(part);
    const kinds = tap ? tap[1].split(' or ').map((w) => TAP_KINDS[w]) : [];
    if (kinds.length > 0 && kinds.every(Boolean)) {
      if (need === 'free') need = [];
      if (need !== 'never') need.push(...kinds.map((k) => ({ ...blankFilter(), kinds: k })));
    } else if (
      /^(?:collect evidence|forage|discard)\b|^exile .* from your graveyard$/.test(part) ||
      (/^remove .* counters? from /.test(part) && !ownCounters.test(part))
    ) {
      need = 'never';
    }
  }
  return need;
}

/**
 * The mana abilities of a normalized text that cost {T} and no colored mana.
 * `self` matches the card's own name in its costs.
 */
function manaClauses(text: string, self = selfSubject([])): ManaClause[] {
  const out: ManaClause[] = [];
  for (const line of text.split('\n')) {
    const conditional = line.includes('activate only if') && rockNeeds(line) === 0;
    for (const [, written, effect] of line.matchAll(/([^:.]*):\s*adds?\s([^.]*)/g)) {
      // An ability word or flavor word before the cost ("Metalcraft — {T}")
      // labels the ability; it is not part of the cost.
      const cost = written.replace(/^[^{]*—\s*/, '');
      if (!cost.includes('{t}')) continue;
      const generic = costMana(cost);
      if (generic < 0) continue;
      const oneShot = /sacrifice/.test(cost);
      const need = costNeed(cost, self);
      const any = effect.match(
        /(\w+) mana (?:of any (?:one )?colou?r|in any combination of colou?rs|of the chosen colou?r)/
      );
      if (any) {
        const k = countWord(any[1]);
        out.push({ net: k - generic, symbols: [], anyCount: k, oneShot, need, conditional });
        continue;
      }
      const syms = [...effect.split(' for each')[0].matchAll(/\{([wubrgc])\}/g)].map(([, s]) =>
        maskOf([s])
      );
      if (syms.length === 0) continue;
      // A filter ("{W/U}, {T}: Add {W}{W}, {W}{U}, or {U}{U}") is
      // skipped as needing colored mana, so a filter land reads as its {T}
      // colors: a dual. Model the filter step if a filter-heavy deck misreads.
      const choice = /\bor\b|,/.test(effect);
      const k = choice ? 1 : syms.length;
      out.push({
        net: k - generic,
        symbols: choice ? [] : syms,
        anyCount: 0,
        oneShot,
        need,
        conditional,
      });
    }
  }
  return out;
}

/**
 * Units a producer makes per activation. `produced` is the single-unit mask.
 * A repeatable ability wins over a sacrifice one (Crystal Vein taps for one
 * {C}; its sacrifice-for-two is not its steady output).
 */
function unitsFrom(clauses: readonly ManaClause[], produced: ManaMask): ManaMask[] {
  let best: ManaClause | null = null;
  for (const c of clauses) {
    if (c.net <= 0) continue;
    if (!best || (best.oneShot && !c.oneShot) || (best.oneShot === c.oneShot && c.net > best.net))
      best = c;
  }
  if (!best) return produced ? [produced] : [];
  if (best.net > 1) {
    // "three mana of any one color" becomes three independent
    // any-colour units, so Gilded Lotus can pay {W}{U}{B}. Tie the units to one
    // color if a deck leans on such a rock for fixing.
    if (best.anyCount > 0) return new Array<ManaMask>(best.net).fill(ANY_COLOR);
    // A {1},{T} rock nets fewer units than it names; keep the named colors.
    return best.symbols.slice(0, best.net);
  }
  return [produced || best.symbols.reduce((m, s) => m | s, 0) || ANY_COLOR];
}

/** A choose-on-entry production (Thriving lands, Coldsteel Heart), or null. */
function choiceIn(text: string, identity: ManaMask): ManaChoice | null {
  const other = text.match(CHOSEN_OTHER_THAN);
  if (other) {
    const fixed = COLOR_WORDS[other[1]];
    return { fixed, options: (identity || ANY_COLOR) & ~fixed };
  }
  if (/choose a colou?r\b/.test(text) && /chosen colou?r/.test(text)) {
    return { fixed: 0, options: identity || ANY_COLOR };
  }
  return null;
}

/** Parse a "search your library … put … onto the battlefield" ability, or null. */
export function parseLandSearch(ability: string): LandSearch | null {
  const m = ability.match(
    /search your library for (up to )?(\w+) (.*?) cards?\b(.*?)put (it|them|that card|those cards|one of them|one) onto the battlefield( tapped)?( and the other into your hand)?/
  );
  if (!m) return null;
  const [, , amountWord, phrase, , put, tapped, other] = m;
  if (!/\bland\b/.test(phrase) && typesIn(phrase) === 0) return null;
  const amount = countWord(amountWord);
  const count = put === 'them' || put === 'those cards' ? amount : 1;
  const types = typesIn(phrase);
  const untap = ability.match(/if you control (\w+) or more lands, untap that land/);
  return {
    basicOnly: /\bbasic\b/.test(phrase),
    types: types || ANY_COLOR,
    count,
    toHand: other ? Math.max(0, amount - count) : 0,
    tapped: Boolean(tapped),
    untapAtLands: untap ? countWord(untap[1]) : 0,
  };
}

/** Classify how a land face enters from its normalized text. */
export function parseLandEntry(text: string, names: readonly string[]): LandEntry {
  const self = selfSubject(names);
  if (
    new RegExp(
      `you may pay \\d+ life\\. if you don't, ${self} enters (?:the battlefield )?tapped`
    ).test(text)
  ) {
    return { kind: 'shock' };
  }
  const reveal = text.match(
    new RegExp(
      `you may reveal an? (\\w+) or (\\w+) card from your hand\\. if you don't, ${self} enters`
    )
  );
  const revealTypes = reveal ? typesIn(`${reveal[1]} ${reveal[2]}`) : 0;
  if (revealTypes) return { kind: 'reveal', types: revealTypes };
  // Any other "…. If you don't, it enters tapped" (a tribal reveal land).
  if (new RegExp(`if you don't, ${self} enters (?:the battlefield )?tapped`).test(text)) {
    return { kind: 'conditional' };
  }
  const unless = text.match(
    new RegExp(`${self} enters (?:the battlefield )?tapped unless ([^.]*)`)
  );
  if (unless) {
    const cond = unless[1];
    if (/^you control an? \w+(?: or an? \w+)?$/.test(cond) && typesIn(cond)) {
      return { kind: 'check', types: typesIn(cond) };
    }
    if (/you control two or fewer other lands/.test(cond)) return { kind: 'fast' };
    if (/you control two or more other lands/.test(cond)) return { kind: 'slow' };
    const basics = cond.match(/you control (\w+) or more basic lands/);
    if (basics) return { kind: 'basics', count: countWord(basics[1]) };
    if (/you have two or more opponents/.test(cond)) return { kind: 'bond' };
    if (/you control a legendary creature/.test(cond)) return { kind: 'legendary' };
    return { kind: 'conditional' };
  }
  if (new RegExp(`${self} enters (?:the battlefield )?tapped`).test(text))
    return { kind: 'tapped' };
  return { kind: 'untapped' };
}

interface Face {
  name: string;
  typeLine: string;
  text: string;
  cost: string | undefined;
}

function facesOf(card: ScryfallCard): Face[] {
  if (card.card_faces && card.card_faces.length > 0) {
    return card.card_faces.map((f) => ({
      name: f.name,
      typeLine: f.type_line ?? '',
      text: f.oracle_text ?? '',
      cost: f.mana_cost,
    }));
  }
  return [
    {
      name: card.name,
      typeLine: card.type_line ?? '',
      text: card.oracle_text ?? '',
      cost: card.mana_cost,
    },
  ];
}

const isLandType = (typeLine: string): boolean => /\bland\b/i.test(typeLine.split('—')[0]);

function landFaceOf(
  card: ScryfallCard,
  face: Face,
  identity: ManaMask,
  pathway: Face | null,
  deckPage: boolean
): LandFace {
  const text = normalise(face.text);
  // A legend's text calls it by its short name ("Boseiju enters tapped.").
  const names = [face.name, card.name, face.name.split(',')[0]];
  const identitySet = new Set(['W', 'U', 'B', 'R', 'G'].filter((_, i) => identity & (1 << i)));
  // The deck page counts restricted mana card by card, so its full reading keeps
  // it: left in, the restriction drops the ability, and Unclaimed Territory
  // reads as colorless to every spell.
  const rules = deckPage ? face.text.replace(new RegExp(RESTRICTION, 'gi'), '') : face.text;
  const free = unconditionalMana(rules);
  const produced = maskOf(
    producedManaColors(
      {
        ...card,
        oracle_text: free ? free.text : rules,
        type_line: face.typeLine,
        ...(free?.colours ? { produced_mana: free.colours } : {}),
      },
      identitySet
    )
  );
  const typeLine = face.typeLine.toLowerCase();
  const fetchAbility = text
    .split('\n')
    .find(
      (l) => /sacrifice[^:]*:\s*search your library/.test(l) && costMana(l.split(':')[0]) === 0
    );
  // A fetch whose activation costs mana (a Panorama's {1}, Myriad
  // Landscape's {2}) is not a fetch here, only its own {T} mana. Model the
  // paid crack (tapped land next turn, mana spent) if a deck runs several.
  const fetch = fetchAbility ? parseLandSearch(fetchAbility) : null;
  const minLands = text.match(/activate only if you control (\w+) or more lands/);
  let choice = choiceIn(text, identity);
  if (pathway) {
    const other = maskOf(
      producedManaColors(
        { ...card, oracle_text: pathway.text, type_line: pathway.typeLine },
        identitySet
      )
    );
    const own = maskOf([...text.matchAll(/add \{([wubrgc])\}/g)].map(([, s]) => s));
    choice = { fixed: 0, options: own | other };
  }
  // The deck page reads the mana of the type named (the deck generator: none).
  // ponytail: the land has no type here, so it turns on no check land.
  if (deckPage && NAMES_A_TYPE.test(text)) choice = { fixed: 0, options: identity || ANY_COLOR };
  const units = fetch
    ? []
    : choice
      ? [choice.fixed | choice.options]
      : unitsFrom(manaClauses(text), produced);
  return {
    ...(deckPage && /\bartifact\b/.test(typeLine) ? { artifact: true } : {}),
    units,
    entry: parseLandEntry(text, names),
    types: typesIn(typeLine.split('—')[1] ?? ''),
    basic: /\bbasic\b/.test(typeLine),
    fetch,
    // The deck page also reads "an untapped Island you control" (Coral Atoll).
    // ponytail: a land that sacrifices lands to enter (Lotus Field, Lake of
    // the Dead) gives its mana without the sacrifice. Model it if a deck
    // leans on one.
    bounce: (deckPage ? BOUNCE : /return a land you control to its owner's hand/).test(text),
    ...(deckPage ? { returns: typesIn(BOUNCE_TYPE.exec(text)?.[1] ?? '') } : {}),
    minLands: minLands ? countWord(minLands[1]) : 0,
    choice,
  };
}

/** The card naming itself: "this artifact", its name, a legend's short name ("Rasputin"). */
const ownName = (card: ScryfallCard, face: Face): string =>
  selfSubject([face.name, card.name, card.name.split(',')[0]]);

/**
 * What the face's mana abilities need beyond a goldfish's reach (`costNeed`),
 * joined: null when none needs anything, no filters when one can't be paid.
 */
function needsOf(card: ScryfallCard, face: Face): SpendRestriction | null {
  let filters: SpendFilter[] | null = null;
  for (const c of manaClauses(normalise(face.text), ownName(card, face))) {
    if (c.need === 'free') continue;
    if (c.need === 'never') return { filters: [] };
    (filters ??= []).push(...c.need);
  }
  return filters ? { filters } : null;
}

/** The ramp a nonland face provides when cast, or null. */
function rampOf(
  card: ScryfallCard,
  face: Face,
  identity: ManaMask,
  withNeeds: boolean,
  deckPage: boolean
): RampEffect | null {
  // The deck page reads "any type that a land you control could produce"
  // (Incubation Druid) as a color, which the wording below doesn't match.
  const text = deckPage
    ? normalise(face.text).replace('mana of any type', 'mana of any color')
    : normalise(face.text);
  const typeLine = face.typeLine.toLowerCase();
  const spell = /\b(instant|sorcery)\b/.test(typeLine);
  const self = selfSubject([face.name, card.name]);
  const etb = new RegExp(`^when ${self} enters`);

  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line.includes('search your library') || /if an opponent/.test(line)) continue;
    const activated = line.match(/^([^:]*):/);
    const eligible =
      spell || etb.test(line) || (activated !== null && costMana(activated[1]) === 0);
    if (!eligible) continue;
    const search = parseLandSearch(line);
    if (search) {
      return {
        kind: 'search',
        search,
        sacrificeLand: /as an additional cost to cast this spell, sacrifice a land/.test(text),
      };
    }
  }

  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!(spell || etb.test(line))) continue;
    const treasure = line.match(/create (a|an|one|two|three|four|five|six|seven) treasure tokens?/);
    if (treasure) return { kind: 'treasure', count: countWord(treasure[1]) };
  }

  if (spell) return null;
  // A Signet is one unit of its two colors (its {1} filter is not modeled),
  // slightly generous. Restricted mana ("Spend this mana only to cast…") is
  // read by `classifyManaCard`, which reads the card with and without it, and
  // so is an ability whose cost asks for more than a goldfish always has
  // (`costNeed`): `withNeeds` false leaves those abilities out.
  // ponytail: a cost's resource is a share or nothing, never tracked. Tapping
  // another creature is credited by the deck's creature share (a creature in
  // play, not one in the deck, is what pays it); a graveyard, a discard or
  // someone else's counters read as unpayable, though a late game pays them.
  // Model the board and graveyard per turn if a deck leans on such a rock.
  let clauses = manaClauses(text, ownName(card, face)).filter(
    (c) => withNeeds || c.need === 'free'
  );
  // The deck page leaves a bigger ability that waits for something it can't see
  // (Fanatic of Rhonas, Whisperer of the Wilds), when the card has another.
  // ponytail: one that has no other (Mox Opal without metalcraft) still counts
  // in full once cast. Track the artifacts in play if a deck leans on it.
  if (deckPage && clauses.some((c) => !c.conditional))
    clauses = clauses.filter((c) => !c.conditional);
  if (!clauses.some((c) => c.net > 0)) return null;
  const identitySet = new Set(['W', 'U', 'B', 'R', 'G'].filter((_, i) => identity & (1 << i)));
  const produced = maskOf(producedManaColors({ ...card, oracle_text: face.text }, identitySet));
  const choice = choiceIn(text, identity);
  const units = choice ? [choice.fixed | choice.options] : unitsFrom(clauses, produced);
  const creature = /\bcreature\b/.test(typeLine) && !(card.keywords ?? []).includes('Haste');
  const entersTapped = new RegExp(`${self} enters (?:the battlefield )?tapped`).test(text);
  return {
    kind: 'source',
    units,
    delay: creature || entersTapped ? 1 : 0,
    oneShot:
      /doesn't untap during your untap step/.test(text) ||
      clauses.every((c) => c.net <= 0 || c.oneShot),
    choice,
  };
}

/**
 * The mana an instant or sorcery adds once, outright: Dark Ritual's {B}{B}{B}.
 * Null unless it adds more than it costs. Not read: an amount that depends on
 * the board ("add {R} for each Goblin"), a choice, a mode (Jeska's Will), or a
 * spell that adds as a side effect (Manamorphose nets nothing).
 */
function ritualOf(face: Face, cost: ManaCost | null): ManaMask[] | null {
  if (!cost || !/\b(instant|sorcery)\b/.test(face.typeLine.toLowerCase())) return null;
  for (const line of normalise(face.text).split('\n')) {
    const m = line.trim().match(/^add ((?:\{[wubrgc]\})+)(?:[.,]|$)/);
    if (!m) continue;
    const units = [...m[1].matchAll(/\{([wubrgc])\}/g)].map(([, sym]) => maskOf([sym]));
    return units.length > cost.units ? units : null;
  }
  return null;
}

export interface ClassifyOptions {
  /**
   * The app's deck role, for the keep rule. Pass the tagger's `getCardRole` to
   * make keep decisions match the deck view exactly; by default a card reads
   * as `ramp` when this classifier found ramp in its text.
   */
  roleOf?: (name: string) => SimCard['role'];
  /**
   * The deck page's land readings (the deck generator leaves them off): a
   * Verge or Tainted land's colors need their land type, Den of the Bugbear's
   * cycle enters untapped early, and Gaea's Cradle needs a creature.
   */
  deckPage?: boolean;
}

interface ManaReading {
  land: LandFace | null;
  mdfc: boolean;
  ramp: RampEffect | null;
  ritual: ManaMask[] | null;
}

/**
 * The deck page's reading of a rock: what it needs first (Mox Amber), the mana
 * it filters (a Signet), and whether it costs nothing and so is a source from the hand (Mox Opal is not).
 */
function gatedRamp(
  ramp: RampEffect | null,
  face: Face,
  cost: ManaCost | null,
  identity: ManaMask,
  deckPage: boolean
): RampEffect | null {
  if (!deckPage || ramp?.kind !== 'source') return ramp;
  const filter = filterOf(normalise(face.text), identity);
  const text = normalise(face.text);
  const needs = rockNeeds(text);
  const fromHand = cost?.units === 0 && ramp.delay === 0 && readyFromHand(text);
  return {
    ...ramp,
    ...(needs ? { needs } : {}),
    ...(filter ? { filter } : {}),
    ...(fromHand ? { fromHand } : {}),
  };
}

/** The mana a card makes: its land face, its ramp when cast, its ritual. */
function manaOf(
  card: ScryfallCard,
  identity: ManaMask,
  cost: ManaCost | null,
  withNeeds: boolean,
  deckPage: boolean
): ManaReading {
  const [front, back] = facesOf(card);
  const landCard = isLandType(front.typeLine);
  const mdfc =
    card.layout === 'modal_dfc' && !landCard && back !== undefined && isLandType(back.typeLine);
  const pathway =
    card.layout === 'modal_dfc' && landCard && back !== undefined && isLandType(back.typeLine)
      ? back
      : null;
  const landFace = landCard ? front : mdfc ? back : null;
  const land = landFace ? landFaceOf(card, landFace, identity, pathway, deckPage) : null;
  return {
    land:
      land && deckPage
        ? deckPageLand(
            land,
            normalise((landFace as Face).text),
            selfSubject([(landFace as Face).name, card.name]),
            identity
          )
        : land,
    mdfc,
    ramp: landCard
      ? null
      : gatedRamp(
          rampOf(card, front, identity, withNeeds, deckPage),
          front,
          cost,
          identity,
          deckPage
        ),
    ritual: landCard ? null : ritualOf(front, cost),
  };
}

/** "Choose Elemental, Elf, …, or Treefolk": the only types the land can name. */
function typeListOf(text: string): string[] | null {
  const m = /choose ((?:[a-z]+, )+or [a-z]+)\./i.exec(text);
  return m ? m[1].toLowerCase().replace('or ', '').split(', ') : null;
}

const isRestrictedLine = (line: string): boolean => RESTRICTION.test(normalise(line));

/** The spend restriction on any of the card's mana, every restricted ability's spells united; null when none. */
function spendRestrictionOf(faces: readonly Face[], deckPage: boolean): SpendRestriction | null {
  let out: SpendFilter[] | null = null;
  for (const face of faces) {
    for (const line of face.text.split('\n')) {
      if (!isRestrictedLine(line)) continue;
      const r = parseSpendRestriction(normalise(line), deckPage);
      if (!r) continue;
      const among = deckPage ? typeListOf(face.text) : null;
      (out ??= []).push(...r.filters.map((f) => (among && f.chosenType ? { ...f, among } : f)));
    }
  }
  return out ? { filters: out } : null;
}

/**
 * The card with every ability whose mana is restricted taken out. Scryfall's
 * `produced_mana` lists the restricted mana too (Ancient Ziggurat's five
 * colors), so it is re-read from the abilities left: their symbols, or the
 * printed list when one of them still makes a color of choice.
 */
function withoutRestrictedMana(card: ScryfallCard): ScryfallCard {
  const strip = (text: string | undefined): string | undefined =>
    text === undefined
      ? undefined
      : text
          .split('\n')
          .filter((l) => !isRestrictedLine(l))
          .join('\n');
  const faces = card.card_faces?.map((f) => ({ ...f, oracle_text: strip(f.oracle_text) }));
  const left = normalise(
    [strip(card.oracle_text), ...(faces ?? []).map((f) => f.oracle_text)].join('\n')
  );
  const symbols = new Set<string>();
  let choice = false;
  for (const [, effect] of left.matchAll(/\badds?\s([^.]*)/g)) {
    for (const [, s] of effect.matchAll(/\{([wubrgc])\}/g)) symbols.add(s.toUpperCase());
    if (/\bany\b|chosen colou?r|colou?r identity|could produce/.test(effect)) choice = true;
  }
  return {
    ...card,
    oracle_text: strip(card.oracle_text),
    ...(faces ? { card_faces: faces } : {}),
    ...(card.produced_mana ? { produced_mana: choice ? card.produced_mana : [...symbols] } : {}),
  };
}

/**
 * Reduce a card to what the simulator reads. `identity` (a mask) clamps
 * commander-identity fixers (Command Tower, Arcane Signet) and sets the
 * options of choose-a-colour producers.
 */
export function classifyManaCard(
  card: ScryfallCard,
  identity: ManaMask,
  opts: ClassifyOptions = {}
): ManaCard {
  const faces = facesOf(card);
  const front = faces[0];
  const landCard = isLandType(front.typeLine);
  const cost = landCard ? null : parseManaCost(front.cost);
  // The full reading, restricted mana and costly abilities included: what the
  // card makes in a deck that can spend and pay for all of it, and what its
  // role label reads.
  const deckPage = opts.deckPage ?? false;
  const full = manaOf(card, identity, cost, true, deckPage);
  const typeForKeep = (card.type_line ?? front.typeLine).toLowerCase();
  const role = opts.roleOf ? opts.roleOf(card.name) : full.ramp ? 'ramp' : null;
  // Restricted mana and abilities whose cost needs more than a goldfish has
  // read as no mana; `spend` carries the full reading for the engine to use
  // in the share of games the deck can spend and pay for it.
  const restriction = spendRestrictionOf(faces, deckPage);
  const needs = landCard ? null : needsOf(card, front);
  let mana = full;
  let spend: ManaCard['spend'];
  if (restriction || needs) {
    const stripped = restriction ? withoutRestrictedMana(card) : card;
    const base = manaOf(stripped, identity, cost, false, deckPage);
    if (JSON.stringify(base) !== JSON.stringify(full)) {
      mana = base;
      spend = {
        restriction,
        ...(needs ? { needs } : {}),
        land: full.land,
        ramp: full.ramp,
        ritual: full.ritual,
      };
    }
  }
  return {
    name: card.name,
    landCard,
    land: mana.land,
    mdfc: mana.mdfc,
    cost,
    ramp: mana.ramp,
    ritual: mana.ritual,
    ...(spend ? { spend } : {}),
    draw: landCard ? null : parseDraw(front),
    kinds: kindsOf(front.typeLine),
    colors: maskOf(card.colors ?? card.card_faces?.[0]?.colors ?? []),
    tribes: subtypesOf(front.typeLine).concat(
      (card.keywords ?? []).includes('Changeling') ? ['*'] : []
    ),
    reducers: landCard ? [] : parseReducers(front.text, front.typeLine),
    legendaryCreature:
      /\blegendary\b/i.test(front.typeLine) && /\bcreature\b/i.test(front.typeLine),
    legendary: /\blegendary\b/i.test(front.typeLine),
    ...((card.keywords ?? []).includes('Devoid') ? { devoid: true } : {}),
    sim: {
      // Mirrors hand-classify's isLand/cardCmc so the keep rule sees the
      // same hand the deck view's test-hand panel does.
      isLand: typeForKeep.includes('land'),
      cmc: card.cmc ?? 0,
      role,
      colors: card.color_identity ?? [],
    },
  };
}
