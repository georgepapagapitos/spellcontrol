import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readSpeed, SPEED_MIN_RUNS, TURN_EXPECTATIONS, usableClock } from './speed';

// Real clocks: the assembly clock run over tournament cEDH lists and precons
// (calibration/fixtures/clock-signals.json).
const signals = JSON.parse(
  fs.readFileSync(new URL('../calibration/fixtures/clock-signals.json', import.meta.url), 'utf8')
) as Record<string, { clock: { runs: number; median: number; assembledBy: number[] } | null }>;
const real = Object.values(signals).filter((s) => s.clock);

describe('turn expectations', () => {
  it("are Wizards' December 14, 2026 setup turns", () => {
    expect(TURN_EXPECTATIONS).toEqual({ 1: 9, 2: 8, 3: 7, 4: 5, 5: 1 });
  });
});

describe('readSpeed', () => {
  it('reads "before turn 7" for Bracket 3 as the share assembled by turn 6', () => {
    const clock = { runs: 1000, assembledBy: [0, 0, 0.01, 0.05, 0.1, 0.15, 0.22, 0.4, 0.5, 0.6] };
    const r = readSpeed(clock, 3)!;
    expect(r).toMatchObject({
      bracket: 3,
      expectedTurn: 7,
      beforeTurn: 7,
      share: 0.22,
      runs: 1000,
    });
    expect(r.low).toBeLessThan(0.22);
    expect(r.high).toBeGreaterThan(0.22);
    expect(r.high - r.low).toBeLessThan(0.06);
  });

  it('reads Bracket 5 against turn 5 and says it expects nothing', () => {
    const r = readSpeed(
      { runs: 1000, assembledBy: [0, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8] },
      5
    )!;
    expect(r).toMatchObject({ expectedTurn: null, beforeTurn: 5, share: 0.3 });
  });

  it('has nothing to say without enough games or turns', () => {
    expect(readSpeed(null, 3)).toBeNull();
    expect(
      readSpeed({ runs: SPEED_MIN_RUNS - 1, assembledBy: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, 3)
    ).toBeNull();
    expect(readSpeed({ runs: 1000, assembledBy: [0, 0, 0] }, 3)).toBeNull();
    expect(usableClock(undefined)).toBe(false);
  });

  it('reads every real clock: monotone shares, an interval around each', () => {
    expect(real.length).toBeGreaterThan(40);
    for (const s of real) {
      const c = s.clock!;
      for (let t = 1; t < c.assembledBy.length; t++) {
        expect(c.assembledBy[t]).toBeGreaterThanOrEqual(c.assembledBy[t - 1]);
      }
      for (const b of [1, 2, 3, 4, 5]) {
        const r = readSpeed(c, b)!;
        expect(r.low).toBeLessThanOrEqual(r.share + 1e-9);
        expect(r.high).toBeGreaterThanOrEqual(r.share - 1e-9);
      }
    }
  });
});
