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
  /** Full names of the commander and partner: never the card a line names. */
  commanders?: readonly string[];
  /** The deck's measured counts, for "One of 6 board wipes." */
  roleCounts?: Record<string, number>;
  landCount?: number;
  /** Whether a card's text draws; `undefined` when the card isn't read yet. */
  draws?: (name: string) => boolean | undefined;
  /** Copies of a card in the mainboard, keyed by name. */
  copies?: ReadonlyMap<string, number>;
}

/** Every reason line ends like a sentence, whichever engine wrote it. */
export const sentence = (text: string): string => {
  const t = text.trim();
  return !t || /[.!?…]$/.test(t) ? t : `${t}.`;
};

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

/** A theme's plain name: "Token cards", "your graveyard cards". */
const SINGULAR: Record<string, string> = {
  Tokens: 'Token',
  Artifacts: 'Artifact',
  Auras: 'Aura',
  Vehicles: 'Vehicle',
  'Extra turns': 'Extra turn',
  'Group effects': 'Group effect',
  '+1/+1 counters': '+1/+1 counter',
};

export function themeWord(label: string): string {
  const first = label.replace(/ synergy$/i, '').split(' / ')[0];
  return SINGULAR[first] ?? first;
}

/** The card's role, unless it is "card draw" and the card doesn't draw. */
function shownRole(c: Change, ctx: RowCopyContext, key = c.role): string | undefined {
  if (key !== 'cardDraw') return key;
  return ctx.draws?.(c.name) ? key : undefined;
}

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

const ROLE_PLURAL: Record<string, string> = {
  ramp: 'ramp cards',
  removal: 'removal cards',
  boardwipe: 'board wipes',
  cardDraw: 'card draw cards',
};

function landReason(c: Change): string {
  const out = c.inName ?? '';
  const lead = out ? `Replaces ${landArticle(out)}.` : '';
  const { adds: colors = [] } = c.landColors ?? {};
  // Exotic Orchard and Reflecting Pool make only what some other land could.
  if (colors.length === 0 || /could produce/.test(c.card?.oracle_text ?? '')) return lead;
  // The engine never drops a color the outgoing land made; a basic names which.
  const kept = BASIC_COLOR[out.replace(/^Snow-Covered /, '')];
  return `${lead} Adds ${and(colors)}${kept ? ` and keeps ${kept}` : ''}.`;
}

function optimizerReason(c: Change, ctx: RowCopyContext): string | null {
  const cat = c.group ?? '';
  if (cat.startsWith('fills:')) {
    const role = shownRole(c, ctx, c.role ?? cat.slice(6));
    return (role && ROLE_SENTENCE[role]) || null;
  }
  if (cat === 'mana-fix') return 'Adds a mana source.';
  if (cat === 'flex-land') return 'A land that also works as a spell.';
  if (cat.startsWith('curve:') && c.cmc !== undefined) return `Costs ${c.cmc} mana.`;
  return null;
}

const front = (name: string): string => name.split(' // ')[0].toLowerCase();

/**
 * The first two cards it is played with, short-named. A name that would read as
 * the commander, or clashes with its neighbor, is written in full; a full name
 * has its own comma, so then it stands alone.
 */
function playedWith(names: string[], commanders: readonly string[]): string {
  const taken = commanders.map(shortName);
  const two = names.slice(0, 2);
  const short = two.map(shortName);
  const clash = new Set(short).size < short.length;
  const labels = two.map((n, i) => (clash || taken.includes(short[i]) ? n : short[i]));
  return labels.some((l) => l.includes(',')) ? labels[0] : and(labels);
}

/** A cut on its own: the measured fact behind it, or nothing. */
function cutReason(c: Change, ctx: RowCopyContext): string {
  const cat = c.group ?? '';
  // A rule the deck breaks, in the rule's own words.
  if (c.repair || c.lane === 'bracket-fit') return c.reason ?? '';
  // The play-rate sentence stands where the card isn't on the page at all.
  if (c.reason?.startsWith("Not on this commander's")) return c.reason;
  if (cat.startsWith('excess:')) {
    const role = shownRole(c, ctx);
    const count = role ? ctx.roleCounts?.[role] : undefined;
    const many = role ? ROLE_PLURAL[role] : undefined;
    return many && count && count > 1 ? `One of ${count} ${many}.` : '';
  }
  if (cat === 'excess-land') return ctx.landCount ? `One of ${ctx.landCount} lands.` : '';
  if (cat === 'oversupplied-basic' || cat === 'color-rebalance') {
    const copies = ctx.copies?.get(c.name) ?? 0;
    const plural = c.name.endsWith('s') ? c.name : `${c.name}s`;
    return copies > 1 ? `One of ${copies} ${plural}.` : '';
  }
  if (cat === 'tapland') return 'It enters tapped.';
  if (cat === 'off-package') return 'Not often played with your other cards.';
  if (cat === 'curve-fix' && c.cmc !== undefined) return `Costs ${c.cmc} mana.`;
  return '';
}

function reasonFor(c: Change, ctx: RowCopyContext): string {
  const { targetBracket, commanders = [] } = ctx;
  if (c.pairedCut) return c.reason ?? '';
  if (c.type === 'cut') return cutReason(c, ctx);
  switch (c.lane) {
    case 'lands':
      return landReason(c);
    case 'budget': {
      // A "sidegrade" can be a mana value gap alone: compare the two rates.
      const less =
        !!c.inclusion && !!c.outInclusion && Math.round(c.inclusion) < Math.round(c.outInclusion);
      return `Cheaper than ${c.inName ? shortName(c.inName) : 'what it replaces'}.${
        less ? ' Played less.' : ''
      }`;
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
        ? `Same role as ${shortName(c.standsInFor)}, which you don't own.`
        : (c.reason ?? '');
    case 'decks':
      return c.reason ?? '';
    default:
      break;
  }
  const key = shownRole(c, ctx);
  const role = key ? ROLE_SENTENCE[key] : undefined;
  if (c.liftedBy?.length) {
    // "87% of Shelob decks" already covers the commander.
    const zone = new Set(commanders.map(front));
    const others = c.liftedBy.filter((n) => !zone.has(front(n)));
    if (role) return role;
    if (others.length) return `Often played with ${playedWith(others, commanders)}.`;
  }
  if (c.axis && c.group) {
    const theme = themeWord(c.group).toLowerCase();
    return c.side === 'payoff'
      ? `Pays off your ${theme} cards.`
      : `Gives your ${theme} payoffs more to work with.`;
  }
  return role ?? (c.lane === 'upgrade' ? optimizerReason(c, ctx) : null) ?? '';
}

/** The one reason under the name; empty when there is nothing measured to say. */
export function rowReason(c: Change, ctx: RowCopyContext = {}): string {
  return sentence(reasonFor(c, ctx));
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
