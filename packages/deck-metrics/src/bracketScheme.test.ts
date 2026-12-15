import { describe, expect, it } from 'vitest';
import {
  asBracketScheme,
  legacyBracketMap,
  BRACKET_SCHEME,
  DECEMBER_2026_BRACKET_SCHEME,
  LEGACY_BRACKET_SCHEME,
  normalizeBracket,
  normalizeEstimatedBracket,
  stampEstimate,
  normalizeStatedBracket,
  normalizeTargetBracket,
} from './bracketScheme';

const OLD = LEGACY_BRACKET_SCHEME;
const NEW = DECEMBER_2026_BRACKET_SCHEME;

describe('BRACKET_SCHEME', () => {
  // Flipped with the December 2026 bracket names and rules (E1153 PR 2), so
  // every legacy 4 now reads as 5.
  it('is the December 2026 scheme', () => {
    expect(BRACKET_SCHEME).toBe(NEW);
  });
});

describe('asBracketScheme', () => {
  it('keeps the two known schemes and drops anything else', () => {
    expect(asBracketScheme(OLD)).toBe(OLD);
    expect(asBracketScheme(NEW)).toBe(NEW);
    expect(asBracketScheme('2027-01')).toBeUndefined();
    expect(asBracketScheme(null)).toBeUndefined();
    expect(asBracketScheme(4)).toBeUndefined();
  });
});

describe('normalizeStatedBracket', () => {
  it('under the legacy scheme, reads every value as written (the dormant no-op)', () => {
    for (const scheme of [undefined, null, OLD, NEW]) {
      for (const b of [1, 2, 3, 4, 5, null, undefined]) {
        expect(normalizeStatedBracket(b, scheme, OLD)).toBe(b);
      }
    }
  });

  it('with BRACKET_SCHEME flipped, a legacy 4 reads as 5', () => {
    expect(normalizeStatedBracket(4, undefined, BRACKET_SCHEME)).toBe(5);
    expect(normalizeBracket(4, OLD, BRACKET_SCHEME)).toBe(5);
    expect(normalizeBracket(4, NEW, BRACKET_SCHEME)).toBe(4);
  });

  it('under the December 2026 scheme, reads a legacy 4 or 5 as 5 and 1-3 unchanged', () => {
    for (const scheme of [undefined, null, OLD, 'garbage']) {
      expect(normalizeStatedBracket(1, scheme, NEW)).toBe(1);
      expect(normalizeStatedBracket(2, scheme, NEW)).toBe(2);
      expect(normalizeStatedBracket(3, scheme, NEW)).toBe(3);
      expect(normalizeStatedBracket(4, scheme, NEW)).toBe(5);
      expect(normalizeStatedBracket(5, scheme, NEW)).toBe(5);
    }
  });

  it('leaves a value stamped with the December 2026 scheme alone', () => {
    for (const b of [1, 2, 3, 4, 5]) expect(normalizeStatedBracket(b, NEW, NEW)).toBe(b);
  });

  it('passes "not set" through', () => {
    expect(normalizeStatedBracket(null, undefined, NEW)).toBeNull();
    expect(normalizeStatedBracket(undefined, undefined, NEW)).toBeUndefined();
  });
});

describe('normalizeTargetBracket', () => {
  it("passes 'all' through under both schemes", () => {
    expect(normalizeTargetBracket('all', undefined, OLD)).toBe('all');
    expect(normalizeTargetBracket('all', undefined, NEW)).toBe('all');
  });

  it('maps a legacy numeric target the same way as a stated bracket', () => {
    expect(normalizeTargetBracket(4, undefined, OLD)).toBe(4);
    expect(normalizeTargetBracket(4, undefined, NEW)).toBe(5);
    expect(normalizeTargetBracket(4, NEW, NEW)).toBe(4);
    expect(normalizeTargetBracket(3, OLD, NEW)).toBe(3);
  });
});

describe('legacyBracketMap', () => {
  it('is empty under the legacy scheme and moves 4 to 5 under December 2026', () => {
    expect(legacyBracketMap(OLD)).toEqual([]);
    expect(legacyBracketMap(NEW)).toEqual([[4, 5]]);
    expect(legacyBracketMap(BRACKET_SCHEME)).toEqual([[4, 5]]);
  });
});

describe('estimates', () => {
  it('reads an unstamped or legacy estimate of 4 as 5 only once the scheme flips', () => {
    expect(normalizeEstimatedBracket({ bracket: 4 }, OLD)).toBe(4);
    expect(normalizeEstimatedBracket({ bracket: 4 }, NEW)).toBe(5);
    expect(normalizeEstimatedBracket({ bracket: 4, scheme: OLD }, NEW)).toBe(5);
    expect(normalizeEstimatedBracket({ bracket: 4, scheme: NEW }, NEW)).toBe(4);
    expect(normalizeEstimatedBracket({ bracket: 3 }, NEW)).toBe(3);
  });

  it('has no number for a missing or malformed estimate', () => {
    expect(normalizeEstimatedBracket(undefined, NEW)).toBeUndefined();
    expect(normalizeEstimatedBracket({ bracket: 'x' }, NEW)).toBeUndefined();
  });

  it('stamps a copy with the scheme it was computed under', () => {
    const est = { bracket: 4 as const };
    expect(stampEstimate(est, NEW)).toEqual({ bracket: 4, scheme: NEW });
    expect(est).toEqual({ bracket: 4 });
  });
});
