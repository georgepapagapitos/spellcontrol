import type { ScryfallCard } from '@/deck-builder/types';
import {
  classifyManaCard,
  compileManaDeck,
  evaluateManabase,
  identityMask,
  MANA_SYMBOLS,
  simulateManaDeck,
  type ManaCost,
  type CardCastability,
  type ManaSymbol,
  type ManaSimResult,
} from '@/lib/mana-sim';
import { couldMakeColor } from './color-makers';
import { simulateManaDeckSteps } from '@/lib/mana-sim/engine';

/**
 * "Can I cast my spells?" per card, for the Color panel: which spells miss
 * Frank Karsten's bar for having their colors on curve, and which color is
 * to blame.
 *
 * The rate is the simulator's `onCurveGivenMana`: of the games with enough
 * mana on the card's turn, the share that also had the right colors. Not
 * having six lands on turn six is a land-count question, not a color one, so
 * it stays out.
 *
 * A card is listed as under the bar only when the whole 95% interval sits
 * under it. A six-drop is measured only in the games that reached six mana,
 * a few hundred of them, so its point estimate moves a point or two between
 * runs. Measured on a real 100-card list at 500 / 1,000 / 2,000 / 4,000
 * games, the raw "under the bar" count read 13 / 1 / 2 / 5. A list built on
 * point estimates would reshuffle on every edit. Cards under on the point
 * estimate but inside the noise are "at the bar" instead.
 */

export const CASTABILITY_GAMES = 4000;

/** How each mana type reads in a sentence. */
export const SYMBOL_WORD: Record<ManaSymbol, string> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
  C: 'colorless',
};

/** Two-sided 95%. */
const Z = 1.96;

export interface CastabilityRow {
  name: string;
  cost: string;
  mv: number;
  /** P(the colors are there on curve | the mana is there), 0–1. */
  rate: number;
  /** Karsten's bar for this mana value, 0–1. */
  bar: number;
  /** The mana type short most often, with its share of the measured games. */
  short: { symbol: ManaSymbol; share: number } | null;
  commander: boolean;
}

export interface CastabilityReport {
  games: number;
  /** Spells measured, commanders included. */
  measured: number;
  /** The deck's average rate, each copy weighing one. Null when nothing was measured. */
  average: number | null;
  /** Clearly under the bar, largest gap first. */
  under: CastabilityRow[];
  /** Under on the point estimate, within the noise. */
  atBar: CastabilityRow[];
  /** The mana type behind most of `under`; null when nothing is under. */
  tightSymbol: ManaSymbol | null;
  /** Colors whose own cards mostly can't be cast for want of them. */
  starved: ManaSymbol[];
  /** Colors some spell needs and nothing in the deck produces. */
  /** Undefined while any card's text is missing: nothing is claimed either way. */
  unsourced?: ManaSymbol[];
}

/** Upper end of the Wilson score interval for `p` measured over `n` trials. */
export function wilsonUpper(p: number, n: number, z = Z): number {
  if (n <= 0) return 1;
  const z2 = z * z;
  const center = p + z2 / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.min(1, (center + spread) / (1 + z2 / n));
}

/**
 * Games behind a card's `onCurveGivenMana`, recovered from the rates the
 * engine reports: onCurve = hits ÷ games and onCurveGivenMana = hits ÷ n.
 * The engine's Karsten test reads its standard error the same way.
 */
function samplesOf(row: CardCastability, games: number): number {
  const given = row.onCurveGivenMana ?? 0;
  if (given <= 0) return games;
  return (games * (row.onCurve ?? 0)) / given;
}

function toRow(row: CardCastability, commander: boolean): CastabilityRow {
  let short: CastabilityRow['short'] = null;
  for (const symbol of MANA_SYMBOLS) {
    const share = row.shortBy[symbol] ?? 0;
    if (share > 0 && (!short || share > short.share)) short = { symbol, share };
  }
  return {
    name: row.name,
    cost: row.cost,
    mv: row.mv,
    rate: row.onCurveGivenMana ?? 0,
    bar: row.karstenBar,
    short,
    commander,
  };
}

const pct = (x: number): number => Math.round(x * 100);

/**
 * Whether a measured card clearly misses its bar: under it on the rounded
 * numbers (rounded equal reads as "95% · needs 95%", a failure that looks like
 * a bug) and with the whole 95% interval under it (a shortfall inside the
 * interval may not be there at all).
 */
function clearlyUnder(r: CardCastability, games: number): boolean {
  const rate = r.onCurveGivenMana;
  if (rate === null || rate >= r.karstenBar) return false;
  return pct(rate) < pct(r.karstenBar) && wilsonUpper(rate, samplesOf(r, games)) < r.karstenBar;
}

