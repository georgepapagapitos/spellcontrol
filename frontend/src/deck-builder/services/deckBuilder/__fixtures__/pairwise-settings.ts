// The setting domains the pairwise generation matrix covers
// (deckGenerator.pairwise.test-matrix.ts), and a small deterministic covering
// array over them: every value of every setting meets every value of every
// other setting in at least one row, where the code allows the pair at all.
//
// One-setting-at-a-time cases (deckGenerator.settings) never let two settings
// interact. Pairwise is the cheapest design that does: about 50 rows here
// against 3^4 * 4^7 * 6^4 * 2^5 for the full product.
import { rng } from '../deckObjective/validation';

export const PARAMS = {
  /** The fixture universe's mono-green, green-blue and colorless commanders. */
  commander: ['mono', 'simic', 'colorless'],
  format: ['commander', 'brawl', 'paupercommander'],
  /** 'none' = no collection passed; 'partial' carries its owned percent. */
  collection: ['none', 'full', 'available', 'partial', 'prefer', 'exclude'],
  ignoreOwned: ['off', 'budget', 'rarity'],
  bracket: ['all', '1', '2', '3', '4', '5'],
  budget: ['null', '0', '25', '100'],
  price: ['null', '1', '5'],
  gc: ['unlimited', 'none', '0', '1'],
  rarity: ['null', 'common', 'uncommon', 'rare'],
  salt: ['2', '0', '1', '3'],
  combos: ['1', '0', '2', '3'],
  brew: ['0.5', '0', '0.75', '1'],
  tempo: ['auto', 'aggressive-early', 'fast-tempo', 'balanced', 'midrange', 'late-game'],
  /** The store's defaults (37 lands, 15 nonbasic, not typed, so the land
   *  auto-tune runs), the format's floor with no nonbasics, its ceiling with
   *  every land a nonbasic. */
  lands: ['default', 'min', 'max'],
  arena: ['off', 'on'],
  tiny: ['off', 'on'],
  must: ['none', 'some'],
  /** 'withBasic' bans a basic land too. */
  bans: ['none', 'withBasic'],
  locks: ['none', '3'],
  buildAround: ['0', '1', '12'],
  mana: ['off', 'on'],
  /** A Partner pair: the row's commander with the blue Test Partner. */
  partner: ['none', 'pair'],
  /** Selected EDHREC themes. */
  themes: ['0', '1', '2'],
  budgetOption: ['any', 'budget', 'expensive'],
  permanents: ['off', 'on'],
  /** Temporary bans and must-includes (the regenerate-from-deck knobs). */
  temp: ['none', 'some'],
  /** An enabled preset ban list, as the customizer's format presets add one. */
  banList: ['none', 'preset'],
  /** The whole-deck search (E513), on in production; off is the fixture default. */
  search: ['off', 'on'],
} as const;

export type Param = keyof typeof PARAMS;
export type Row = { [P in Param]: (typeof PARAMS)[P][number] };

const NAMES = Object.keys(PARAMS) as Param[];

/** The defaults a row's name is a diff from: each domain's first value. */
export const DEFAULT_ROW = Object.fromEntries(NAMES.map((p) => [p, PARAMS[p][0]])) as Row;

/**
 * Pairs the code refuses: "ignore owned cards for budget/rarity" reads the
 * collection, so it means nothing with none passed, and "Skip my cards"
 * passes no owned pool (use-deck-generation.ts). An owned percent only exists
 * on 'partial', which carries it, so it needs no constraint of its own.
 */
export function conflicts(a: Param, av: string, b: Param, bv: string): boolean {
  const pair = (p: Param, pv: string, q: Param, qv: string) =>
    p === 'ignoreOwned' &&
    pv !== 'off' &&
    q === 'collection' &&
    (qv === 'none' || qv === 'exclude');
  return pair(a, av, b, bv) || pair(b, bv, a, av);
}

type Pair = string; // `${i}=${v}|${j}=${w}` with i < j

const pairKey = (i: number, v: string, j: number, w: string): Pair =>
  i < j ? `${i}=${v}|${j}=${w}` : `${j}=${w}|${i}=${v}`;

