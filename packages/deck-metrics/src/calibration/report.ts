/**
 * The calibration report: every number the benchmark gates on, as text. Printed
 * by `npm run calibrate` (CALIBRATION_REPORT=1), never by a plain test run.
 */
import { floorOf, type BracketEstimation, type ClockSignal } from '../index';
import {
  agreement,
  baselines,
  disagreementCause,
  type Agreement,
  type Bench,
  type CorpusDeck,
  type Interval,
} from './benchmark';

export interface Row {
  deck: CorpusDeck;
  est: BracketEstimation;
}

export function runCorpus(bench: Bench, decks: readonly CorpusDeck[]): Row[] {
  return decks.map((deck) => ({ deck, est: bench.estimate(bench.state(deck)) }));
}

export interface SetReport {
  set: string;
  agreement: Agreement;
  buckets: Record<string, string[]>;
}

export function reportSet(set: string, rows: readonly Row[]): SetReport {
  // A label known only as "at most 4" (ruling D7) has no exact answer to match.
  const mine = rows.filter((r) => r.deck.set === set && r.deck.labelAtMost === undefined);
  const buckets: Record<string, string[]> = {};
  for (const { deck, est } of mine) {
    if (est.bracket === deck.label) continue;
    const cause = disagreementCause(deck, est, deck.label);
    (buckets[cause] ??= []).push(`${deck.name}: ${est.bracket} vs ${deck.label}`);
  }
  return {
    set,
    agreement: agreement(mine.map((r) => ({ label: r.deck.label, predicted: r.est.bracket }))),
    buckets,
  };
}

/**
 * A bracket read under the October 2025 scheme (ScrollVault's library, an
 * owner's declared bracket), in today's: old 4 and 5 are 5, and old 3 could be
 * a new 2, 3 or 4, so it is `null` here (ruling D7: kept out of exact
 * agreement, counted as "<=4 agreement" by {@link atMostFourAgreement}).
 */
export function legacyLabel(bracket: number): number | null {
  if (bracket >= 4) return 5;
  return bracket === 3 ? null : bracket;
}

/** Decks whose legacy label was 3: how many we read at Bracket 4 or below. */
export function atMostFourAgreement(
  rows: readonly Row[],
  legacy: (r: Row) => number | undefined
): { n: number; atMostFour: number } {
  const mine = rows.filter((r) => legacy(r) === 3);
  return { n: mine.length, atMostFour: mine.filter((r) => r.est.bracket <= 4).length };
}

/**
 * Ours against ScrollVault's precon brackets, with every disagreement bucketed.
 * ScrollVault's library was read under the October 2025 scheme, so its
 * brackets are mapped by {@link legacyLabel}, and its 3s are left out here.
 */
