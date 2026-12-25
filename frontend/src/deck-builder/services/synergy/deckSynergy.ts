/**
 * Deck-level "engine analysis": aggregate per-card synergy into producer↔payoff
 * balance per axis, surface lopsided engines (producers with no payoff, or
 * payoff-starved themes), and expose which cards are load-bearing for an axis
 * the deck is actually invested in (the hook the Optimize cut guard uses so it
 * never trims a strategy's own pieces). Pure + isomorphic.
 */
import { classifyCard, type CardSynergy } from './classify';
import { AXES, tribalMembership, type AxisKey } from './axes';
import { typeAxisMembership } from './typeAxes';
import type { CardLike } from './text';
import type { WinConCategory } from '../winConditions/types';

export interface AxisCard {
  name: string;
  reason: string;
}

export interface AxisSummary {
  axis: AxisKey;
  label: string;
  producers: AxisCard[];
  payoffs: AxisCard[];
  /** producers + payoffs — how much the deck commits to this axis. */
  total: number;
}

export interface DeckSynergy {
  /** Axes with at least one hit, busiest first. */
  axes: AxisSummary[];
  /** Axes the deck is genuinely built around (total ≥ INVEST_THRESHOLD). */
  invested: AxisKey[];
  /** Human-readable engine notes ("Tokens: 9 producers but no payoff"). */
  warnings: string[];
  headline: string;
  /** Creatures among the deck's nonland cards, 0 to 1 (what convoke spends). */
  creatureShare?: number;
}

/** A deck is "invested" in an axis once it runs this many producers+payoffs. */
export const INVEST_THRESHOLD = 5;
/** Lopsided thresholds for warnings. */
const LOPSIDED_MIN = 3;

/** A real engine: enough cards, and both halves present. */
export function isEngine(producers: number, payoffs: number): boolean {
  return producers + payoffs >= INVEST_THRESHOLD && producers >= 1 && payoffs >= 1;
}

/** Cards an engine needs before the deck page puts its name on the deck, and
 *  how many of them each half needs when the win path doesn't already point there. */
export const NAMED_ENGINE_MIN = 14;
const NAMED_HALF_MIN = 3;
/** Every deck runs lands and most ramp, so lands-matter is named by its payoffs. */
const NAMED_PAYOFF_MIN: Partial<Record<AxisKey, number>> = { landfall: 6 };

/** The engines a win path runs on. A path not listed points at none. */
export const PATH_AXES: Partial<Record<WinConCategory, readonly AxisKey[]>> = {
  'go-wide': ['tokens', 'tribal'],
  aristocrats: ['sacrifice'],
  voltron: ['equipment', 'auras'],
  poison: ['poison'],
  mill: ['mill'],
  burn: ['spellslinger'],
};

/**
 * The one engine the deck page names, or none. The counts come from reading each
 * card's text, so a name is given only on strong evidence: an engine the win
 * path runs on, or one with real numbers on both sides that dwarfs it. A
 * planeswalker pile that wins by poison is not "superfriends" (27 and 2), and
 * six cards out of ninety-nine are not an engine. A voltron commander is the
 * payoff of its own equipment and auras.
 */
export function namedEngine<
  T extends { axis: AxisKey; producers: number; payoffs: number; unnamed?: boolean },
>(axes: readonly T[] | undefined, win: WinConCategory | undefined): T | undefined {
  const path = (win && PATH_AXES[win]) || [];
  const big = (axes ?? [])
    .map((a) => (win === 'voltron' && path.includes(a.axis) ? { ...a, payoffs: a.payoffs + 1 } : a))
    // "Group hug" is a claim about intent the cards don't make: the same
    // every-player draws feed a punisher deck.
    .filter((a) => a.axis !== 'grouphug' && !a.unnamed)
    .filter((a) => isEngine(a.producers, a.payoffs) && a.producers + a.payoffs >= NAMED_ENGINE_MIN)
    .filter((a) => a.payoffs >= (NAMED_PAYOFF_MIN[a.axis] ?? 0))
    .sort((a, b) => b.producers + b.payoffs - (a.producers + a.payoffs));
  const onPath = big.find((a) => path.includes(a.axis));
  const strong = big.find((a) => Math.min(a.producers, a.payoffs) >= NAMED_HALF_MIN);
  const size = (a: T) => a.producers + a.payoffs;
  return onPath && (!strong || size(onPath) * 2 >= size(strong)) ? onPath : strong;
}

/** The axes as counts, the shape the persisted analysis keeps. */
export function axisCounts(axes: readonly AxisSummary[]) {
  return axes.map((a) => ({
    axis: a.axis,
    label: a.label,
    producers: cardCount(a.producers),
    payoffs: cardCount(a.payoffs),
  }));
}

/** Cards on one side of an axis: eight copies of one card are one card. */
export function cardCount(side: readonly { name: string }[]): number {
  return new Set(side.map((c) => c.name)).size;
}

