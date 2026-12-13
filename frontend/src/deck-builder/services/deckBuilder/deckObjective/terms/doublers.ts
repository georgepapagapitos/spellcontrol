/**
 * Trigger doublers (E1139): "that ability triggers an additional time". A
 * doubler is worth the triggers it doubles, so it is fed by the deck's own
 * triggered abilities, read off the card facts' trigger tuples. Two wordings:
 *
 *   - event: "If a creature attacking causes a triggered ability of a
 *     permanent you control to trigger, …" (Isshin, Panharmonicon, Teysa
 *     Karlov). Fed by triggers of that event (attacks, combat damage, enters,
 *     dies, leaves) whose object is in scope: a land-entering doubler is not
 *     fed by a creature's enters trigger.
 *   - source: "If a triggered ability of a Ninja creature you control
 *     triggers, …" (Splinter, Delney, Roaming Throne). Fed by every trigger of
 *     the cards in scope: a creature type (multiword types included), the
 *     deck's chosen tribe (tribal.ts, only past TRIBE_FLOOR), legendary,
 *     colorless, a power bound, a permanent type.
 *
 * A wording neither reads (drawing, casting, damage dealt to a creature, a
 * condition such as "while you control six or more", a granted ability) is
 * not a doubler here and scores 0: never a guess.
 *
 *   supply(d) = Σ other cards with a matching front-face trigger (whose
 *               controller is not an opponent): 1 if it repeats, 0.5 for a
 *               one-shot (a self enters or dies trigger); the commander's
 *               counts COMMANDER_TRIGGER times
 *   in the 99 = DOUBLER_SCALE × softSat(supply − DOUBLER_FLOOR, DOUBLER_HALF)
 *   commander = COMMANDER_DOUBLER_SCALE × softSat(supply − DOUBLER_FLOOR,
 *               COMMANDER_DOUBLER_HALF), shared among the cards it doubles
 *
 * Doublers of one event and scope share a ladder: the k-th is worth
 * DOUBLER_LADDER^k of its value, and a commander doubler is always the first.
 * The sentence a doubler is read from is not also an 'etb' payoff or a
 * creature-type payoff (the blink and tribal readings of the same words), and
 * a chosen-type doubler is not a type chooser: what it does with the choice
 * is double triggers and, for Roaming Throne, be a member of the tribe.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { CardFacts, Resource, TriggerEvent } from '@/deck-builder/services/cardFacts';
import { extractCardFacts } from '@/deck-builder/services/cardFacts/extract';
import { resolveCreatureType } from '@/deck-builder/services/synergy/text';
import type { CardNote, ObjectiveDeck } from '../types';
import { frontTypeLine, isBasicLand, toFactsInput } from '../context';
import { softSat } from './shared';
import { creatureTypes, isTribeMember, readTribes } from './tribal';

/** Matching triggers a deck holds of a doubler's kind without trying: below this a doubler is unfed. */
export const DOUBLER_FLOOR = 4;
/** Supply above the floor at which a doubler in the 99 is half fed. */
export const DOUBLER_HALF = 8;
export const DOUBLER_SCALE = 0.5;
/** A doubler commander: always on the table, so its scale and half-point are larger. */
export const COMMANDER_DOUBLER_HALF = 12;
export const COMMANDER_DOUBLER_SCALE = 2;
/** The k-th doubler of one event and scope counts DOUBLER_LADDER^k. */
export const DOUBLER_LADDER = 0.5;
/** A one-shot trigger (a self enters or dies trigger) feeds this much. */
export const ONE_SHOT = 0.5;
/** The commander's own matching trigger counts this many times. */
export const COMMANDER_TRIGGER = 2;

/** One kind of object a doubler names: every word must hold ("legendary creature"). */
interface Alt {
  words: string[];
  /** Creature types, resolved ("Ninja", "Time Lord"). */
  types: string[];
  maxPower?: number;
}

export interface Doubler {
  /** "creature attack triggers", "triggers of each Ninja creature": what the notes say it doubles. */
  label: string;
  /** Doublers with one key share a ladder. */
  key: string;
  form: 'event' | 'source';
  events: readonly TriggerEvent[];
  alts: readonly Alt[];
  /** "Of the chosen type": the deck's chosen tribe (tribal.ts). */
  chosen: boolean;
}

interface CardDoubler {
  doubler: Doubler;
  /** Payoff resources only the doubler's own sentence carried. */
  drop: ReadonlySet<Resource>;
}

