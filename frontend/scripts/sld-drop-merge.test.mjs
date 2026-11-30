import { describe, it, expect } from 'vitest';
import { assertNoShrink, dropKey } from './sld-drop-merge.mjs';

describe('assertNoShrink', () => {
  const big = [
    {
      name: 'Big',
      releasedAt: '2021-01-01',
      numbers: Array.from({ length: 100 }, (_, i) => `${i}`),
    },
  ];

  it('throws when a refresh loses 30% of the pairs', () => {
    const next = [{ ...big[0], numbers: big[0].numbers.slice(0, 70) }];
    expect(() => assertNoShrink(next, big)).toThrow(/lost 30 of 100/);
  });

  it('tolerates small churn and growth', () => {
    const next = [{ ...big[0], numbers: [...big[0].numbers.slice(1), '999'] }];
    expect(assertNoShrink(next, big).lost).toHaveLength(1);
  });

  it('passes on a first run', () => {
    expect(assertNoShrink(big, null)).toEqual({ before: 0, lost: [], renames: [] });
  });
});

// Real pairs from the 2026-11-30 refresh (run 46465354873, E1129): the committed
// snapshot's spelling against mtg-sealed-content's after 3ff5e027d3 / c004cef77c.
const drop = (name, numbers) => ({ name, releasedAt: '2025-01-01', numbers });
const LABYRINTH = ['2833', '2834', '2835', '2836', '2837', '2838'];
const HONOR = ['728', '1237', '1238', '1239', '1240', '1241', '1242'];

describe('assertNoShrink across upstream respellings', () => {
  const committed = [
    drop('Jim Hensons Labyrinth Fear Me, Love Me', LABYRINTH),
    drop('Secret Lair x Dungeons and Dragons Honor Among Thieves', HONOR),
    drop('Secret Lair Promo x Avatar The Last Air Bender Path of Ancestry', ['914']),
  ];
  const respelled = [
    drop("Jim Henson's Labyrinth Fear Me, Love Me", LABYRINTH),
    drop('Secret Lair x Dungeons & Dragons Honor Among Thieves', HONOR),
    drop('Secret Lair Promo x Avatar The Last Airbender Path of Ancestry', ['914']),
  ];

  it('reads an apostrophe, "&" or spacing respelling as a rename, not a loss', () => {
    const { before, lost, renames } = assertNoShrink(respelled, committed);
    expect(before).toBe(14);
    expect(lost).toEqual([]);
    expect(renames).toEqual([
      {
        from: 'Jim Hensons Labyrinth Fear Me, Love Me',
        to: "Jim Henson's Labyrinth Fear Me, Love Me",
        numbers: 6,
      },
      {
        from: 'Secret Lair x Dungeons and Dragons Honor Among Thieves',
        to: 'Secret Lair x Dungeons & Dragons Honor Among Thieves',
        numbers: 7,
      },
      {
        from: 'Secret Lair Promo x Avatar The Last Air Bender Path of Ancestry',
        to: 'Secret Lair Promo x Avatar The Last Airbender Path of Ancestry',
        numbers: 1,
      },
    ]);
  });

  it('still counts a number that left its drop (The Oddlands Forests #2116)', () => {
    const before = [drop('The Oddlands Forests', ['2116', '2120'])];
    const after = [drop('The Oddlands Forests', ['2120'])];
    expect(assertNoShrink(after, before, 1).lost).toEqual(['The Oddlands Forests\t2116']);
  });

  it('still counts the numbers a renamed drop sheds', () => {
    const before = [...big(), drop('Jim Hensons Labyrinth Fear Me, Love Me', LABYRINTH)];
    const after = [...big(), drop("Jim Henson's Labyrinth Fear Me, Love Me", ['2833'])];
    expect(() => assertNoShrink(after, before)).toThrow(
      /lost 5 of 106 .*Jim Hensons Labyrinth Fear Me, Love Me #2834/
    );
  });

  it('refuses two different drops that normalize to one key', () => {
    const after = [
      drop('Secret Lair x Marvels Storm', ['866']),
      drop("Secret Lair x Marvel's Storm", ['1742']),
    ];
    expect(() => assertNoShrink(after, [drop('Secret Lair x Marvels Storm', ['866'])])).toThrow(
      /share the normalized key "secretlairxmarvelsstorm"/
    );
    expect(() => assertNoShrink([drop('X', ['1'])], after)).toThrow(/Two committed/);
  });

  function big() {
    return [
      drop(
        'Big',
        Array.from({ length: 100 }, (_, i) => `${i}`)
      ),
    ];
  }
});

describe('dropKey', () => {
  it('ignores case, punctuation and spacing, and reads "&" as "and"', () => {
    expect(dropKey("Li'l Walkers")).toBe(dropKey('Lil Walkers'));
    expect(dropKey('Dungeons & Dragons')).toBe(dropKey('dungeons and dragons'));
    expect(dropKey('Air Bender')).toBe(dropKey('Airbender'));
    expect(dropKey('The Oddlands Forests')).not.toBe(dropKey('The Oddlands Plains'));
  });
});
