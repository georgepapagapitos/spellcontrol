// A rate under half a percent rounds to 0, and 0 means the page doesn't list the
// card: neither is ever printed as "0%".
import { describe, expect, it } from 'vitest';
import { buildCutFactors, buildOptimizeFactors } from './why-factors';

const text = (factors: { text: string }[]) => factors.map((f) => f.text).join(' | ');

describe('why factors never print 0%', () => {
  const base = { sameAxis: false, sameRole: false, sameType: false };

  it('words a rate under 1% as under 1%', () => {
    expect(text(buildCutFactors({ ...base, inclusion: 0.3 }))).toContain('under 1% of decks');
    expect(
      text(buildOptimizeFactors('cut', { reasonCategory: 'low-inclusion', inclusion: 0.3 }))
    ).toContain('under 1%');
  });

  it('prints no rate for a card the page does not list', () => {
    for (const kind of ['add', 'cut'] as const) {
      const out = buildOptimizeFactors(kind, { reasonCategory: 'theme', inclusion: 0 });
      expect(text(out)).not.toContain('0%');
    }
    expect(text(buildCutFactors({ ...base, inclusion: 0 }))).not.toContain('0%');
  });
});