const EVENT_FORM =
  /\bif (an? [^.]+?) causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time\./i;
const SOURCE_FORM =
  /\bif a triggered ability of ([^.,]+?) triggers, (?:that ability|it) triggers an additional time\./i;
const EVENT_VERB =
  /^(.+?)(?: you control)? (attacking|dying|entering(?: the battlefield)?|entering or leaving the battlefield|dealing combat damage to a player)$/;
const EVENTS: Record<string, readonly TriggerEvent[]> = {
  attacking: ['attacks'],
  dying: ['dies'],
  entering: ['enters'],
  'entering the battlefield': ['enters'],
  'entering or leaving the battlefield': ['enters', 'leaves', 'dies'],
  'dealing combat damage to a player': ['combat-damage'],
};
const EVENT_LABEL: Record<string, string> = {
  attacks: 'attack',
  dies: 'dies',
  enters: 'enters',
  'combat-damage': 'combat damage',
};
const WORDS = new Set([
  'creature',
  'artifact',
  'enchantment',
  'land',
  'permanent',
  'legendary',
  'colorless',
  'spell',
]);
// What a trigger tuple's object noun can be, per scope word (cardFacts parse:
// 'other' is a subject with no type noun, "another Goblin": a creature).
const NOUNS: Record<string, ReadonlySet<string>> = {
  creature: new Set(['creature', 'token', 'equipped', 'other', 'permanent']),
  artifact: new Set(['artifact', 'equipment', 'token', 'permanent']),
  enchantment: new Set(['enchantment', 'permanent']),
  land: new Set(['land', 'permanent']),
  permanent: new Set([
    'creature',
    'token',
    'equipped',
    'other',
    'permanent',
    'artifact',
    'equipment',
    'enchantment',
    'land',
    'planeswalker',
  ]),
};

/** "legendary permanent" → its words and types; undefined when a word is not one this reads. */
function altOf(phrase: string, maxPower: number | undefined): Alt | undefined {
  const p = phrase
    .trim()
    .replace(/^(?:an?|another) /, '')
    .replace(/ you control\b/, '');
  const words: string[] = [];
  const types: string[] = [];
  const parts = p.split(/\s+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const pair = i + 1 < parts.length ? resolveCreatureType(`${parts[i]} ${parts[i + 1]}`) : null;
    if (pair) {
      types.push(pair);
      i++;
    } else if (WORDS.has(parts[i])) words.push(parts[i]);
    else {
      const one = resolveCreatureType(parts[i]);
      if (!one) return undefined;
      types.push(one);
    }
  }
  if (!words.length && !types.length) return undefined;
  return { words, types, ...(maxPower !== undefined ? { maxPower } : {}) };
}

function altsOf(subject: string): Alt[] | undefined {
  // "with power 2 or less" bounds the whole subject, and holds an "or".
  const power = / with power (\d+) or less\b/.exec(subject);
  const maxPower = power ? Number(power[1]) : undefined;
  const rest = power ? subject.replace(power[0], '') : subject;
  const alts = rest.split(/ or /).map((a) => altOf(a, maxPower));
  return alts.every((a): a is Alt => !!a) ? alts : undefined;
}

const altLabel = (a: Alt) => {
  const isNoun = (w: string) => w === 'creature' || w === 'permanent' || w === 'spell';
  const words = [...a.words.filter((w) => !isNoun(w)), ...a.types, ...a.words.filter(isNoun)].join(
    ' '
  );
  return words + (a.maxPower !== undefined ? ` with power ${a.maxPower} or less` : '');
};

/** The doubler sentence on a front face, read; null when the card has none this reads. */
export function parseDoubler(text: string): { doubler: Doubler; sentence: string } | null {
  const lower = text.toLowerCase();
  const ev = EVENT_FORM.exec(lower);
  if (ev) {
    const m = EVENT_VERB.exec(ev[1]);
    if (!m) return null;
    const alts = altsOf(m[1]);
    if (!alts) return null;
    const events = EVENTS[m[2]];
    const scope = alts.map(altLabel).join(' or ');
    const what =
      events.length > 1 ? 'enters or leaves' : (EVENT_LABEL[events[0]] ?? String(events[0]));
    return {
      doubler: {
        label: `${scope} ${what} triggers`,
        key: `event:${events.join('+')}:${scope}`,
        form: 'event',
        events,
        alts,
        chosen: false,
      },
      sentence: text.slice(ev.index, ev.index + ev[0].length),
    };
  }
  const src = SOURCE_FORM.exec(lower);
  if (src) {
    const chosen = / of the chosen type\b/.test(src[1]);
    const alts = altsOf(src[1].replace(/ of the chosen type\b/, ''));
    if (!alts) return null;
    const scope = alts.map(altLabel).join(' or ');
    return {
      doubler: {
        label: `triggers of each ${chosen ? `${scope} of the chosen type` : scope}`,
        key: `source:${chosen ? 'chosen:' : ''}${scope}`,
        form: 'source',
        events: [],
        alts,
        chosen,
      },
      sentence: text.slice(src.index, src.index + src[0].length),
    };
  }
  return null;
}

