/**
 * The words on a Coach row: one short plain reason and one line of facts. Each
 * sentence says only what the change holds (lift co-play, role, price, play
 * rate), in words a player uses. The long form (why factors, the engine's own
 * reason) lives in the card preview, one tap away.
 */
import { formatMoney } from '@/lib/collection/format-money';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import type { Change } from './deck-change';

export interface RowCopyContext {
  /** Commander's short name ("Lathril"), for "34% of Lathril decks". */
  commander?: string;
  /** The bracket the deck is held to. */
  targetBracket?: number | 'all';
}

/** "Tyvar, the Bellicose" reads as "Tyvar", 'Henzie "Toolbox" Torre' as "Henzie Torre". */
export const shortName = (name: string): string =>
  name
    .split(',')[0]
    .replace(/ "[^"]*"/, '')
    .trim();

const and = (items: string[]): string =>
  items.length < 3
    ? items.join(' and ')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const BASIC_COLOR: Record<string, string> = {
  Plains: 'white',
  Island: 'blue',
  Swamp: 'black',
  Mountain: 'red',
  Forest: 'green',
};

/** "a Forest" for a basic, the plain name for anything else. */
function landArticle(name: string): string {
  const base = name.replace(/^Snow-Covered /, '');
  if (!BASIC_COLOR[base]) return name;
  return `${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}`;
}

const ROLE_SENTENCE: Record<string, string> = {
  ramp: 'Adds ramp.',
  removal: 'Adds removal.',
  boardwipe: 'Adds a board wipe.',
  cardDraw: 'Adds card draw.',
};

const ROLE_WORD: Record<string, string> = {
  ramp: 'ramp',
  removal: 'removal',
  boardwipe: 'board wipes',
  cardDraw: 'card draw',
};

const CURVE_SENTENCE: Record<string, string> = {
  early: 'Something to cast early.',
  mid: 'Fills your middle turns.',
  late: 'Something big for later turns.',
};

function landReason(c: Change): string {
  const out = c.inName ?? '';
  const lead = out ? `Replaces ${landArticle(out)}. ` : '';
  const { adds = [], short = [] } = c.landColors ?? {};
  if (short.length > 0) return `${lead}Adds ${and(short)}, which you're short on.`;
  if (adds.length > 0) {
    // The engine never drops a color the outgoing land made; a basic names which.
    const kept = BASIC_COLOR[out.replace(/^Snow-Covered /, '')];
    return `${lead}Adds ${and(adds)}${kept ? ` and keeps ${kept}` : ''}.`;
  }
  return `${lead}A better land for this deck.`;
}

/** The last resort: how established the card is. The facts line carries the number. */
function popular(c: Change, commander?: string): string {
  const who = commander ?? 'this commander';
  const pct = c.inclusion ?? 0;
  if (pct >= 40) return `A staple for ${who}.`;
  if (pct >= 20) return `A common pick for ${who}.`;
  if (pct >= 1) return `An occasional pick for ${who}.`;
  return 'Fits what this deck does.';
}

function optimizerReason(c: Change, commander?: string): string | null {
  const cat = c.group ?? '';
  if (cat.startsWith('fills:')) return ROLE_SENTENCE[c.role ?? cat.slice(6)] ?? null;
  if (cat === 'mana-fix') return 'Adds a mana source.';
  if (cat === 'color-fix') return "Adds a color you're short on.";
  if (cat === 'color-rebalance') return 'Fixes a color without adding a land.';
  if (cat === 'flex-land') return 'A land that also works as a spell.';
  if (cat.startsWith('curve:')) return CURVE_SENTENCE[cat.slice(6)] ?? null;
  if (cat === 'theme' || cat === 'synergy') return popular(c, commander);
  return null;
}

/** The first two cards it is played with, short-named unless the short names collide. */
function playedWith(names: string[]): string {
  const two = names.slice(0, 2);
  const short = two.map(shortName);
  return and(new Set(short).size < short.length ? two : short);
}

