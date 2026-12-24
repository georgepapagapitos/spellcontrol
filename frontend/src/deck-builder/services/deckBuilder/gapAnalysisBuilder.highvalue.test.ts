import { describe, expect, it } from 'vitest';
import { countHighValueGaps } from './gapAnalysisBuilder';
import { computeCardFitSubscore } from './cardFit';

describe('high-value gaps', () => {
  // The list is capped at 30, so its length said "30 gaps" for almost every deck.
  const list = Array.from({ length: 30 }, (_, i) => ({ inclusion: i < 2 ? 70 : 20 }));

  it('counts the cards most decks play, not the length of the list', () => {
    expect(countHighValueGaps(list)).toBe(2);
    expect(computeCardFitSubscore([], countHighValueGaps(list)).surface).toContain(
      '2 high-value gaps'
    );
  });

  it('is quiet for a deck whose gaps are all niche', () => {
    expect(computeCardFitSubscore([], countHighValueGaps(list.slice(2))).value).toBe(100);
  });
});
