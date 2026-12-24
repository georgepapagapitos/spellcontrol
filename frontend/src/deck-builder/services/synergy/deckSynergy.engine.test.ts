import { describe, expect, it } from 'vitest';
import { axisBalance, primaryEngine } from './deckSynergy';

describe('the engine the deck page names', () => {
  it('skips a busier axis that has no payoff', () => {
    const axes = [
      { label: 'Equipment', producers: 12, payoffs: 0 },
      { label: 'Tokens', producers: 4, payoffs: 4 },
    ];
    expect(primaryEngine(axes)?.label).toBe('Tokens');
  });

  it('names none when no axis has both halves', () => {
    expect(primaryEngine([{ producers: 7, payoffs: 0 }])).toBeUndefined();
    expect(primaryEngine(undefined)).toBeUndefined();
  });

  it('words each engine from its own numbers', () => {
    expect(axisBalance(27, 2)).toBe('lopsided');
    expect(axisBalance(1, 5)).toBe('lopsided');
    expect(axisBalance(19, 20)).toBe('balanced');
    expect(axisBalance(15, 4)).toBeNull();
  });
});
