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

/** The engine the deck page names: the busiest axis that is one, or none. */
export function primaryEngine<T extends { producers: number; payoffs: number }>(
  axes: readonly T[] | undefined
): T | undefined {
  return axes?.find((a) => isEngine(a.producers, a.payoffs));
}

/**
 * The word an engine's own two numbers earn: "lopsided" when one side is under
 * a fifth of the other (or a lone enabler carries 3 payoffs), "balanced" when
 * the smaller side is at least a third of the larger, otherwise no word.
 */
export function axisBalance(producers: number, payoffs: number): 'balanced' | 'lopsided' | null {
  const small = Math.min(producers, payoffs);
  const large = Math.max(producers, payoffs);
  if (small * 5 < large || (producers <= 1 && payoffs >= LOPSIDED_MIN)) return 'lopsided';
  return small > 0 && small * 3 >= large ? 'balanced' : null;
}

const LABELS = new Map(AXES.map((a) => [a.key, a.label]));

export function analyzeDeckSynergy(cards: CardLike[]): DeckSynergy {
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