const frontText = (card: ScryfallCard) =>
  card.card_faces?.[0]?.oracle_text ?? card.oracle_text ?? '';

// A card's text never changes: its doubler reading is made once per card object.
const doublerInfo = new WeakMap<ScryfallCard, CardDoubler | null>();
const KEPT_ONLY_BY_THE_SENTENCE: readonly Resource[] = ['etb', 'creature-type'];

export function doublerOf(card: ScryfallCard): CardDoubler | null {
  const known = doublerInfo.get(card);
  if (known !== undefined) return known;
  const read = parseDoubler(frontText(card));
  let info: CardDoubler | null = null;
  if (read) {
    // What the rest of the card pays off, the doubler sentence taken out.
    const cut = (t: string | undefined) => t?.replace(read.sentence, '');
    const rest = extractCardFacts(
      toFactsInput({
        ...card,
        oracle_text: cut(card.oracle_text),
        card_faces: card.card_faces?.map((f, i) =>
          i === 0 ? { ...f, oracle_text: cut(f.oracle_text) } : f
        ),
      })
    );
    info = {
      doubler: read.doubler,
      drop: new Set(KEPT_ONLY_BY_THE_SENTENCE.filter((r) => !rest.payoffs.some((p) => p.r === r))),
    };
  }
  doublerInfo.set(card, info);
  return info;
}

/** Front-face facts of a card on the shape the matchers read. */
interface CardShape {
  creature: boolean;
  permanent: boolean;
  legendary: boolean;
  colorless: boolean;
  types: readonly string[];
  changeling: boolean;
  power: number | null;
  /** Kind words the front face holds (creature, artifact, land, enchantment). */
  kinds: ReadonlySet<string>;
}
const shapes = new WeakMap<ScryfallCard, CardShape>();
function shapeOf(card: ScryfallCard): CardShape {
  let s = shapes.get(card);
  if (s) return s;
  const line = frontTypeLine(card);
  const [kindsPart, subtypes = ''] = line.toLowerCase().split(/\s[—–]\s/);
  const kinds = new Set(
    ['creature', 'artifact', 'land', 'enchantment', 'planeswalker', 'battle'].filter((k) =>
      new RegExp(`\\b${k}\\b`).test(kindsPart)
    )
  );
  const typed = kinds.has('creature') || /\b(?:kindred|tribal)\b/.test(kindsPart);
  const face = card.card_faces?.[0];
  const raw = face?.power ?? card.power;
  const colors = face?.colors ?? card.colors ?? [];
  s = {
    creature: kinds.has('creature'),
    permanent: kinds.size > 0,
    legendary: /\blegendary\b/.test(kindsPart),
    colorless: colors.length === 0,
    types: typed ? creatureTypes(subtypes) : [],
    changeling: typed && (card.keywords ?? []).some((k) => k.toLowerCase() === 'changeling'),
    power: raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : null,
    kinds,
  };
  shapes.set(card, s);
  return s;
}

/** Does `card` itself fit one of the doubler's object kinds? */
function cardFits(alt: Alt, s: CardShape, chosenTribe: string | undefined, card: ScryfallCard) {
  for (const w of alt.words) {
    if (w === 'creature' && !s.creature) return false;
    if (w === 'permanent' && !s.permanent) return false;
    if (w === 'legendary' && !s.legendary) return false;
    if (w === 'colorless' && !s.colorless) return false;
    if ((w === 'artifact' || w === 'land' || w === 'enchantment') && !s.kinds.has(w)) return false;
  }
  for (const t of alt.types) if (!s.changeling && !s.types.includes(t)) return false;
  if (alt.maxPower !== undefined && (s.power === null || s.power > alt.maxPower)) return false;
  if (chosenTribe !== undefined && !isTribeMember(card, chosenTribe)) return false;
  return true;
}

