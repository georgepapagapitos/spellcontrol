import { describe, it, expect } from 'vitest';
import {
  buildPreconDeck,
  storedSourceSetName,
  preconNames,
  readPreconStamp,
  releaseDateMs,
} from './precon-deck';
import { officialSource, officialSourceLine } from './official-source';
import type { ScryfallCard } from '../types';

describe('releaseDateMs', () => {
  it('reads a MTGJSON date as UTC midnight', () => {
    expect(releaseDateMs('2011-06-17')).toBe(Date.UTC(2011, 5, 17));
  });

  it('is null for an absent or malformed date', () => {
    expect(releaseDateMs('')).toBeNull();
    expect(releaseDateMs('2011-6-17')).toBeNull();
    expect(releaseDateMs('2011-13-45')).toBeNull();
  });
});

describe('readPreconStamp', () => {
  it('reads the stamp off a stored precon', () => {
    expect(
      readPreconStamp({
        precon: { fileName: 'F', code: 'C', releaseDate: '2020-01-01', refreshedAt: 5 },
      })
    ).toEqual({ fileName: 'F', code: 'C', releaseDate: '2020-01-01', refreshedAt: 5 });
  });

  it('tolerates missing optional fields', () => {
    expect(readPreconStamp({ precon: { fileName: 'F', refreshedAt: 5 } })).toEqual({
      fileName: 'F',
      code: '',
      releaseDate: '',
      refreshedAt: 5,
    });
  });

  it('is null for a deck that is not a precon', () => {
    expect(readPreconStamp(null)).toBeNull();
    expect(readPreconStamp({ name: 'A deck' })).toBeNull();
    expect(readPreconStamp({ precon: { fileName: 'F' } })).toBeNull();
  });
});

describe('preconNames', () => {
  const product = (fileName: string, name: string, releaseDate: string) => ({
    fileName,
    name,
    releaseDate,
    code: '',
    type: 'Commander Deck',
  });

  it('adds the year only to a name Wizards printed more than once', () => {
    const names = preconNames([
      product('A_CMD', 'Heavenly Inferno', '2011-06-17'),
      product('A_CM1', 'Heavenly Inferno', '2017-06-09'),
      product('B_C16', 'Breed Lethality', '2016-11-11'),
    ]);
    expect([...names.values()]).toEqual([
      'Heavenly Inferno (2011)',
      'Heavenly Inferno (2017)',
      'Breed Lethality',
    ]);
  });
});

describe('buildPreconDeck', () => {
  const product = {
    fileName: 'LoreholdLegacies_C21',
    code: 'C21',
    name: 'Lorehold Legacies',
    type: 'Commander Deck',
    releaseDate: '2021-04-23',
  };
  const commander = { name: 'Osgir, the Reconstructor' } as ScryfallCard;

  // The product a precon is credited to in place of the house account.
  it('stamps the product it came from, with its set name', () => {
    const data = buildPreconDeck(
      product,
      { commander, partner: null, cards: [] },
      5,
      'Commander 2021'
    );
    expect(data?.sourceProduct).toEqual({
      code: 'C21',
      fileName: 'LoreholdLegacies_C21',
      name: 'Lorehold Legacies',
      releaseDate: '2021-04-23',
      setName: 'Commander 2021',
    });
    expect(storedSourceSetName(data)).toBe('Commander 2021');
  });

  it('leaves the set name off when the set list was unreachable', () => {
    const data = buildPreconDeck(product, { commander, partner: null, cards: [] }, 5);
    expect(data?.sourceProduct).not.toHaveProperty('setName');
    expect(storedSourceSetName(data)).toBeNull();
  });
});

describe('officialSourceLine', () => {
  it('names the product line and its year', () => {
    expect(
      officialSourceLine(
        officialSource({ setName: 'Strixhaven Commander', releaseDate: '2021-04-23' }, null)
      )
    ).toBe('Official precon · Strixhaven Commander · 2021');
  });

  it('drops a year the set name already carries', () => {
    expect(officialSourceLine({ setName: 'Commander 2021', year: 2021 })).toBe(
      'Official precon · Commander 2021'
    );
  });

  it('falls back to the publication year with no stamp', () => {
    expect(officialSourceLine(officialSource(undefined, Date.UTC(2011, 5, 17)))).toBe(
      'Official precon · 2011'
    );
  });
});
