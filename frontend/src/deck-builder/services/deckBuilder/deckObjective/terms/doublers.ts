/**
 * Trigger doublers (E1139): "that ability triggers an additional time". A
 * doubler is worth the triggers it doubles, so it is fed by the deck's own
 * triggered abilities, read off the card facts' trigger tuples. Two wordings:
 *
 *   - event: "If a creature attacking causes a triggered ability of a
 *     permanent you control to trigger, …" (Isshin, Panharmonicon, Teysa
 *     Karlov). Fed by triggers of that event (attacks, combat damage, enters,
 *     dies, leaves) whose object is in scope: a land-entering doubler is not
 *     fed by a creature's enters trigger. The event's object may be anyone's
 *     (an opponent's creature dying feeds Teysa Karlov) unless the wording
 *     says "you control" (Wulfgar). "You casting or copying an instant or
 *     sorcery spell" (Veyran) is this form too, fed by cast triggers.
 *   - source: "If a triggered ability of a Ninja creature you control
 *     triggers, …" (Splinter, Delney, Roaming Throne). Fed by every trigger of
 *     the cards in scope: a creature type (multiword types included), the
 *     deck's chosen tribe (tribal.ts, only past TRIBE_FLOOR, read without the
 *     doubler itself so it can't open its own gate), legendary, colorless, a
 *     power bound, a permanent type. "When you cast this spell" belongs to a
 *     spell: it feeds only a scope that says spell.
 *
 * A wording neither reads (drawing, damage dealt to a creature, turning face
 * up, dungeon rooms, a condition such as "while you control six or more", a
 * granted ability) is not a doubler here and scores 0: never a guess.
 *
 *   supply(d) = Σ other cards with a matching front-face trigger that works
 *               on the battlefield (not one that returns the card from the
 *               graveyard): 1 if it repeats, 0.5 for a one-shot (a self
 *               enters or dies trigger); the commander's counts
 *               COMMANDER_TRIGGER times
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
import { parseTrigger } from '@/deck-builder/services/cardFacts/parse';
import { resolveCreatureType } from '@/deck-builder/services/synergy/text';
import type { CardNote, ObjectiveDeck } from '../types';
import { frontTypeLine, isBasicLand, toFactsInput } from '../context';
import { softSat } from './shared';
import { TRIBE_FLOOR, creatureTypes, isTribeMember, readTribes, type TribalRead } from './tribal';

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
  /** The event's object must be yours ("a creature you control attacking"). */
  own: boolean;
  /** Event form with no object kinds: the trigger object nouns it reads (cast or copy). */
  nouns?: ReadonlySet<string>;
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
// "You casting or copying an instant or sorcery spell" (Veyran): cast
// triggers whose spell may be an instant or sorcery.
const CAST_FORM =
  /\bif you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time\./i;