/** A cut on its own, without the analysis's shorthand ("Excess Ramp", "Off-package"). */
function cutReason(c: Change): string {
  const cat = c.group ?? '';
  // The play-rate sentence stands where the card isn't on the page at all.
  if (c.reason?.startsWith("Not on this commander's")) return c.reason;
  if (cat.startsWith('excess:')) {
    const role = c.role ? ROLE_WORD[c.role] : undefined;
    return role ? `More ${role} than the deck needs.` : 'More of this job than the deck needs.';
  }
  if (cat === 'excess-land') return 'More lands than the deck needs.';
  if (cat === 'tapland') return 'It enters tapped.';
  if (cat === 'off-package') return 'Not played with your key cards.';
  if (cat === 'low-synergy') return 'Fits this commander less than most.';
  if (cat === 'low-inclusion') return 'Few decks with this commander play it.';
  if (cat === 'curve-fix') return 'Too many cards cost this much.';
  return c.reason ?? '';
}

/** The one reason under the name. */
export function rowReason(c: Change, ctx: RowCopyContext = {}): string {
  const { commander, targetBracket } = ctx;
  if (c.pairedCut) return c.reason ?? '';
  if (c.type === 'cut') return cutReason(c);
  switch (c.lane) {
    case 'lands':
      return landReason(c);
    case 'budget': {
      const how =
        c.confidence === 'drop-in'
          ? 'Plays much the same.'
          : c.confidence === 'sidegrade'
            ? 'Played a little less.'
            : 'A step down in power.';
      return `Cheaper than ${c.inName ? shortName(c.inName) : 'what it replaces'}. ${how}`;
    }
    case 'bracket-fit': {
      const n = typeof targetBracket === 'number' ? `Bracket ${targetBracket}` : 'your bracket';
      return c.type === 'swap' && c.inName
        ? `Replaces ${shortName(c.inName)} to fit ${n}.`
        : `Moves the deck toward ${n}.`;
    }
    case 'combos':
      return c.comboPartners
        ? `Completes a combo with ${and(c.comboPartners.split(' + ').map(shortName))}.`
        : 'Completes a combo in this deck.';
    case 'collection':
      return c.standsInFor
        ? `Does the job of ${shortName(c.standsInFor)}, which you don't own.`
        : (c.reason ?? '');
    case 'decks':
      return c.reason ?? '';
    default:
      break;
  }
  if (c.liftedBy?.length) {
    return `Often played with ${playedWith(c.liftedBy)}.`;
  }
  if (c.axis && c.group) {
    const theme = c.group.toLowerCase();
    return c.side === 'payoff'
      ? `Pays off your ${theme} cards.`
      : `Gives your ${theme} payoffs more to work with.`;
  }
  const optimized = c.lane === 'upgrade' ? optimizerReason(c, commander) : null;
  return optimized ?? (c.role ? ROLE_SENTENCE[c.role] : undefined) ?? popular(c, commander);
}

export interface RowFact {
  text: string;
  /** The one fact that warns: taking the copy leaves another deck short. */
  warn?: boolean;
}

/** Signed price in the currency it was read in. */
export function priceText(c: Change): string | null {
  if (typeof c.deltaPrice !== 'number' || c.deltaPrice === 0) return null;
  const amount = formatMoney(Math.abs(c.deltaPrice), { currency: c.priceCurrency ?? 'USD' });
  return c.deltaPrice < 0 ? `Saves ${amount}` : amount;
}

export function rowFacts(c: Change, ctx: RowCopyContext = {}): RowFact[] {
  const out: RowFact[] = [];
  const incl = classifyInclusion(c.inclusion);
  if (incl.kind === 'pct') {
    out.push({ text: `${incl.pct}% of ${ctx.commander ? `${ctx.commander} ` : ''}decks` });
  }
  if (c.isGameChanger) out.push({ text: 'Game Changer' });
  if (c.contention && c.contentionShort) {
    out.push({ text: c.contention, warn: true });
  } else if (c.ownership === 'owned') {
    out.push({ text: 'You own this' });
  } else if (c.ownership === 'in-other-deck') {
    out.push({ text: 'In another of your decks' });
  } else if (c.ownership === 'in-cube') {
    out.push({ text: 'In one of your cubes' });
  } else {
    const price = priceText(c);
    if (price) out.push({ text: price });
  }
  return out;
}