/** Can a trigger whose object noun is `noun` see an object of kind `alt`? */
function nounFits(alt: Alt, noun: string): boolean {
  // A noun never names a creature type, supertype, color or power: a scope
  // that needs one is fed only by a card's triggers about itself.
  if (alt.types.length || alt.maxPower !== undefined) return false;
  if (alt.words.some((w) => !NOUNS[w])) return false;
  return alt.words.every((w) => NOUNS[w].has(noun));
}

// The trigger tuples of a card's front face, read once per facts object.
interface Trig {
  event: TriggerEvent;
  object: string;
  w: number;
}
const trigsOf = new WeakMap<CardFacts, Trig[]>();
function triggers(facts: CardFacts): Trig[] {
  let t = trigsOf.get(facts);
  if (t) return t;
  t = [];
  for (const a of facts.abilities) {
    if (a.face !== 0 || !a.trigger || a.trigger.who === 'opp') continue;
    t.push({
      event: a.trigger.event,
      object: a.trigger.object,
      w: a.repeat === 'once' ? ONE_SHOT : 1,
    });
  }
  trigsOf.set(facts, t);
  return t;
}

/**
 * The weight a card's triggers feed `d` with: its best matching trigger, 1 if
 * it repeats, ONE_SHOT if not; 0 when none matches.
 */
function weightFor(
  d: Doubler,
  card: ScryfallCard,
  facts: CardFacts,
  chosenTribe: string | undefined
): number {
  const s = shapeOf(card);
  if (!s.permanent) return 0;
  const trigs = triggers(facts);
  if (!trigs.length) return 0;
  if (d.form === 'source') {
    if (!d.alts.some((a) => cardFits(a, s, d.chosen ? chosenTribe : undefined, card))) return 0;
    return Math.max(...trigs.map((t) => t.w));
  }
  let w = 0;
  for (const t of trigs) {
    if (!d.events.includes(t.event)) continue;
    const fits =
      t.object === 'self'
        ? d.alts.some((a) => cardFits(a, s, undefined, card))
        : d.alts.some((a) => nounFits(a, t.object));
    if (fits) w = Math.max(w, t.w);
  }
  return w;
}

export interface DoublerFeeder {
  name: string;
  w: number;
}

export interface DoublerRead {
  /** Facts with the doubler sentences' own payoff readings taken out (the same object when none is). */
  factsOf: (card: ScryfallCard) => CardFacts;
  /** True when the deck holds a doubler this reads. */
  any: boolean;
  /** Value, notes and summary lines, once the deck's tribes are read. */
  score(chosenTribe: string | undefined): {
    value: number;
    notes: CardNote[];
    lines: string[];
  };
  /** A doubler's feeders and supply in this deck. */
  feed(name: string, chosenTribe: string | undefined): { feeders: DoublerFeeder[]; supply: number };
}

const NONE = () => ({ value: 0, notes: [], lines: [] });

/**
 * Read the deck's trigger doublers. `cards` holds one entry per copy,
 * commanders included; `commanders` names the commanders.
 */