const CAST_NOUNS: ReadonlySet<string> = new Set([
  'spell',
  'spell:instant-sorcery',
  'spell:noncreature',
]);
const EVENT_VERB =
  /^(.+?)( you control)? (attacking|dying|entering(?: the battlefield)?|entering or leaving the battlefield|dealing combat damage to a player)$/;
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
  const cast = CAST_FORM.exec(lower);
  if (cast) {
    return {
      doubler: {
        label: 'instant or sorcery cast or copy triggers',
        key: 'event:cast:instant-sorcery',
        form: 'event',
        events: ['cast'],
        alts: [],
        chosen: false,
        own: true,
        nouns: CAST_NOUNS,
      },
      sentence: text.slice(cast.index, cast.index + cast[0].length),
    };
  }
  // ponytail: a modal card whose doubler is one of its modes (Windcrag
  // Siege: "choose Mardu or Jeskai") is credited as though both modes were
  // on at once. Upgrade: score each mode and keep only the better one.
  const ev = EVENT_FORM.exec(lower);
  if (ev) {
    const m = EVENT_VERB.exec(ev[1]);
    if (!m) return null;
    const alts = altsOf(m[1]);
    if (!alts) return null;
    const own = !!m[2];
    const events = EVENTS[m[3]];
    const scope = alts.map(altLabel).join(' or ');
    const what =
      events.length > 1 ? 'enters or leaves' : (EVENT_LABEL[events[0]] ?? String(events[0]));
    return {
      doubler: {
        label: `${own ? `${scope} you control` : scope} ${what} triggers`,
        key: `event:${events.join('+')}:${own ? 'own:' : ''}${scope}`,
        form: 'event',
        events,
        alts,
        chosen: false,
        own,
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
        own: false,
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
    // ponytail: the rest is read by the deterministic extractor, so a payoff
    // the facts snapshot reads off another sentence and the extractor doesn't
    // ("Target Ninja can't be blocked") is dropped with the doubler's.
    // Upgrade: keep per-ability provenance on snapshot payoffs.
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

// What a trigger's own wording says beyond its event and object, read off
// its condition: the "when/whenever/at" clause and an intervening "if",
// never the effect (quoted text, a token's abilities, stripped first).
//
//   - off: it works from another zone, so it is no permanent's ability:
//     "if this card is in your graveyard" (Bridge from Below), "when you cycle
//     this", "when this is put into a graveyard from anywhere", suspend's
//     last time counter. "In your graveyard or on the battlefield" (Firemane
//     Angel) is a battlefield trigger. One reading of the effect stays: a
//     trigger that returns this card from the graveyard or exile works there
//     (Bloodghast, Prized Amalgam), unless its event is this card dying or
//     leaving, or an enchanted or equipped permanent's (Reins of the
//     Vinesteed): those trigger while it is on the battlefield.
//   - againstYou: "attacks you": an opponent's creature attacking.
//   - castNarrow: "whenever you cast an Elf spell": no instant or sorcery.
//   - castSelf: "when you cast (or cycle) this".
export interface TriggerCondition {
  event: TriggerEvent;
  object: string;
  /** The condition clause, the card's own name read as "cardname". */
  condition: string;
  off: boolean;
  againstYou: boolean;
  castNarrow: boolean;
  castSelf: boolean;
}

const TRIGGER_START = /^(?:when|whenever|at)\b/;
const ZONE_CONDITION = new RegExp(
  [
    String.raw`\b(?:cardname is|it is|it's) in (?:your graveyard|exile|your hand)\b`,
    String.raw`\bwhile (?:cardname|it) is in\b`,
    String.raw`\bif cardname is exiled\b`,
    String.raw`\byou (?:cycle|discard)(?: or (?:cycle|discard))? cardname\b`,
    String.raw`\bcardname is put into (?:a|your) graveyard from anywhere\b`,
    String.raw`\blast time counter is removed from cardname\b`,
  ].join('|')
);
const RETURNS_SELF = /\breturn cardname from (?:your graveyard|exile)\b/;
const ON_BATTLEFIELD_SUBJECT =
  /\b(?:cardname (?:dies|leaves)|enchanted|equipped|cardname is put into a graveyard from the battlefield)\b/;
const AGAINST_YOU = /\battacks you\b/;
const CAST_SELF = /\bcasts? (?:or cycle )?cardname\b/;
// The spell kinds a cast trigger names, and the ones that leave out instants
// and sorceries.
const CAST_KIND = /\bcasts? (?:an? |another |your (?:first|second|third|next) )?(.*?)\bspells?\b/;
const CAST_INCLUDES =
  /\b(?:instant|sorcery|noncreature|nonpermanent|arcane|lesson|trap|adventure)\b/;
const CAST_EXCLUDES =
  /\b(?:creature|artifact|enchantment|permanent|historic|planeswalker|aura|equipment|vehicle|battle|land|legendary|kindred|outlaw)\b/;

const conditionsOf = new WeakMap<ScryfallCard, TriggerCondition[]>();
/** The front face's trigger conditions, one per trigger paragraph. */
export function triggerConditions(card: ScryfallCard): TriggerCondition[] {
  let out = conditionsOf.get(card);
  if (out) return out;
  out = [];
  const front = (card.card_faces?.[0]?.name ?? card.name).toLowerCase();
  // A legendary card's text may use its first name alone ("Lucius dies").
  const short = /legendary/i.test(frontTypeLine(card)) ? front.split(/[ ,]/)[0] : '';
  const names = [...new Set([front, front.split(',')[0], short])]
    .filter((n) => n.length > 3)
    .sort((a, b) => b.length - a.length);
  let text = frontText(card)
    .toLowerCase()
    .replace(/"[^"]*"/g, '""');
  for (const n of names) text = text.split(n).join('cardname');
  text = text.replace(
    /\bthis (?:card|creature|permanent|enchantment|artifact|land|spell)\b/g,
    'cardname'
  );
  for (const line of text.split('\n')) {
    const p = line.replace(/^[^—]{1,40}—\s*/, '').trim();
    if (!TRIGGER_START.test(p)) continue;
    const [head, ...rest] = p.split(',');
    const iff = rest.find((r) => /^\s*if\b/.test(r)) ?? '';
    const condition = `${head},${iff}`;
    const t = parseTrigger(head);
    const kind = t.event === 'cast' ? (CAST_KIND.exec(head)?.[1] ?? '') : '';
    const typed = kind
      .split(/[\s,]+/)
      .some((w) => w && !w.startsWith('non') && resolveCreatureType(w));
    out.push({
      event: t.event,
      object: t.object,
      condition,
      // "When this dies and when you discard it" (Bartered Cow) and "while
      // this is on the battlefield" (Astral Drift) trigger on the battlefield too.
      off:
        !ON_BATTLEFIELD_SUBJECT.test(head) &&
        !/\bon the battlefield\b/.test(condition) &&
        (ZONE_CONDITION.test(condition) || RETURNS_SELF.test(p)),
      againstYou: AGAINST_YOU.test(head),
      castNarrow: !CAST_INCLUDES.test(kind) && (CAST_EXCLUDES.test(kind) || typed),
      castSelf: t.event === 'cast' && CAST_SELF.test(head),
    });
  }
  conditionsOf.set(card, out);
  return out;
}

// The trigger tuples of a card's front face, read once per facts object.
interface Trig {
  event: TriggerEvent;
  object: string;
  who: string;
  /** "Attacks you": an opponent's creature is the one attacking. */
  againstYou: boolean;
  /** A cast trigger whose spell can't be an instant or sorcery. */
  castNarrow: boolean;
  /** "When you cast this spell": a spell's trigger, not a permanent's. */
  castSelf: boolean;
  w: number;
}
const trigsOf = new WeakMap<CardFacts, Trig[]>();
function triggers(facts: CardFacts, card: ScryfallCard): Trig[] {
  let t = trigsOf.get(facts);
  if (t) return t;
  t = [];
  const conds = facts.abilities.some((a) => a.face === 0 && a.trigger)
    ? [...triggerConditions(card)]
    : [];
  for (const a of facts.abilities) {
    if (a.face !== 0 || !a.trigger) continue;
    // The condition this tuple was read from: the first unused one of its event and object.
    const i = conds.findIndex(
      (c) => c.event === a.trigger!.event && c.object === a.trigger!.object
    );
    const c = i >= 0 ? conds.splice(i, 1)[0] : undefined;
    if (c?.off) continue;
    t.push({
      event: a.trigger.event,
      object: a.trigger.object,
      who: a.trigger.who,
      againstYou: !!c?.againstYou,
      castNarrow: !!c?.castNarrow,
      castSelf: a.trigger.event === 'cast' && (a.trigger.object === 'self' || !!c?.castSelf),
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
// A card's weight for a doubler depends only on its facts and the doubler
// (and the tribe, for a chosen-type one, which is left uncached): read once
// per facts object, not once per scoring call.
const weights = new WeakMap<CardFacts, Map<Doubler, number>>();
function cachedWeight(
  d: Doubler,
  card: ScryfallCard,
  facts: CardFacts,
  chosenTribe: string | undefined
): number {
  if (d.chosen) return weightFor(d, card, facts, chosenTribe);
  let m = weights.get(facts);
  if (!m) weights.set(facts, (m = new Map()));
  let w = m.get(d);
  if (w === undefined) m.set(d, (w = weightFor(d, card, facts, undefined)));
  return w;
}

function weightFor(
  d: Doubler,
  card: ScryfallCard,
  facts: CardFacts,
  chosenTribe: string | undefined
): number {
  const s = shapeOf(card);
  const trigs = triggers(facts, card);
  if (!trigs.length) return 0;
  let w = 0;
  if (d.form === 'source') {
    // Who the event is about doesn't matter: the ability is the card's.
    const fit = d.alts.filter((a) => cardFits(a, s, d.chosen ? chosenTribe : undefined, card));
    const spell = fit.some((a) => a.words.includes('spell'));
    const permanent = s.permanent && fit.some((a) => !a.words.includes('spell'));
    for (const t of trigs) if (t.castSelf ? spell : permanent) w = Math.max(w, t.w);
    return w;
  }
  if (!s.permanent) return 0;
  for (const t of trigs) {
    if (t.castSelf || !d.events.includes(t.event)) continue;
    // "A creature you control attacking": an event about an opponent's
    // object can't be one; "a creature attacks" or "a player casts" can.
    if (d.own && (t.who === 'opp' || t.againstYou)) continue;
    const fits = d.nouns
      ? d.nouns.has(t.object) && !(t.object === 'spell' && t.castNarrow)
      : t.object === 'self'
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
  /** Value, notes and summary lines; `tribes` is the deck's tribal read over these facts, when the caller has it. */
  score(tribes?: TribalRead): { value: number; notes: CardNote[]; lines: string[] };
  /** A doubler's feeders and supply in this deck, and the tribe a chosen-type one reads. */
  feed(name: string): DoublerFeed;
}

export interface DoublerFeed {
  feeders: DoublerFeeder[];
  supply: number;
  /** The chosen tribe, read without the doubler (unset: unfed). */
  tribe?: string;
}

const NONE = () => ({ value: 0, notes: [], lines: [] });
const UNFED: DoublerFeed = { feeders: [], supply: 0 };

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
    return { factsOf, any: false, score: NONE, feed: () => UNFED };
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

  let tribes: TribalRead | undefined;
  const feeds = new Map<string, DoublerFeed>();
  const feed = (name: string): DoublerFeed => {
    const known = feeds.get(name);
    if (known) return known;
    const d = doublers.find((x) => x.card.name === name);
    // The chosen tribe, its supply counted without the doubler: a card that
    // becomes the chosen type must not open its own gate. (A member adds 1
    // to every tribe's supply, so leaving it out moves no tribe past another.)
    let chosenTribe: string | undefined;
    if (d?.info.doubler.chosen) {
      tribes ??= readTribes(cards, filteredFacts);
      const t = tribes.dominant;
      if (t && tribes.feed(t, name).supply > TRIBE_FLOOR) chosenTribe = t;
    }
    if (!d || (d.info.doubler.chosen && !chosenTribe)) {
      feeds.set(name, UNFED);
      return UNFED;
    }
    const feeders: DoublerFeeder[] = [];
    for (const card of cards) {
      if (card.name === name) continue;
      const w = cachedWeight(d.info.doubler, card, factsOf(card), chosenTribe);
      if (w > 0)
        feeders.push({ name: card.name, w: commanders.has(card.name) ? w * COMMANDER_TRIGGER : w });
    }
    const out = { feeders, supply: feeders.reduce((s, f) => s + f.w, 0), tribe: chosenTribe };
    feeds.set(name, out);
    return out;
  };

  const score = (read?: TribalRead) => {
    tribes ??= read;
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
      const { feeders, supply } = feed(card.name);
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
  const { feeders: fed, supply, tribe } = read.feed(card.name);
  if (d.chosen && !tribe) return `${card.name} has no chosen tribe in this deck`;
  if (supply <= DOUBLER_FLOOR)
    return `${card.name} doubles ${Math.round(supply * 100) / 100} triggers here, too few`;
  const fedNames = new Set(fed.flatMap((f) => [f.name, f.name.split(' // ')[0]]));
  const not = feeders.filter((n) => !fedNames.has(n));
  return not.length ? `${not.join(', ')} has no trigger ${card.name} doubles` : null;
}