/**
 * Commander text that changes what spells cost: blitz (Henzie, "its mana cost
 * minus {2}"), a flat reduction, "less to cast". The simulator pays printed
 * costs, so the panel names the commander in its scope line.
 */
const COST_CHANGE = /\bblitz\b|\bcosts? \{[^}]+\} less\b|\bless to cast\b/i;

/** The first commander whose text changes spell costs, by name; null when none does. */
export function costChangingCommander(commanders: readonly ScryfallCard[]): string | null {
  for (const c of commanders) {
    const text = c.oracle_text ?? c.card_faces?.map((f) => f.oracle_text ?? '').join('\n') ?? '';
    if (COST_CHANGE.test(text)) return c.name;
  }
  return null;
}

/** Under this share of games with the colors on time, the mana doesn't support the deck. */
export const CASTABLE_FLOOR = 0.75;

/** A color is starved when its cards, on average, lack it in this share of the
 *  games that had the mana. Ordinary decks stay under a quarter. */
const STARVED_SHARE = 0.5;

/** A mana symbol as copy: "blue". */
export function colorWord(symbol: ManaSymbol): string {
  return { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless' }[symbol];
}

/** Colors a spell needs and no card in the deck could make, by any means. */
function unsourcedColors(
  rows: readonly CardCastability[],
  deck: readonly ScryfallCard[]
): ManaSymbol[] | undefined {
  const unread = (c: ScryfallCard) =>
    !c.type_line || (c.oracle_text == null && !c.card_faces?.some((f) => f.oracle_text != null));
  if (deck.some(unread)) return undefined;
  return MANA_SYMBOLS.filter(
    (symbol) =>
      symbol !== 'C' &&
      rows.some((r) => r.cost.includes(`{${symbol}}`)) &&
      !deck.some((c) => couldMakeColor(c, symbol))
  );
}

/** Colors whose own cards are far below their bar, or have no source at all.
 *  Read per color: a deck average hides six blue cards behind sixty red ones.
 *  One hard card ({U}{U}{U} on six Islands) is not a short color. */
function starvedColors(rows: readonly CardCastability[]): ManaSymbol[] {
  return MANA_SYMBOLS.filter((symbol) => {
    let copies = 0;
    let lacked = 0;
    let struggling = 0;
    let unsourced = false;
    for (const r of rows) {
      if (symbol === 'C' || !r.cost.includes(`{${symbol}}`)) continue;
      copies += r.copies;
      const share = r.shortBy[symbol] ?? 0;
      lacked += r.copies * share;
      if (share > STARVED_SHARE) struggling++;
      if (share > 0.99) unsourced = true;
    }
    return copies > 0 && lacked / copies > STARVED_SHARE && (struggling > 1 || unsourced);
  });
}

/**
 * The colors any screen may call short: one whose own cards are starved of it,
 * and the one behind the misses when the deck as a whole casts badly. A few late
 * spells in a deck that casts on time are listed under Castable on curve, not
 * flagged: flagging every such color lit 16 of 21 ordinary decks.
 */
export function shortColorSymbols(report: CastabilityReport): Set<string> {
  const short = report.average !== null && report.average < CASTABLE_FLOOR;
  return new Set([...report.starved, ...(short && report.tightSymbol ? [report.tightSymbol] : [])]);
}

/**
 * Simulate the deck and sort its spells against the bar. `library` holds one
 * entry per copy, commanders excluded.
 */
export function analyzeCastability(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[],
  games = CASTABILITY_GAMES
): CastabilityReport {
  return castabilityReport(evaluateManabase({ commanders, library }, { games }), [
    ...commanders,
    ...library,
  ]);
}

/** Milliseconds of simulation per slice, checked between turns. */
const SLICE_MS = 6;

const yieldToBrowser = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * {@link analyzeCastability} run in slices that hand the main thread back
 * every few milliseconds. 4,000 games are ~150 ms at full speed and well over
 * half a second on a mid-range phone, and as one task they blocked every tap
 * on the deck page while they ran. The games are the same (each draws from
 * its seed and index, and a yield changes no state), so the report is too.
 * Resolves null once `isCancelled` turns true.
 */
export async function analyzeCastabilitySliced(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[],
  isCancelled: () => boolean,
  games = CASTABILITY_GAMES
): Promise<CastabilityReport | null> {
  const slice = { until: 0 };
  const steps = simulateManaDeckSteps(compileManaDeck({ commanders, library }), {
    games,
    budget: slice,
  });
  let step: IteratorResult<void, ManaSimResult>;
  do {
    if (isCancelled()) return null;
    slice.until = performance.now() + SLICE_MS;
    step = steps.next();
    if (!step.done) await yieldToBrowser();
  } while (!step.done);
  return isCancelled() ? null : castabilityReport(step.value, [...commanders, ...library]);
}

/** The Color panel's castability read, simulated once and only if asked, in
 *  slices: as one task its games block every tap on the deck page. */
export function colorMissReader(
  commanders: ScryfallCard[],
  library: ScryfallCard[]
): (color: string) => Promise<boolean> {
  let short: Promise<Set<string>> | null = null;
  return async (color) => {
    short ??= sharedCastability(commanders, library).then(shortColorSymbols);
    return (await short).has(color);
  };
}

const CACHED_LISTS = 8;
const reports = new Map<string, Promise<CastabilityReport>>();

/** What the report reads off a list (cost, production, text, types, keywords):
 *  a backfilled card is a new list. */
export function castabilityKey(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): string {
  const read = (c: ScryfallCard) =>
    [
      c.name,
      c.mana_cost,
      c.produced_mana?.join(''),
      c.type_line,
      c.oracle_text ?? c.card_faces?.map((f) => f.oracle_text).join(' '),
      c.keywords?.join(' '),
    ].join(' ');
  return [...commanders.map(read), '', ...library.map(read).sort()].join('|');
}

/** One sliced simulation per card list, shared by the checks, the Color panel
 *  and the Coach, so they read one answer and it is worked out once. */
export function sharedCastability(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): Promise<CastabilityReport> {
  const key = castabilityKey(commanders, library);
  let report = reports.get(key);
  if (!report) {
    if (reports.size >= CACHED_LISTS) reports.delete(reports.keys().next().value as string);
    report = analyzeCastabilitySliced(
      commanders,
      library,
      () => false
    ) as Promise<CastabilityReport>;
    reports.set(key, report);
  }
  return report;
}

function castabilityReport(
  result: ManaSimResult,
  deck: readonly ScryfallCard[]
): CastabilityReport {
  const measuredRows = [
    ...result.commanders.map((r) => ({ r, commander: true })),
    ...result.cards.map((r) => ({ r, commander: false })),
  ].filter(({ r }) => r.onCurveGivenMana !== null);

  const under: CastabilityRow[] = [];
  const atBar: CastabilityRow[] = [];
  for (const { r, commander } of measuredRows) {
    const rate = r.onCurveGivenMana ?? 0;
    if (rate >= r.karstenBar) continue;
    const row = toRow(r, commander);
    const clear = clearlyUnder(r, result.games);
    (clear ? under : atBar).push(row);
  }
  under.sort((a, b) => b.bar - b.rate - (a.bar - a.rate) || a.name.localeCompare(b.name));
  atBar.sort((a, b) => a.name.localeCompare(b.name));

  // The type behind the shortfall: each listed card's short shares, summed.
  const blame = new Map<ManaSymbol, number>();
  for (const row of under) {
    if (row.short)
      blame.set(row.short.symbol, (blame.get(row.short.symbol) ?? 0) + row.short.share);
  }
  let tightSymbol: ManaSymbol | null = null;
  for (const [symbol, weight] of blame) {
    if (!tightSymbol || weight > (blame.get(tightSymbol) ?? 0)) tightSymbol = symbol;
  }

  return {
    games: result.games,
    measured: measuredRows.length,
    average: result.castability.onCurveGivenMana,
    under,
    atBar,
    tightSymbol,
    starved: starvedColors(measuredRows.map(({ r }) => r)),
    unsourced: unsourcedColors(
      measuredRows.map(({ r }) => r),
      deck
    ),
  };
}

/**
 * Which candidate cards would clearly miss their bar if added to this deck.
 *
 * One simulation of the current deck answers every candidate: a candidate's
 * cost rides the same games as a probe, so the price is one run however long
 * the list, and adding one card to a hundred barely moves the mana base. The
 * deck is not rebuilt per candidate (4,000 games each is seconds per list), so
 * a candidate that is itself a mana source reads against the base without it.
 *
 * Only clear misses come back, by the same interval rule as the Color panel.
 * `library` holds one entry per copy, commanders excluded.
 */
export function candidateShortfalls(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[],
  candidates: readonly ScryfallCard[],
  games = CASTABILITY_GAMES
): Map<string, CastabilityRow> {
  const identity = identityMask(commanders);
  const probed: { card: ScryfallCard; cost: ManaCost }[] = [];
  for (const card of candidates) {
    const mana = classifyManaCard(card, identity);
    if (mana.cost && !mana.landCard) probed.push({ card, cost: mana.cost });
  }
  const out = new Map<string, CastabilityRow>();
  if (probed.length === 0) return out;
  const result = simulateManaDeck(compileManaDeck({ commanders, library }), {
    games,
    probes: probed.map((p) => p.cost),
  });
  result.probes.forEach((r, i) => {
    if (clearlyUnder(r, result.games)) out.set(probed[i].card.name, toRow(r, false));
  });
  return out;
}
