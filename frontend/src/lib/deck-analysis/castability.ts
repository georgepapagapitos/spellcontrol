import type { ScryfallCard } from '@/deck-builder/types';
import {
  classifyManaCard,
  compileManaDeck,
  evaluateManabase,
  identityMask,
  MANA_SYMBOLS,
  type ManaCard,
  type ManaCost,
  type ManaDeck,
  type ManaSimOptions,
  type CardCastability,
  type ManaSymbol,
  type ManaSimResult,
} from '@/lib/mana-sim';
import { couldMakeColor } from './color-makers';
import { simulateManaDeckSteps } from '@/lib/mana-sim/engine';
import { unjudgedCost } from './unjudged-cost';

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

/** 2,500 keeps a run as quick as 4,000 were before the games read open colors. */
export const CASTABILITY_GAMES = 2500;

/** What the deck page asks of the simulator that the deck generator doesn't. */
const DECK_PAGE = { deckPage: true } as const;

const unjudgedNames = (...lists: ReadonlyArray<readonly ScryfallCard[]>): Set<string> =>
  new Set(lists.flatMap((list) => list.filter(unjudgedCost).map((c) => c.name)));

const read = new WeakMap<ScryfallCard, string>();

/** Everything the simulation reads off one card. */
function readingOf(card: ScryfallCard): string {
  let out = read.get(card);
  if (out === undefined) {
    const { name, mana_cost, cmc, type_line, oracle_text, keywords, layout } = card;
    const { colors, color_identity, produced_mana, card_faces } = card;
    const faces = card_faces?.map((f) => [
      f.name,
      f.mana_cost,
      f.type_line,
      f.oracle_text,
      f.colors,
    ]);
    out = JSON.stringify([
      [name, mana_cost, cmc, type_line, oracle_text, keywords, layout],
      [colors, color_identity, produced_mana, faces],
    ]);
    read.set(card, out);
  }
  return out;
}

/** The key of a report: a card that reads differently (backfilled data) is a new list. */
export function castabilityKey(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): string {
  return [...commanders.map(readingOf), '', ...library.map(readingOf).sort()].join('|');
}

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
  /** Colors some spell needs and no card could make. Undefined while any card's text is missing: nothing is claimed either way. */
  unsourced?: ManaSymbol[];
  /** Spells not measured because what you pay for them varies (`unjudgedCost`). */
  leftOut?: number;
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
  // Offline rows saved on a device have no text field on a card with no rules
  // text. A real card (oracle id and type line) without one is textless.
  const unread = (c: ScryfallCard) =>
    !c.type_line ||
    (c.oracle_text == null && !c.oracle_id && !c.card_faces?.some((f) => f.oracle_text != null));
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
  const result = evaluateManabase({ commanders, library }, { games, ...DECK_PAGE }, DECK_PAGE);
  return castabilityReport(result, unjudgedNames(commanders, library), [...commanders, ...library]);
}

/** Milliseconds of simulation per slice, checked between turns. */
const SLICE_MS = 6;

const yieldToBrowser = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * {@link analyzeCastability} run in slices that hand the main thread back
 * every few milliseconds. The games are ~150 ms at full speed and well over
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
  const deck = compileManaDeck({ commanders, library }, DECK_PAGE);
  const result = await simulateSliced(deck, { games }, isCancelled);
  return (
    result &&
    castabilityReport(result, unjudgedNames(commanders, library), [...commanders, ...library])
  );
}

/** One deck-page run in slices; null once cancelled. */
export async function simulateSliced(
  deck: ManaDeck,
  options: ManaSimOptions,
  isCancelled: () => boolean
): Promise<ManaSimResult | null> {
  const slice = { until: 0 };
  const steps = simulateManaDeckSteps(deck, { ...options, ...DECK_PAGE, budget: slice });
  let step: IteratorResult<void, ManaSimResult>;
  do {
    if (isCancelled()) return null;
    slice.until = performance.now() + SLICE_MS;
    step = steps.next();
    if (!step.done) await yieldToBrowser();
  } while (!step.done);
  return isCancelled() ? null : step.value;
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
  unjudged: Set<string>,
  deck: readonly ScryfallCard[]
): CastabilityReport {
  const allRows = [
    ...result.commanders.map((r) => ({ r, commander: true })),
    ...result.cards.map((r) => ({ r, commander: false })),
  ].filter(({ r }) => r.onCurveGivenMana !== null);
  const measuredRows = allRows.filter(({ r }) => !unjudged.has(r.name));
  const measured = new Set(measuredRows.map(({ r }) => r.name));
  // The deck's average over the library spells that can be judged, per copy.
  let sum = 0;
  let copies = 0;
  for (const { r, commander } of measuredRows) {
    if (commander) continue;
    sum += (r.onCurveGivenMana as number) * r.copies;
    copies += r.copies;
  }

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
    average: copies > 0 ? sum / copies : null,
    under,
    atBar,
    tightSymbol,
    // A spell left out still needs its color pips: Treasure Cruise with no blue
    // source is a blue problem whatever its generic cost comes to.
    starved: starvedColors(allRows.map(({ r }) => r)),
    unsourced: unsourcedColors(
      allRows.map(({ r }) => r),
      deck
    ),
    leftOut: [...unjudged].filter((name) => !measured.has(name)).length,
  };
}

/** The last deck's answers by candidate reading, so a new list measures only what is new. */
let asked: { deck: string; rows: Map<string, CastabilityRow | null> } | null = null;

/**
 * Which candidate cards would clearly miss their bar if added to this deck.
 *
 * One simulation of the current deck answers every candidate: a candidate's
 * cost rides the same games as a probe, so the price is one run however long
 * the list, and adding one card to a hundred barely moves the mana base. The
 * deck is not rebuilt per candidate (a run each is seconds per list), so
 * a candidate that is itself a mana source reads against the base without it.
 * A candidate already answered for this deck is not measured again, and the
 * run is sliced like the report. Resolves null once `isCancelled` turns true.
 *
 * Only clear misses come back, by the same interval rule as the Color panel.
 * `library` holds one entry per copy, commanders excluded.
 */
export async function candidateShortfalls(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[],
  candidates: readonly ScryfallCard[],
  isCancelled: () => boolean = () => false,
  games = CASTABILITY_GAMES
): Promise<Map<string, CastabilityRow> | null> {
  const deck = `${games}|${castabilityKey(commanders, library)}`;
  if (asked?.deck !== deck) asked = { deck, rows: new Map() };
  const { rows } = asked;
  const identity = identityMask(commanders);
  const probed: { key: string; mana: ManaCard; cost: ManaCost }[] = [];
  for (const card of candidates) {
    const key = readingOf(card);
    if (rows.has(key)) continue;
    const mana = classifyManaCard(card, identity);
    if (mana.cost && !mana.landCard && !unjudgedCost(card))
      probed.push({ key, mana, cost: mana.cost });
  }
  if (probed.length > 0) {
    const result = await simulateSliced(
      compileManaDeck({ commanders, library }, DECK_PAGE),
      { games, probes: probed.map((p) => p.cost), probeCards: probed.map((p) => p.mana) },
      isCancelled
    );
    if (!result) return null;
    result.probes.forEach((r, i) => {
      rows.set(probed[i].key, clearlyUnder(r, result.games) ? toRow(r, false) : null);
    });
  }
  const out = new Map<string, CastabilityRow>();
  for (const card of candidates) {
    const row = rows.get(readingOf(card));
    // A probe row is named by its cost; the caller reads it by the card's name.
    if (row) out.set(card.name, row);
  }
  return out;
}
