import { describe, expect, it } from 'vitest';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { buildWinConditionSummary } from './win-condition-summary';

describe('buildWinConditionSummary', () => {
  it('is undefined without an analysis', () => {
    expect(buildWinConditionSummary(undefined)).toBeUndefined();
  });

  it('says nothing when no path is found or none is clear enough to state', () => {
    for (const noClearWinCondition of [true, false]) {
      const wc = { primary: null, secondary: [], noClearWinCondition };
      expect(buildWinConditionSummary(wc as unknown as WinConditionAnalysis)).toBeUndefined();
    }
  });
});