export function reportScrollVault(rows: readonly Row[]): SetReport {
  const mine = rows.filter(
    (r) => r.deck.scrollvault && legacyLabel(r.deck.scrollvault.bracket) !== null
  );
  const buckets: Record<string, string[]> = {};
  for (const { deck, est } of mine) {
    const sv = legacyLabel(deck.scrollvault!.bracket)!;
    if (est.bracket === sv) continue;
    const cause = disagreementCause(deck, est, sv, 'scrollvault');
    (buckets[cause] ??= []).push(
      `${deck.name}: ours ${est.bracket}, ScrollVault ${sv}, label ${deck.label} (${deck.scrollvault!.url})`
    );
  }
  return {
    set: 'scrollvault',
    agreement: agreement(
      mine.map((r) => ({
        label: legacyLabel(r.deck.scrollvault!.bracket)!,
        predicted: r.est.bracket,
      }))
    ),
    buckets,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ci = (i: Interval) => `[${pct(i.low)}, ${pct(i.high)}]`;

/** Estimator against both constant baselines, as table rows. */
export function baselineRows(a: Agreement): string[] {
  const b = baselines(a.perLabel);
  const row = (name: string, exact: number, within: number) =>
    `| ${name} | ${pct(exact / b.n)} | ${pct(within / b.n)} |`;
  return [
    '| predictor | exact | within one |',
    '|---|---|---|',
    row('estimator', a.exact, a.withinOne),
    row('always B3', b.alwaysB3.exact, b.alwaysB3.withinOne),
    row(`always B${b.majority.predicts} (majority)`, b.majority.exact, b.majority.withinOne),
  ];
}

/** Every deck with a label, pooled: the headline beside the baselines. */
export function reportAll(rows: readonly Row[]): SetReport {
  const exact = rows.filter((r) => r.deck.labelAtMost === undefined);
  return {
    set: 'all',
    agreement: agreement(exact.map((r) => ({ label: r.deck.label, predicted: r.est.bracket }))),
    buckets: {},
  };
}

/** One table: a source per row, estimator and baselines side by side. */
export function formatSources(reports: readonly SetReport[]): string {
  const cell = (x: number, n: number) => pct(x / n);
  return [
    '## Accuracy by source (exact / within one)',
    '',
    '| source | n | per class | estimator | always B3 | majority |',
    '|---|---|---|---|---|---|',
    ...reports.map(({ set, agreement: a }) => {
      const b = baselines(a.perLabel);
      const classes = a.perLabel.map((c) => `B${c.label}:${c.n}`).join(' ');
      return `| ${set} | ${a.n} | ${classes} | ${cell(a.exact, a.n)} / ${cell(a.withinOne, a.n)} | ${cell(b.alwaysB3.exact, b.n)} / ${cell(b.alwaysB3.withinOne, b.n)} | B${b.majority.predicts}: ${cell(b.majority.exact, b.n)} / ${cell(b.majority.withinOne, b.n)} |`;
    }),
  ].join('\n');
}

export function formatSet(r: SetReport): string {
  const a = r.agreement;
  const lines = [
    `## ${r.set}: ${a.exact}/${a.n} exact (${pct(a.exact / a.n)}, bootstrap ${ci(a.exactBootstrap)}), ${a.withinOne}/${a.n} within one`,
    '',
    ...baselineRows(a),
    '',
    '| label | n | exact | rate | bootstrap 95% | Wilson 95% |',
    '|---|---|---|---|---|---|',
    ...a.perLabel.map(
      (c) =>
        `| B${c.label} | ${c.n} | ${c.exact} | ${pct(c.rate)} | ${ci(c.bootstrap)} | ${ci(c.wilson)} |`
    ),
    '',
    'Confusion (rows: label, columns: estimate)',
    '',
    '| | B1 | B2 | B3 | B4 | B5 |',
    '|---|---|---|---|---|---|',
    ...Object.entries(a.confusion).map(
      ([label, row]) => `| B${label} | ${[1, 2, 3, 4, 5].map((p) => row[p] ?? 0).join(' | ')} |`
    ),
  ];
  const causes = Object.entries(r.buckets).sort((x, y) => y[1].length - x[1].length);
  if (causes.length) {
    lines.push('', 'Disagreements by cause');
    for (const [cause, decks] of causes) {
      lines.push('', `- ${cause} (${decks.length})`, ...decks.map((d) => `  - ${d}`));
    }
  }
  return lines.join('\n');
}

/** Where every precon's estimate comes from, for the soft-score headroom check. */
export function softHeadroom(rows: readonly Row[], set: string): { max: number; deck: string } {
  let max = -1;
  let deck = '';
  for (const r of rows) {
    if (r.deck.set !== set || r.est.bracket > floorOf(r.est.hardFloors)) continue;
    if (r.est.softScore > max) [max, deck] = [r.est.softScore, r.deck.name];
  }
  return { max, deck };
}

// ── Speed signal ────────────────────────────────────────────────────────────

/** `clock-signals.json`: the assembly clock run over each corpus deck (see
 *  frontend/src/lib/mana-sim/clock-signals.live.test.ts). `clock` is null for a
 *  deck with no modeled win path (generic combat, strategic plans). */
export type ClockSignals = Record<
  string,
  { category: string | null; clock: (ClockSignal & { median: number }) | null }
>;

/**
 * Where the clock exists and what it reads: per source and label, the decks
 * with a modeled win path and their mean share assembled before turn 6. This is
 * the input a future soft-score weight would be measured on: a weight was
 * tried at 0 to 30 points (2026-10-25) and moved no bracket, so none ships.
 */
export function formatClockCoverage(rows: readonly Row[], signals: ClockSignals): string {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.deck.set} B${r.deck.label}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const lines = [
    '## Clock coverage',
    '',
    '| group | decks | with a clock | mean share before turn 6 |',
    '|---|---|---|---|',
  ];
  for (const [key, rs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const shares = rs.flatMap((r) => {
      const c = signals[r.deck.id]?.clock;
      return c ? [c.assembledBy[5] ?? 0] : [];
    });
    const mean = shares.length ? shares.reduce((x, y) => x + y, 0) / shares.length : null;
    lines.push(
      `| ${key} | ${rs.length} | ${shares.length} | ${mean === null ? 'n/a' : pct(mean)} |`
    );
  }
  return lines.join('\n');
}
