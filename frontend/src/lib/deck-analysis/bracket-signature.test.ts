import { describe, expect, it } from 'vitest';
import { COMBOS_UNCHECKED, signatureMissesCombos, signatureCombosStale } from './bracket-signature';

describe('signatureMissesCombos', () => {
  it('is true only when the second-to-last segment is the unchecked marker', () => {
    expect(signatureMissesCombos(`a,b|v9|${COMBOS_UNCHECKED}|3`)).toBe(true);
    expect(signatureMissesCombos('a,b|v9|c1,c2|3')).toBe(false);
    expect(signatureMissesCombos('a,b|v9||3')).toBe(false);
  });

  it('is false when there is no signature', () => {
    expect(signatureMissesCombos(undefined)).toBe(false);
    expect(signatureMissesCombos(null)).toBe(false);
    expect(signatureMissesCombos('')).toBe(false);
  });
});

describe('signatureCombosStale', () => {
  const sig = (combos: string) => `v|Krenko||Sol Ring|${combos}|`;

  it('is stale once the live match answers with other combos', () => {
    expect(signatureCombosStale(`${sig('a,b')}#partial`, sig(''), false)).toBe(true);
    // A match that failed can't vouch for the saved combos either.
    expect(signatureCombosStale(sig('a'), sig('?'), false)).toBe(true);
  });

  it('is not while the match loads, matches, or was never counted', () => {
    expect(signatureCombosStale(sig('a'), sig('?'), true)).toBe(false);
    expect(signatureCombosStale(`${sig('a')}#partial`, sig('a'), false)).toBe(false);
    expect(signatureCombosStale(sig('?'), sig('a'), false)).toBe(false);
    expect(signatureCombosStale(sig(''), sig('?'), false)).toBe(false);
  });
});
