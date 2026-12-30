import { describe, expect, it } from 'vitest';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { winFromCombos } from './combo-answer';

const path = (category: 'infinite-combo' | 'go-wide', evidence: string[]) => ({
  category,
  label: category,
  summary: '',
  evidence,
  score: 1,
});
const stored: WinConditionAnalysis = {
  primary: null,
  secondary: [path('infinite-combo', ['Arcane Signet', 'Kreat']), path('go-wide', ['Krenko'])],
  noClearWinCondition: false,
};
const kinds = (w?: WinConditionAnalysis) => w?.secondary.map((p) => p.category);

describe('winFromCombos', () => {
  it('keeps a combo path only while the deck’s combos still hold its cards', () => {
    const combos = [{ cards: ['Arcane Signet', 'Kreat'], produces: [] }];
    expect(winFromCombos(stored, combos)).toBe(stored);
    expect(kinds(winFromCombos(stored, []))).toEqual(['go-wide']);
    expect(kinds(winFromCombos(stored, undefined))).toEqual(['go-wide']);
  });
});
