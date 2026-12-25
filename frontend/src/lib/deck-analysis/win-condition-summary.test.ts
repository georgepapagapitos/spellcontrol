import { describe, expect, it } from 'vitest';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { hasWinContent } from './win-condition-summary';

const none = {
  primary: null,
  secondary: [],
  noClearWinCondition: false,
} as unknown as WinConditionAnalysis;

describe('hasWinContent', () => {
  it('has nothing to show without a path or a tag', () => {
    expect(hasWinContent(none)).toBe(false);
  });

  it('shows the owner their own tags', () => {
    expect(hasWinContent(none, ['Craterhoof Behemoth'])).toBe(true);
  });
});
