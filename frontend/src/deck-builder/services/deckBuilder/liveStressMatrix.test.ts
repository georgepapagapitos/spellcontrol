import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FUZZ_ROWS,
  DEFAULT_FUZZ_SEED,
  IDENTITY,
  cardLists,
  liveMatrixSpec,
  liveMatrixSpecs,
} from './liveStressMatrix';
import { DEFAULT_ROW, coveringArray } from './__fixtures__/pairwise-settings';

const SPECS = liveMatrixSpecs(7, 10);

describe('liveMatrixSpecs', () => {
  it('is the covering array then the fuzz tail, each row once, the same every time', () => {
    expect(SPECS).toHaveLength(coveringArray().length + 10);
    expect(new Set(SPECS.map((s) => s.variant)).size).toBe(SPECS.length);
    expect(SPECS.filter((s) => s.matrixRow.startsWith('fuzz(seed 7)'))).toHaveLength(10);
    expect(liveMatrixSpecs(7, 10)).toEqual(SPECS);
  });

  it('gives every row a commander with a known identity, and a pair only in Commander', () => {
    for (const s of SPECS) {
      expect(IDENTITY[s.commanderName], s.commanderName).toBeDefined();
      if (s.partnerName) expect(s.overrides.mtgFormat).toBe('commander');
    }
  });

  it('spans mono to five colors, colorless, a pair, Brawl and PDH in the weekly run', () => {
    const weekly = liveMatrixSpecs(DEFAULT_FUZZ_SEED, DEFAULT_FUZZ_ROWS);
    const widths = new Set(weekly.map((s) => IDENTITY[s.commanderName].length));
    expect([...widths].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(weekly.some((s) => s.partnerName)).toBe(true);
    expect(weekly.some((s) => s.overrides.mtgFormat === 'brawl')).toBe(true);
    expect(weekly.some((s) => s.overrides.mtgFormat === 'paupercommander')).toBe(true);
  });

  it('builds a Brawl or PDH pair row as the single commander, and says so', () => {
    const spec = liveMatrixSpec({ ...DEFAULT_ROW, format: 'brawl', partner: 'pair' }, 0, 'x');
    expect(spec.partnerName).toBeUndefined();
    expect(spec.matrixRow).toContain('no brawl pair');
    expect(spec.overrides.deckFormat).toBe(60);
  });

  it('maps the abstract settings onto the customization the app sends', () => {
    const spec = liveMatrixSpec(
      {
        ...DEFAULT_ROW,
        lands: 'min',
        collection: 'available',
        budget: '25',
        gc: '1',
        must: 'some',
        bans: 'withBasic',
        themes: '2',
        banList: 'preset',
      },
      0,
      'x'
    );
    expect(spec.overrides).toMatchObject({
      landCount: 32,
      nonBasicLandCount: 0,
      landsExplicit: true,
      collectionMode: true,
      collectionStrategy: 'available',
      deckBudget: 25,
      gameChangerLimit: 1,
    });
    expect(spec.collection).toBe(true);
    expect(spec.availableCopies).toBe(1);
    expect(spec.themes).toHaveLength(2);
    expect(spec.overrides.banLists?.[0].cards).toHaveLength(3);
    const skip = liveMatrixSpec({ ...DEFAULT_ROW, collection: 'exclude' }, 0, 'x');
    expect(skip.excludeOwned).toBe(true);
    expect(skip.collection).toBeUndefined();
    // Default lands leave the count to the harness (the commander's EDHREC average).
    expect(liveMatrixSpec(DEFAULT_ROW, 0, 'x').overrides.landCount).toBeUndefined();
  });
});

describe('cardLists', () => {
  it('keeps every list disjoint, so no card is both forced and banned', () => {
    for (const identity of ['', 'R', 'GU', 'RWB', 'WUBG', 'WUBRG']) {
      const lists = Object.values(cardLists(identity)).flat();
      expect(new Set(lists).size, identity).toBe(lists.length);
    }
  });

  it('asks for one off-color card the generator must refuse, unless nothing is off-color', () => {
    expect(cardLists('G').must).toContain('Lightning Bolt');
    expect(cardLists('R').must).toContain('Brainstorm');
    expect(cardLists('WUBRG').must).toEqual(['Sol Ring', 'Swords to Plowshares']);
    expect(cardLists('').bans).toContain('Wastes');
  });
});
