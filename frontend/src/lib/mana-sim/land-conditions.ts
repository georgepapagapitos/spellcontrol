/**
 * The conditions on a land or rock that the deck page reads and the deck
 * generator leaves off (`ClassifyOptions.deckPage`), from Oracle text: what a
 * mana ability needs first, and when a land enters untapped.
 */

import { maskOf } from './cost';
import { ARTIFACT_LAND, BASIC_LAND, DRAGON_IN_PLAY, LEGEND_IN_PLAY, type ManaGate } from './gates';
import { KIND_BITS } from './reducers';
import {
  ANY_COLOR,
  MANA_C,
  type LandEntry,
  type LandFace,
  type ManaFilter,
  type ManaMask,
} from './types';

const BASIC_TYPES: Record<string, ManaMask> = {
  plains: 1,
  island: 2,
  swamp: 4,
  mountain: 8,
  forest: 16,
};

const COUNT: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};

type Condition = Omit<ManaGate, 'off'>;

const NONE: Condition = { types: 0, fresh: false, minLands: 0, inPlay: 0 };

/** What one mana line asks for first; null when it asks nothing this reader models. */
function conditionOf(line: string): Condition | null {
  const each = /: add \{[wubrgc]\} for each (creature|artifact|enchantment) you control\./.exec(
    line
  );
  if (each) return { ...NONE, inPlay: KIND_BITS[each[1] as keyof typeof KIND_BITS] };
  if (/among legendary (?:creatures and planeswalkers|permanents) you control/.test(line))
    return { ...NONE, inPlay: LEGEND_IN_PLAY, legend: true };
  const only = /activate only if ([^.]*)/.exec(line)?.[1];
  if (!only) return null;
  const typed = /^you control an? (\w+)(?: or an? (\w+))?$/.exec(only);
  if (typed) {
    const [, a, b] = typed;
    const types = (BASIC_TYPES[a] ?? 0) | (BASIC_TYPES[b] ?? 0);
    if (types) return { ...NONE, types };
    if (a === 'artifact' && !b)
      return { ...NONE, types: ARTIFACT_LAND, inPlay: KIND_BITS.artifact };
    if (a === 'dragon' && !b) return { ...NONE, inPlay: DRAGON_IN_PLAY };
    return null;
  }
  const fresh = /^this land entered this turn( or if you control a basic land)?$/.exec(only);
  if (fresh) return { ...NONE, fresh: true, types: fresh[1] ? BASIC_LAND : 0 };
  const lands = /^you control (\w+) or more lands$/.exec(only);
  return lands && COUNT[lands[1]] ? { ...NONE, minLands: COUNT[lands[1]] } : null;
}

/** The mana types a line names, identity fixers and "any color" included. */
function namedMana(line: string, identity: ManaMask): ManaMask {
  const effect = line.slice(line.indexOf(':') + 1).split('.')[0];
  if (/any (?:one )?colou?r|colou?r identity|could produce/.test(effect))
    return identity || ANY_COLOR;
  let mask = 0;
  for (const [, sym] of effect.matchAll(/\{([wubrgc])\}/g)) mask |= maskOf([sym]);
  return mask;
}

/** "{1}, {T}: Add …" and a filter land's "{B/G}, {T}: Add …". */
const FILTER_LINE = /^\{(1|[wubrg]\/[wubrg])\}, \{t\}: add ([^.]*)/;

/** What a filter line makes; null for a wording this reader doesn't know. */
function filterOutput(effect: string, identity: ManaMask): ManaMask[] | null {
  const any = identity || ANY_COLOR;
  if (/^two mana (?:in any combination of colou?rs|of different colou?rs)/.test(effect))
    return [any, any];
  if (/^one mana of any colou?r/.test(effect)) return [any];
  // "{B}{B}, {B}{G}, or {G}{G}": each mana is either color.
  const triple = /^(\{[wubrg]\})\{[wubrg]\}, \{[wubrg]\}\{[wubrg]\}, or (\{[wubrg]\})/.exec(effect);
  if (triple) {
    const both = maskOf([triple[1][1]]) | maskOf([triple[2][1]]);
    return [both, both];
  }
  const two = /^\{([wubrg])\}\{([wubrg])\}$/.exec(effect);
  return two ? [maskOf([two[1]]), maskOf([two[2]])] : null;
}

