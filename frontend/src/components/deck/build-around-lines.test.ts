import { describe, expect, it } from 'vitest';
import type { BuildAroundRow } from '@/deck-builder/types';
import { buildAroundLines } from './build-around-lines';

const row = (seed: string, broughtIn: string[], over: Partial<BuildAroundRow> = {}) => ({
  seed,
  broughtIn,
  ...over,
});

describe('buildAroundLines', () => {
  it('lists a card two named cards share once, under the first', () => {
    expect(
      buildAroundLines([
        row('Sai, Master Thopterist', ['Thopter Spy Network', 'Retrofitter Foundry']),
        row('Emry', ['Retrofitter Foundry', 'Mox Amber']),
      ])
    ).toEqual([
      'Brought in Thopter Spy Network, Retrofitter Foundry.',
      'Brought in Mox Amber, plus 1 counted under Sai, Master Thopterist above.',
    ]);
  });

  it('gives a named card whose cards are all listed above a line with no empty list', () => {
    const lines = buildAroundLines([
      row('Sai', ['A', 'B']),
      row('Emry', ['C']),
      row('Talrand', ['B', 'C']),
      row('Krenko', ['A']),
    ]);
    expect(lines[2]).toBe(
      'In the deck. The 2 cards it brought in are counted under Sai and Emry above.'
    );
    expect(lines[3]).toBe('In the deck. The card it brought in is counted under Sai above.');
    expect(lines.join(' ')).not.toMatch(/Brought in \.|Brought in ,/);
  });

  it('keeps the "and N more" count to cards not listed above', () => {
    const lines = buildAroundLines([
      row('Sai', ['A', 'B']),
      row('Emry', ['A', 'C', 'D', 'E', 'F', 'G', 'B']),
    ]);
    expect(lines[1]).toBe('Brought in C, D, E, F, and 1 more, plus 2 counted under Sai above.');
  });

  it('leaves rows with nothing brought in as they were', () => {
    expect(
      buildAroundLines([
        row('Sai', []),
        row('Emry', [], { notSeated: true }),
        row('Talrand', [], { noData: true }),
      ])
    ).toEqual([
      "In the deck. The cards that go with it didn't beat this commander's own picks.",
      'Not in the deck, so nothing was built around it.',
      'Too few decks play this card to read what goes with it.',
    ]);
  });
});