const LABELS = new Map(AXES.map((a) => [a.key, a.label]));

/**
 * The deck page reads the same list from several places in one paint, so each
 * list of card objects is analyzed once. Callers only read the result.
 */
export function analyzeDeckSynergy(cards: CardLike[]): DeckSynergy {
  const key = cards.map(cardId).join();
  let hit = recent.get(key);
  if (!hit) {
    if (recent.size >= REMEMBERED_LISTS) recent.delete(recent.keys().next().value as string);
    recent.set(key, (hit = computeDeckSynergy(cards)));
  }
  return hit;
}

const REMEMBERED_LISTS = 16;
const recent = new Map<string, DeckSynergy>();
const cardIds = new WeakMap<CardLike, number>();
let nextCardId = 0;
function cardId(card: CardLike): number {
  let id = cardIds.get(card);
  if (id === undefined) cardIds.set(card, (id = nextCardId++));
  return id;
}

function computeDeckSynergy(cards: CardLike[]): DeckSynergy {
  const byAxis = new Map<AxisKey, AxisSummary>();
  const ensure = (axis: AxisKey): AxisSummary => {
    let s = byAxis.get(axis);
    if (!s) {
      s = { axis, label: LABELS.get(axis) ?? axis, producers: [], payoffs: [], total: 0 };
      byAxis.set(axis, s);
    }
    return s;
  };

  const classified = cards.map((card) => classifyCard(card));
  classified.forEach((cs) => {
    for (const p of cs.producers)
      ensure(p.axis).producers.push({ name: cs.name, reason: p.reason });
    for (const o of cs.payoffs) ensure(o.axis).payoffs.push({ name: cs.name, reason: o.reason });
  });
  // E511: the deck's members of the tribes its typal cards name are tribal
  // fuel, capped at the cards those payoffs sit on (tribalMembership).
  const membership = tribalMembership(
    cards.map((card, i) => ({ card, weight: 1, ...classified[i] }))
  );
  for (const m of membership.members) {
    ensure('tribal').producers.push({
      name: classified[m.index].name,
      reason: membership.reasonFor(m.tribe),
    });
  }

  // E531: the deck's enchantments, instants and sorceries, and lands are the
  // producers of the axes that read them, capped at those axes' payoffs.
  for (const m of typeAxisMembership(
    cards.map((card, i) => ({ card, weight: 1, ...classified[i] }))
  )) {
    ensure(m.axis).producers.push({ name: classified[m.index].name, reason: m.reason });
  }

  const axes = [...byAxis.values()]
    .map((s) => ({ ...s, total: s.producers.length + s.payoffs.length }))
    .sort((a, b) => b.total - a.total);

  // "Invested" = a real engine: enough total cards AND both halves present.
  // Requiring both halves stops payoff-heavy axes (spellslinger, enchantress)
  // from reading as an engine — and over-protecting — without their producers.
  const invested = axes
    .filter((s) => isEngine(s.producers.length, s.payoffs.length))
    .map((s) => s.axis);

  const warnings: string[] = [];
  for (const s of axes) {
    if (s.total < INVEST_THRESHOLD) continue;
    if (s.producers.length >= LOPSIDED_MIN && s.payoffs.length === 0) {
      warnings.push(`${s.label}: ${s.producers.length} producers but no payoff.`);
    } else if (s.payoffs.length >= LOPSIDED_MIN && s.producers.length <= 1) {
      warnings.push(
        `${s.label}: ${s.payoffs.length} payoffs but only ${s.producers.length} producer${s.producers.length === 1 ? '' : 's'}.`
      );
    }
  }

  // Name the axis that is an engine, not the busiest one: 12 enablers with no
  // payoff can outnumber it.
  const top = axes.find((s) => s.axis === invested[0]);
  const headline = !top
    ? 'No clear engine yet.'
    : `Primary engine: ${top.label} (${top.producers.length} producers / ${top.payoffs.length} payoffs).`;

  const typeLine = (c: CardLike) =>
    (c.card_faces?.[0]?.type_line ?? c.type_line ?? '').toLowerCase();
  const nonLand = cards.filter((c) => !/\bland\b/.test(typeLine(c)));
  const creatureShare =
    nonLand.length > 0
      ? nonLand.filter((c) => /\bcreature\b/.test(typeLine(c))).length / nonLand.length
      : 0;

  return { axes, invested, warnings, headline, creatureShare };
}

/**
 * Is this card load-bearing for an axis the deck is invested in? Used as a cut
 * guard — a token producer in a token deck must never be auto-trimmed, even at
 * low EDHREC inclusion.
 */
export function isLoadBearing(card: CardLike, deck: Pick<DeckSynergy, 'invested'>): boolean {
  if (deck.invested.length === 0) return false;
  const invested = new Set(deck.invested);
  const cs: CardSynergy = classifyCard(card);
  return (
    cs.producers.some((p) => invested.has(p.axis)) || cs.payoffs.some((o) => invested.has(o.axis))
  );
}
