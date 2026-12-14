// The pairwise matrix's covering array (__fixtures__/pairwise-settings.ts):
// complete, valid and deterministic, checked against a brute-force pair walk
// that shares no code with the generator's own bookkeeping.
import { describe, expect, it } from 'vitest';
import {
  PARAMS,
  conflicts,
  coveringArray,
  fuzzRows,
  rowIsValid,
  rowName,
  uncoveredPairs,
  type Param,
} from './__fixtures__/pairwise-settings';

const NAMES = Object.keys(PARAMS) as Param[];

describe('the pairwise covering array', () => {
  const rows = coveringArray();

  it('covers every pair of values the constraints allow (brute force)', () => {
    const missing: string[] = [];
    for (const a of NAMES) {
      for (const b of NAMES) {
        if (a >= b) continue;
        for (const av of PARAMS[a]) {
          for (const bv of PARAMS[b]) {
            if (conflicts(a, av, b, bv)) continue;
            if (!rows.some((r) => r[a] === av && r[b] === bv))
              missing.push(`${a}=${av} ${b}=${bv}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
    expect(uncoveredPairs(rows)).toEqual([]);
  });

  it('holds no row the constraints refuse, and no duplicate row', () => {
    expect(rows.filter((r) => !rowIsValid(r))).toEqual([]);
    expect(new Set(rows.map(rowName)).size).toBe(rows.length);
  });

  it('is the same array every run, and stays near the 6 x 6 lower bound', () => {
    expect(coveringArray().map(rowName)).toEqual(rows.map(rowName));
    expect(rows.length).toBeGreaterThanOrEqual(36);
    expect(rows.length).toBeLessThanOrEqual(60);
  });

  it('draws valid, reproducible fuzz rows from a seed', () => {
    const a = fuzzRows(7, 20);
    expect(a.every(rowIsValid)).toBe(true);
    expect(fuzzRows(7, 20)).toEqual(a);
    expect(fuzzRows(8, 20)).not.toEqual(a);
  });
});
