import { describe, expect, it } from 'vitest';
import type { LeftOut } from '@/lib/coach/upgrade-plan';
import { declinedLandWhy } from './upgrade-plan-sheet-data';

const why = (cost?: number, better = true) =>
  declinedLandWhy({ better, against: { name: 'Breeding Pool', cost } } as LeftOut);

describe('why a dear land was left out', () => {
  it('gives the price of the land that beat it, and never $0.00 for one the person owns', () => {
    expect(why(9.64)).toBe('Little better here than Breeding Pool, $9.64.');
    expect(why(0)).toBe('Little better here than Breeding Pool, which you own.');
    expect(why(undefined, false)).toBe('No better here than Breeding Pool.');
  });
});