/** The card's mana filter, if it has one. `text` is normalized Oracle text. */
export function filterOf(text: string, identity: ManaMask): ManaFilter | null {
  let found: Pick<ManaFilter, 'feed' | 'out'> | null = null;
  let alone = 0;
  for (const line of text.split('\n').map((l) => l.trim())) {
    const m = FILTER_LINE.exec(line);
    const out = m && filterOutput(m[2].trim(), identity);
    if (m && out) found = { feed: m[1] === '1' ? 0 : maskOf(m[1].split('/')), out };
    else if (/^\{t\}[^:]*:\s*add\b/.test(line)) alone |= namedMana(line, identity);
  }
  return found ? { ...found, alone } : null;
}

/** A mana artifact that needs a permanent first (Mox Amber, Mox Jasper): its in-play bits, or 0. */
export function rockNeeds(text: string): number {
  for (const line of text.split('\n')) {
    if (!/:\s*add\b/.test(line)) continue;
    const c = conditionOf(line);
    if (c?.inPlay) return c.inPlay;
  }
  return 0;
}

/**
 * Whether a nothing-costs mana artifact in hand is a source already: not one
 * that first needs a card imprinted or discarded, or counts something.
 */
export function readyFromHand(text: string): boolean {
  // "For each charge counter" on a Chalice cast for nothing is no mana.
  return !/imprint|discard|exiled card|control three or more|for each/.test(text);
}

/** When a land enters, for the wordings only the deck page reads; null to keep the usual reading. */
function entryOf(text: string, self: string): LandEntry | null {
  if (new RegExp(`if you control two or more other lands, ${self} enters`).test(text))
    return { kind: 'early' };
  const reveal = new RegExp(
    `you may reveal an? (\\w+) card from your hand\\. if you don't, ${self} enters`
  ).exec(text);
  if (reveal) return { kind: 'revealTribe', tribe: reveal[1] };
  const unless = new RegExp(`${self} enters (?:the battlefield )?tapped unless ([^.]*)`).exec(
    text
  )?.[1];
  if (!unless) return null;
  const revealed = /^you revealed an? (\w+) card this way or you control an? \w+$/.exec(unless);
  if (revealed) return { kind: 'revealTribe', tribe: revealed[1] };
  if (unless === 'you control a basic land') return { kind: 'basics', count: 1 };
  if (unless === 'you control a legendary green creature') return { kind: 'legendary' };
  const others = /^you control (\w+) or more other (\w+?)s$/.exec(unless);
  if (others && COUNT[others[1]] && BASIC_TYPES[others[2]])
    return { kind: 'typed', types: BASIC_TYPES[others[2]], count: COUNT[others[1]] };
  const table = /^your opponents control (\w+) or more lands$/.exec(unless);
  if (table && COUNT[table[1]]) return { kind: 'table', count: COUNT[table[1]] };
  // Starting Town: the first three turns, read as two or fewer other lands.
  if (/first, second, or third turn/.test(unless)) return { kind: 'fast' };
  return null;
}

/** `land` as the deck page reads it. `text` is the face's normalized Oracle text. */
export function deckPageLand(
  land: LandFace,
  text: string,
  self: string,
  identity: ManaMask
): LandFace {
  // Every deck-page face carries every field, so the game loop sees one shape.
  const out: LandFace = {
    ...land,
    gate: undefined,
    filter: undefined,
    artifact: land.artifact ?? false,
    luck: false,
  };
  // Gemstone Caverns: colorless unless it starts in play (`./board-choices.ts`).
  if (text.includes('with a luck counter')) return { ...out, units: [MANA_C], luck: true };
  // The World Tree: green until the sixth land. Its grant is quoted, so gone from `text`.
  if (/as long as you control six or more lands, lands you control have/.test(text)) {
    const green = 16;
    out.units = [green | (identity || ANY_COLOR)];
    out.gate = { ...NONE, minLands: 6, off: [green], tree: true };
    return out;
  }
  const entry = entryOf(text, self);
  if (entry) out.entry = entry;

  let free = 0;
  let asked: Condition | null = null;
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!/:\s*add\b/.test(line) || FILTER_LINE.test(line)) continue;
    const c = conditionOf(line);
    if (c) asked ??= c;
    else free |= namedMana(line, identity);
  }
  const filter = filterOf(text, identity);
  if (filter) out.filter = filter;
  if (asked) {
    // Temple of the False God: all its mana waits, which `minLands` already says.
    if (!free && !asked.inPlay) return out;
    // A color the free mana already gives is not waiting on anything.
    if (asked.types && !land.units.some((u) => u & ~free & ~MANA_C)) return out;
    out.minLands = 0;
    out.gate = { ...asked, off: free ? [free] : [] };
  }
  return out;
}
