import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  baseCollectorNumber,
  bindersUseSldDrops,
  decorateSldDrops,
  dropsForNumber,
  parseSldDrops,
  resolveSldDropName,
  sldDropKey,
} from './sld-drops';

describe('resolveSldDropName (E1129)', () => {
  const index = parseSldDrops({
    drops: [
      {
        name: 'Secret Lair x Dungeons & Dragons Honor Among Thieves',
        releasedAt: '',
        numbers: ['728'],
      },
      { name: 'Secret Lair x Dungeons and Dragons Honor', releasedAt: '', numbers: ['1'] },
    ],
  })!;

  it('maps an older spelling of a drop to its current name', () => {
    expect(
      resolveSldDropName(index, 'Secret Lair x Dungeons and Dragons Honor Among Thieves')
    ).toBe('Secret Lair x Dungeons & Dragons Honor Among Thieves');
  });

  it('keeps an exact name and leaves an unknown one alone', () => {
    expect(resolveSldDropName(index, 'Secret Lair x Dungeons and Dragons Honor')).toBe(
      'Secret Lair x Dungeons and Dragons Honor'
    );
    expect(resolveSldDropName(index, 'Nope')).toBe('Nope');
    expect(resolveSldDropName(null, 'Nope')).toBe('Nope');
  });

  it('keys the same way as the refresh script', () => {
    expect(sldDropKey("Li'l Walkers")).toBe('lilwalkers');
    expect(sldDropKey('Avatar The Last Air Bender')).toBe(sldDropKey('Avatar The Last Airbender'));
  });
});

const VALID = {
  generatedAt: '2026-07-16T00:00:00.000Z',
  drops: [
    { name: 'OMG KITTIES', releasedAt: '2019-12-02', numbers: ['92', '93'] },
    { name: 'Allied Talismans', releasedAt: '2023-05-01', numbers: ['708'] },
    { name: 'Enemy Talismans', releasedAt: '2023-05-01', numbers: ['708'] },
    // SLD #523, newest first, as the real snapshot lists it.
    { name: 'Year of the Rat', releasedAt: '2020-01-07', numbers: ['523'] },
    { name: 'Kaleidoscope Killers', releasedAt: '2019-12-08', numbers: ['523'] },
  ],
};

describe('baseCollectorNumber', () => {
  it('strips trailing variant suffixes only', () => {
    expect(baseCollectorNumber('1627★')).toBe('1627');
    expect(baseCollectorNumber('119a')).toBe('119');
    expect(baseCollectorNumber('92')).toBe('92');
  });
});

describe('parseSldDrops', () => {
  it('indexes every number, tolerating numeric entries', () => {
    const index = parseSldDrops({
      drops: [{ name: 'X', releasedAt: '2020-01-01', numbers: [92, '93'] }],
    })!;
    expect(index.byNumber.get('92')![0].name).toBe('X');
    expect(index.byNumber.get('93')![0].name).toBe('X');
  });

  it('defaults a missing releasedAt to empty string', () => {
    const index = parseSldDrops({ drops: [{ name: 'X', numbers: ['1'] }] })!;
    expect(index.drops[0].releasedAt).toBe('');
  });

  it('rejects malformed payloads', () => {
    expect(parseSldDrops(null)).toBeNull();
    expect(parseSldDrops({})).toBeNull();
    expect(parseSldDrops({ drops: [{ name: 42, numbers: [] }] })).toBeNull();
    expect(parseSldDrops({ drops: [{ name: 'X' }] })).toBeNull();
  });
});

describe('dropsForNumber', () => {
  const index = parseSldDrops(VALID)!;

  it('returns every drop a number was sold in', () => {
    expect(dropsForNumber(index, '708').map((d) => d.name)).toEqual([
      'Allied Talismans',
      'Enemy Talismans',
    ]);
  });

  it('falls back to the base number for suffixed variants', () => {
    expect(dropsForNumber(index, '92★').map((d) => d.name)).toEqual(['OMG KITTIES']);
  });

  it('returns [] for unmapped numbers', () => {
    expect(dropsForNumber(index, '9999')).toEqual([]);
  });
});

