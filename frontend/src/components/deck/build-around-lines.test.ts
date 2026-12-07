import { describe, expect, it } from 'vitest';
import type { BuildAroundRow, LiftEntry } from '@/deck-builder/types';
import { summarizeBuildAround } from '@/deck-builder/services/deckBuilder/deckGeneration/buildAround';
import { buildAroundLines } from './build-around-lines';

const row = (seed: string, broughtIn: string[], over: Partial<BuildAroundRow> = {}) => ({
  seed,
  broughtIn,
  ...over,
});

const entry = (name: string, coPlayPct = 30): LiftEntry => ({
  name,
  lift: 4,
  coPlayPct,
  numDecks: 400,
  potentialDecks: 1200,
  lowSample: false,
});

/** Every card name the lines show by name (not counted in "and N more"). */
const namedIn = (lines: string[], card: string) =>
  lines.filter((l) => new RegExp(`\\b${card}\\b`).test(l)).length;

describe('buildAroundLines', () => {
  it('names a card two named cards share once, in the first row', () => {
    expect(
      buildAroundLines([
        row('Sai, Master Thopterist', ['Thopter Spy Network', 'Retrofitter Foundry']),
        row('Emry, Lurker of the Loch', ['Retrofitter Foundry', 'Mox Amber']),
      ])
    ).toEqual([
      'Brought in Thopter Spy Network, Retrofitter Foundry.',
      'Brought in Mox Amber. 1 other is listed above.',
    ]);
  });

  it('names a card an earlier row only counted in "and N more" in the next row that has it', () => {
    const lines = buildAroundLines([row('Sai', ['A', 'B', 'C', 'D', 'E']), row('Emry', ['E'])]);
    expect(lines).toEqual(['Brought in A, B, C, D, and 1 more.', 'Brought in E.']);
  });

  it('gives a row whose cards are all named above a line with no empty list', () => {
    const lines = buildAroundLines([
      row('Sai', ['A', 'B']),
      row('Emry', ['C']),
      row('Talrand', ['B', 'C']),
      row('Krenko', ['A']),
    ]);
    expect(lines.slice(2)).toEqual([
      'In the deck. The 2 cards it brought in are listed above.',
      'In the deck. The card it brought in is listed above.',
    ]);
  });

  it('keeps both counts true when a row is cut short and shares cards', () => {
    const lines = buildAroundLines([
      row('Sai', ['A', 'B']),
      row('Emry', ['A', 'C', 'D', 'E', 'F', 'G', 'B']),
    ]);
    expect(lines[1]).toBe('Brought in C, D, E, F, and 1 more. 2 others are listed above.');
  });

  it('names each card once across three rows that share cards', () => {
    const lines = buildAroundLines([
      row('Sai', ['A', 'B']),
      row('Emry', ['B', 'C']),
      row('Talrand', ['A', 'C', 'D']),
    ]);
    expect(lines).toEqual([
      'Brought in A, B.',
      'Brought in C. 1 other is listed above.',
      'Brought in D. 2 others are listed above.',
    ]);
    for (const card of ['A', 'B', 'C', 'D']) expect(namedIn(lines, card)).toBe(1);
  });

  it('leaves rows with nothing brought in as they were, after a shared row too', () => {
    expect(
      buildAroundLines([
        row('Sai', ['A']),
        row('Emry', ['A']),
        row('Talrand', [], { noEdhrec: true }),
        row('Krenko', [], { notSeated: true }),
        row('Urza', [], { noData: true }),
        row('Breya', []),
      ])
    ).toEqual([
      'Brought in A.',
      'In the deck. The card it brought in is listed above.',
      'This build had no EDHREC data, so it brought nothing with it.',
      'Not in the deck, so nothing was built around it.',
      'Too few decks play this card to read what goes with it.',
      "In the deck. The cards that go with it didn't beat this commander's own picks.",
    ]);
  });

  it('reads rows from the real report builder, a double-faced card spelled two ways included', () => {
    // EDHREC lists most double-faced cards under the front face alone, so two
    // seeds' pools can spell one card two ways; the builder credits each spelling
    // that matches the deck's card, and the lines must still name it once.
    const rows = summarizeBuildAround({
      seeds: ['Sai, Master Thopterist', 'Emry, Lurker of the Loch'],
      seedPools: new Map([
        [
          'Sai, Master Thopterist',
          [entry('Thopter Spy Network', 60), entry('Bonecrusher Giant', 40)],
        ],
        [
          'Emry, Lurker of the Loch',
          [entry('Bonecrusher Giant // Stomp', 50), entry('Mox Amber', 45)],
        ],
      ]),
      credited: new Set([
        'Thopter Spy Network',
        'Bonecrusher Giant',
        'Bonecrusher Giant // Stomp',
        'Mox Amber',
      ]),
      deckNames: [
        'Sai, Master Thopterist',
        'Emry, Lurker of the Loch',
        'Thopter Spy Network',
        'Bonecrusher Giant // Stomp',
        'Mox Amber',
      ],
    });
    expect(rows.map((r) => r.broughtIn)).toEqual([
      ['Thopter Spy Network', 'Bonecrusher Giant'],
      ['Bonecrusher Giant // Stomp', 'Mox Amber'],
    ]);
    expect(buildAroundLines(rows)).toEqual([
      'Brought in Thopter Spy Network, Bonecrusher Giant.',
      'Brought in Mox Amber. 1 other is listed above.',
    ]);
  });
});
