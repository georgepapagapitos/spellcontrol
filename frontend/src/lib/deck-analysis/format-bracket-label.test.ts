import { describe, expect, it } from 'vitest';
import {
  heroBracketReadout,
  formatBracketLabel,
  bracketBadge,
  bracketTextWithEstimate,
  bracketAriaWithEstimate,
  EXHIBITION_BRACKET_NOTE,
} from './format-bracket-label';

describe('formatBracketLabel', () => {
  it('formats "Bracket N · Label"', () => {
    // E1153: tier names follow the December 2026 update.
    expect(formatBracketLabel(3)).toBe('Bracket 3 · Clash');
  });
});

describe('bracketBadge', () => {
  it('leads with the number, then the tier word', () => {
    expect(bracketBadge(2)).toBe('B2 · Battlecruiser');
    expect(bracketBadge(3, 3)).toBe('B3 · Clash');
  });

  it('carries the Estimate as a second number when it differs, stated first', () => {
    expect(bracketBadge(2, 4)).toBe('B2 · est. B4');
    expect(bracketBadge(2, 4, true)).toBe('B2 · est. B4+');
  });
});

describe('bracketTextWithEstimate', () => {
  it('formats "Bracket N · est. M"', () => {
    expect(bracketTextWithEstimate(2, 4)).toBe('Bracket 2 · est. 4');
    expect(bracketTextWithEstimate(2, 4, true)).toBe('Bracket 2 · est. 4+');
    expect(bracketAriaWithEstimate(2, 4, true)).toBe('Bracket 2 stated, estimate at least 4');
  });
});

describe('bracketAriaWithEstimate', () => {
  it('spells out both facts in plain words', () => {
    expect(bracketAriaWithEstimate(2, 4)).toBe('Bracket 2 stated, estimate 4');
  });
});

describe('EXHIBITION_BRACKET_NOTE', () => {
  it('explains the Bracket 2 floor', () => {
    expect(EXHIBITION_BRACKET_NOTE).toMatch(/Bracket 2 or higher/);
  });
});

// The owner's Deck tab states the bracket once, in the hero. The deck stats'
// identity line used to be where "Bracket 2 · est. 4" showed, and it no
// longer repeats the bracket, so the hero carries the Estimate instead.
describe('heroBracketReadout', () => {
  it('shows the Estimate beside a stated bracket it disagrees with', () => {
    expect(heroBracketReadout({ bracket: 2, stated: 2, estimate: 4 })).toEqual({
      text: 'Bracket 2 · est. 4',
      aria: 'Bracket 2 stated, estimate 4',
    });
  });

  it('shows the bracket alone when the two agree', () => {
    expect(heroBracketReadout({ bracket: 3, stated: 3, estimate: 3 })).toEqual({
      text: 'Bracket 3',
    });
  });

  it('marks an estimate made without the combo match as a floor', () => {
    expect(heroBracketReadout({ bracket: 4, estimate: 4, missesCombos: true })).toEqual({
      text: 'Bracket 4+',
    });
  });

  it('carries the floor onto the Estimate beside a stated bracket', () => {
    expect(heroBracketReadout({ bracket: 2, stated: 2, estimate: 4, missesCombos: true })).toEqual({
      text: 'Bracket 2 · est. 4+',
      aria: 'Bracket 2 stated, estimate at least 4',
    });
  });

  it('never marks a stated bracket as a floor', () => {
    expect(heroBracketReadout({ bracket: 2, stated: 2, missesCombos: true })).toEqual({
      text: 'Bracket 2',
    });
  });
});

describe('nothing is above Bracket 5', () => {
  it('never reads a 5 as a floor', () => {
    expect(heroBracketReadout({ bracket: 5, estimate: 5, missesCombos: true })!.text).toBe(
      'Bracket 5'
    );
    expect(bracketTextWithEstimate(3, 5, true)).toBe('Bracket 3 · est. 5');
    expect(bracketBadge(3, 5, true)).toBe('B3 · est. B5');
    expect(bracketAriaWithEstimate(3, 5, true)).toBe('Bracket 3 stated, estimate 5');
    expect(heroBracketReadout({ bracket: 4, estimate: 4, missesCombos: true })!.text).toBe(
      'Bracket 4+'
    );
  });
});

describe('while the estimate is read again', () => {
  it('states no estimate the Power tab is not stating', () => {
    expect(heroBracketReadout({ bracket: 5, estimate: 5, restating: true })).toBeUndefined();
    expect(heroBracketReadout({ bracket: 3, stated: 3, estimate: 5, restating: true })?.text).toBe(
      'Bracket 3'
    );
  });
});