/** Every pair of values the constraints allow. */
export function allPairs(): Set<Pair> {
  const out = new Set<Pair>();
  for (let i = 0; i < NAMES.length; i++) {
    for (let j = i + 1; j < NAMES.length; j++) {
      for (const v of PARAMS[NAMES[i]]) {
        for (const w of PARAMS[NAMES[j]]) {
          if (!conflicts(NAMES[i], v, NAMES[j], w)) out.add(pairKey(i, v, j, w));
        }
      }
    }
  }
  return out;
}

function rowPairs(row: Row): Pair[] {
  const out: Pair[] = [];
  for (let i = 0; i < NAMES.length; i++) {
    for (let j = i + 1; j < NAMES.length; j++) {
      out.push(pairKey(i, row[NAMES[i]], j, row[NAMES[j]]));
    }
  }
  return out;
}

export function rowIsValid(row: Row): boolean {
  for (let i = 0; i < NAMES.length; i++) {
    for (let j = i + 1; j < NAMES.length; j++) {
      if (conflicts(NAMES[i], row[NAMES[i]], NAMES[j], row[NAMES[j]])) return false;
    }
  }
  return true;
}

/** The allowed pairs no row covers (empty for a complete array). */
export function uncoveredPairs(rows: readonly Row[]): Pair[] {
  const left = allPairs();
  for (const row of rows) for (const p of rowPairs(row)) left.delete(p);
  return [...left];
}

/**
 * A greedy pairwise covering array (the AETG scheme): each new row starts
 * from a pair nobody covers yet, fills the other settings with whichever value
 * covers the most uncovered pairs, and the best of `candidates` such rows is
 * kept. Deterministic for a seed.
 */
export function coveringArray(seed = 1, candidates = 24): Row[] {
  const rand = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const uncovered = allPairs();
  const rows: Row[] = [];
  while (uncovered.size > 0) {
    const open = [...uncovered];
    let best: { row: Row; gain: number } | null = null;
    for (let t = 0; t < candidates; t++) {
      const [left, right] = (t === 0 ? open[0] : pick(open)).split('|');
      const partial: Partial<Record<Param, string>> = {};
      for (const side of [left, right]) {
        const [i, v] = side.split('=');
        partial[NAMES[Number(i)]] = v;
      }
      const order = NAMES.filter((p) => partial[p] === undefined);
      for (let k = order.length - 1; k > 0; k--) {
        const r = Math.floor(rand() * (k + 1));
        [order[k], order[r]] = [order[r], order[k]];
      }
      for (const p of order) {
        const i = NAMES.indexOf(p);
        let top: string[] = [];
        let topGain = -1;
        for (const v of PARAMS[p]) {
          const set = NAMES.filter((q) => partial[q] !== undefined);
          if (set.some((q) => conflicts(p, v, q, partial[q]!))) continue;
          const gain = set.filter((q) =>
            uncovered.has(pairKey(i, v, NAMES.indexOf(q), partial[q]!))
          ).length;
          if (gain > topGain) [top, topGain] = [[v], gain];
          else if (gain === topGain) top.push(v);
        }
        partial[p] = pick(top);
      }
      const row = partial as Row;
      const gain = rowPairs(row).filter((x) => uncovered.has(x)).length;
      if (!best || gain > best.gain) best = { row, gain };
    }
    rows.push(best!.row);
    for (const p of rowPairs(best!.row)) uncovered.delete(p);
  }
  return rows;
}

/** Uniformly random valid rows: the fuzz tail past the covering array. */
export function fuzzRows(seed: number, count: number): Row[] {
  const rand = rng(seed);
  const rows: Row[] = [];
  while (rows.length < count) {
    const row = Object.fromEntries(
      NAMES.map((p) => [p, PARAMS[p][Math.floor(rand() * PARAMS[p].length)]])
    ) as Row;
    if (rowIsValid(row)) rows.push(row);
  }
  return rows;
}

/** A row's settings as a diff from DEFAULT_ROW, e.g. "simic brawl budget=25". */
export function rowName(row: Row): string {
  const diff = NAMES.filter((p) => row[p] !== DEFAULT_ROW[p]).map((p) =>
    p === 'commander' || p === 'format' ? row[p] : `${p}=${row[p]}`
  );
  return diff.length > 0 ? diff.join(' ') : 'defaults';
}