export function readDoublers(
  cards: readonly ScryfallCard[],
  commanders: ReadonlySet<string>,
  factsOf: (card: ScryfallCard) => CardFacts
): DoublerRead {
  const doublers: Array<{ card: ScryfallCard; info: CardDoubler }> = [];
  for (const card of cards) {
    const info = doublerOf(card);
    if (info) doublers.push({ card, info });
  }
  if (doublers.length === 0) {
    return { factsOf, any: false, score: NONE, feed: () => ({ feeders: [], supply: 0 }) };
  }
  const byCard = new Map(doublers.map((d) => [d.card, d.info]));
  const trimmed = new WeakMap<CardFacts, CardFacts>();
  const filteredFacts = (card: ScryfallCard): CardFacts => {
    const facts = factsOf(card);
    const info = byCard.get(card);
    if (!info || (info.drop.size === 0 && !info.doubler.chosen)) return facts;
    let t = trimmed.get(facts);
    if (!t) {
      t = {
        ...facts,
        payoffs: facts.payoffs.filter((p) => !info.drop.has(p.r)),
        // A chosen-type doubler's choice serves the doubler: not a type chooser.
        produces: info.doubler.chosen
          ? facts.produces.filter((p) => p.r !== 'creature-type')
          : facts.produces,
      };
      trimmed.set(facts, t);
    }
    return t;
  };

  const feed = (name: string, chosenTribe: string | undefined) => {
    const d = doublers.find((x) => x.card.name === name);
    if (!d || (d.info.doubler.chosen && !chosenTribe)) return { feeders: [], supply: 0 };
    const feeders: DoublerFeeder[] = [];
    for (const card of cards) {
      if (card.name === name) continue;
      const w = weightFor(d.info.doubler, card, factsOf(card), chosenTribe);
      if (w > 0)
        feeders.push({ name: card.name, w: commanders.has(card.name) ? w * COMMANDER_TRIGGER : w });
    }
    return { feeders, supply: feeders.reduce((s, f) => s + f.w, 0) };
  };

  const score = (chosenTribe: string | undefined) => {
    const notes: CardNote[] = [];
    const lines: string[] = [];
    let value = 0;
    const ladders = new Map<
      string,
      Array<{ name: string; v: number; cmd: boolean; label: string; feeders: DoublerFeeder[] }>
    >();
    const seen = new Set<string>();
    for (const { card, info } of doublers) {
      // One reading per name: a second copy doubles nothing more.
      if (seen.has(card.name)) continue;
      seen.add(card.name);
      const d = info.doubler;
      const cmd = commanders.has(card.name);
      const { feeders, supply } = feed(card.name, chosenTribe);
      const over = Math.max(0, supply - DOUBLER_FLOOR);
      const v = cmd
        ? COMMANDER_DOUBLER_SCALE * softSat(over, COMMANDER_DOUBLER_HALF)
        : DOUBLER_SCALE * softSat(over, DOUBLER_HALF);
      let list = ladders.get(d.key);
      if (!list) ladders.set(d.key, (list = []));
      list.push({ name: card.name, v, cmd, label: d.label, feeders });
    }
    for (const list of ladders.values()) {
      // The commander first, then best first.
      list.sort(
        (a, b) => Number(b.cmd) - Number(a.cmd) || b.v - a.v || a.name.localeCompare(b.name)
      );
      list.forEach((x, k) => {
        const v = x.v * DOUBLER_LADDER ** k;
        if (v <= 0) return;
        value += v;
        const supply = x.feeders.reduce((s, f) => s + f.w, 0);
        if (x.cmd) {
          lines.push(`${x.name} doubles ${x.label} (${Math.round(supply * 100) / 100} supply)`);
          for (const f of x.feeders)
            notes.push({
              name: f.name,
              value: (v * f.w) / supply,
              note: `feeds ${x.name}'s doubled triggers`,
            });
          return;
        }
        const names = [...new Set(x.feeders.map((f) => f.name))];
        notes.push({
          name: x.name,
          value: v,
          names,
          note: `doubles ${x.label} (doubler ${k + 1} of ${list.length}), fed by ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`,
        });
      });
    }
    return { value, notes, lines };
  };

  return { factsOf: filteredFacts, any: true, score, feed };
}

/**
 * Reason truth for a doubler note (reasonCheck.ts): null when `doubler`'s own
 * text doubles a trigger kind the deck feeds past DOUBLER_FLOOR and each of
 * `feeders` has a trigger it doubles, else what is wrong. Reads the cards'
 * text and trigger tuples, not the term's arithmetic.
 */
export function doublerFeedProblem(
  deck: ObjectiveDeck,
  factsOf: (card: ScryfallCard) => CardFacts,
  doubler: string,
  feeders: readonly string[]
): string | null {
  const cards = [...deck.commanders, ...deck.cards.filter((c) => !isBasicLand(c))];
  const card = cards.find((c) => c.name === doubler || c.name.split(' // ')[0] === doubler);
  if (!card || !doublerOf(card)) return `${doubler} doubles no trigger`;
  const commanders = new Set(deck.commanders.map((c) => c.name));
  const read = readDoublers(cards, commanders, factsOf);
  const d = doublerOf(card)!.doubler;
  const tribe = d.chosen ? readTribes(cards, read.factsOf).dominant : undefined;
  if (d.chosen && !tribe) return `${card.name} has no chosen tribe in this deck`;
  const { feeders: fed, supply } = read.feed(card.name, tribe);
  if (supply <= DOUBLER_FLOOR)
    return `${card.name} doubles ${Math.round(supply * 100) / 100} triggers here, too few`;
  const fedNames = new Set(fed.flatMap((f) => [f.name, f.name.split(' // ')[0]]));
  const not = feeders.filter((n) => !fedNames.has(n));
  return not.length ? `${not.join(', ')} has no trigger ${card.name} doubles` : null;
}