describe('decorateSldDrops', () => {
  const index = parseSldDrops(VALID)!;
  const card = (setCode: string, collectorNumber: string) => ({ setCode, collectorNumber });

  it('stamps the drop name and release date onto SLD cards', () => {
    const [c] = decorateSldDrops([card('SLD', '92')], index);
    expect(c).toMatchObject({ sldDrop: 'OMG KITTIES', sldDropReleasedAt: '2019-12-02' });
  });

  it('matches SLD case-insensitively and through variant suffixes', () => {
    expect(decorateSldDrops([card('sld', '92★')], index)[0]).toMatchObject({
      sldDrop: 'OMG KITTIES',
    });
  });

  it('takes the first drop when a number was sold in several', () => {
    // A physical card can only sit in one binder section.
    expect(decorateSldDrops([card('SLD', '708')], index)[0]).toMatchObject({
      sldDrop: 'Allied Talismans',
    });
  });

  it('picks the drop closest to the printing release date, newest when it is unknown', () => {
    // Ral, Storm Conduit #523 printed 2019-12-16: not the newest drop (2020-01-07).
    // The backend's card-sld-drops.test.ts asserts the same fixture, same answers.
    const ral = { ...card('SLD', '523'), releasedAt: '2019-12-16' };
    expect(decorateSldDrops([ral], index)[0]).toMatchObject({
      sldDrop: 'Kaleidoscope Killers',
      sldDropReleasedAt: '2019-12-08',
    });
    expect(decorateSldDrops([card('SLD', '523')], index)[0]).toMatchObject({
      sldDrop: 'Year of the Rat',
    });
  });

  it('leaves non-SLD cards and unmapped SLD numbers undecorated', () => {
    const cards = [card('MH3', '92'), card('SLD', '9999')];
    const out = decorateSldDrops(cards, index);
    expect(out.every((c) => !('sldDrop' in c))).toBe(true);
  });

  it('returns the input array by identity when nothing can be decorated', () => {
    // Keeps a downstream useMemo from invalidating for collections this can't affect.
    const cards = [card('MH3', '92')];
    expect(decorateSldDrops(cards, index)).toBe(cards);
    expect(decorateSldDrops(cards, null)).toBe(cards);
    expect(decorateSldDrops(cards, undefined)).toBe(cards);
  });

  it('does not mutate the cards it decorates', () => {
    const original = card('SLD', '92');
    decorateSldDrops([original], index);
    expect(original).not.toHaveProperty('sldDrop');
  });
});

describe('bindersUseSldDrops', () => {
  it('is true only when a binder sorts by set — either set sort resolves the drop', () => {
    expect(bindersUseSldDrops([{ sorts: [{ field: 'color', dir: 'asc' }] }])).toBe(false);
    expect(
      bindersUseSldDrops([
        { sorts: [{ field: 'color', dir: 'asc' }] },
        { sorts: [{ field: 'setName', dir: 'asc' }] },
      ])
    ).toBe(true);
    expect(bindersUseSldDrops([{ sorts: [{ field: 'setReleaseDate', dir: 'desc' }] }])).toBe(true);
    // Binders saved before the fold still carry the retired field name.
    expect(bindersUseSldDrops([{ sorts: [{ field: 'sldDrop' as never, dir: 'asc' }] }])).toBe(true);
  });

  it('tolerates a binder with no sorts', () => {
    expect(bindersUseSldDrops([{ sorts: undefined as never }])).toBe(false);
  });
});

describe('getSldDrops', () => {
  // Fresh module per test — the loader caches its promise at module scope.
  async function freshLoader() {
    vi.resetModules();
    return (await import('./sld-drops')).getSldDrops;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads and parses the snapshot once per page-load', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(VALID) });
    vi.stubGlobal('fetch', fetchMock);
    const load = await freshLoader();
    const first = await load();
    expect(first?.drops).toHaveLength(VALID.drops.length);
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resolves null on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const load = await freshLoader();
    await expect(load()).resolves.toBeNull();
  });

  it('resolves null on a network failure and allows a retry', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(VALID) });
    vi.stubGlobal('fetch', fetchMock);
    const load = await freshLoader();
    await expect(load()).resolves.toBeNull();
    const retried = await load();
    expect(retried?.drops).toHaveLength(VALID.drops.length);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
