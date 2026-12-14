import { describe, expect, it } from 'vitest';
import {
  EXIT,
  cell,
  findingsOf,
  formatMarkdown,
  isDegraded,
  parseJson,
  previousRun,
  shardComplete,
  shardCount,
  shardName,
  shardRows,
  summarize,
} from './live-matrix-lib.mjs';

const v = (check, detail, extra = {}) => ({
  level: 'HARD',
  check,
  detail,
  fingerprint: `${check}: ${detail}`,
  baselining: false,
  ...extra,
});
const entry = (slug, violations, extra = {}) => ({
  slug,
  commander: 'Krenko, Mob Boss',
  variant: slug,
  generationSeconds: 30,
  violations,
  network: { cacheHits: 3, cacheMisses: 1, failures: [] },
  dataSource: 'base',
  ...extra,
});

describe('shards', () => {
  it('cuts the rows into shards of about the size asked', () => {
    expect(shardCount(100, 25)).toBe(4);
    expect(shardCount(101, 25)).toBe(5);
    expect(shardCount(0, 25)).toBe(1);
    expect(shardName(0, 4)).toBe('shard-01-of-04');
  });

  it('calls a shard done only when its summary holds every row it planned', () => {
    const spec = ['a', 'b', 'c', 'd', 'e'].map((variant) => ({ commanderName: 'K', variant }));
    const rows = shardRows(spec, 1, 2);
    expect(rows.map((r) => r.variant)).toEqual(['b', 'd']);
    const built = (vs) => vs.map((variant) => ({ commander: 'K', variant }));
    expect(shardComplete(built(['b', 'd']), rows)).toBe(true);
    expect(shardComplete(built(['b']), rows)).toBe(false);
    expect(shardComplete(null, rows)).toBe(false);
    expect(shardComplete({ not: 'an array' }, rows)).toBe(false);
  });

  it('reads a corrupt file as nothing, never a throw', () => {
    expect(parseJson('[{"a":1}')).toBeNull();
    expect(parseJson('[1]')).toEqual([1]);
  });
});

describe('summarize', () => {
  it('passes when every HARD finding is baselining, and groups fingerprints by count', () => {
    const s = summarize(
      [
        {
          shard: 'shard-01-of-01',
          entries: [
            entry('a', [v('budget-band', 'over by N', { baselining: true })]),
            entry('b', [
              v('budget-band', 'over by N', { baselining: true }),
              { ...v('curve', 'flat'), level: 'SOFT' },
            ]),
          ],
        },
      ],
      { planned: 2 }
    );
    expect(s.verdict).toBe('pass');
    expect(s.fingerprints[0]).toMatchObject({
      key: 'budget-band: over by N',
      fingerprints: ['budget-band: over by N'],
      count: 2,
      decks: 2,
      blocking: false,
      example: { dump: 'shard-01-of-01/a.json' },
    });
    expect(s.fingerprints[1].level).toBe('SOFT');
    expect(s.cache).toEqual({ hits: 6, misses: 2 });
    expect(s.generationMinutes).toBe(1);
    expect(s.newFingerprints).toBeNull();
  });

  it('fails on a HARD finding outside BASELINING_CHECKS from a complete build', () => {
    const s = summarize(
      [{ shard: 's', entries: [entry('a', [v('banned', 'Sol Ring is banned')])] }],
      { planned: 1 }
    );
    expect(s.verdict).toBe('fail');
    expect(EXIT[s.verdict]).toBe(1);
    expect(s.blocking).toEqual(['banned: Sol Ring is banned']);
  });

  it('never fails on a degraded build, and calls the run invalid past the threshold', () => {
    const degraded = entry('a', [v('banned', 'x')], {
      network: { cacheHits: 0, cacheMisses: 1, failures: ['503 https://json.edhrec.com/p'] },
    });
    expect(isDegraded(degraded)).toBe(true);
    expect(isDegraded(entry('b', [], { scryfall: { gaveUp: 2 } }))).toBe(true);
    const clean = Array.from({ length: 9 }, (_, i) => entry(`c${i}`, []));
    expect(isDegraded(entry('e', [], { dataSource: 'scryfall' }))).toBe(true);
    expect(isDegraded(entry('f', [], { dataSource: 'paupercommander' }))).toBe(false);
    const ok = summarize([{ shard: 's', entries: [degraded, ...clean] }], {
      planned: 10,
      maxDegradedShare: 0.1,
    });
    expect(ok.verdict).toBe('pass');
    expect(ok.fallbacks.degradedBuilds).toBe(1);
    const bad = summarize([{ shard: 's', entries: [degraded, entry('d', [])] }], {
      maxDegradedShare: 0.1,
    });
    expect(bad.verdict).toBe('invalid');
    expect(EXIT.invalid).toBe(2);
  });

  it('is incomplete when a planned shard never wrote its summary', () => {
    expect(summarize([{ shard: 's', entries: [entry('a', [])] }], { planned: 3 }).verdict).toBe(
      'incomplete'
    );
  });

  it('is incomplete, never a pass, when nothing was planned or built', () => {
    expect(summarize([], { planned: 0 }).verdict).toBe('incomplete');
    expect(summarize([], {}).verdict).toBe('incomplete');
    expect(summarize([], { planned: 4 }).verdict).toBe('incomplete');
    expect(EXIT.incomplete).toBe(3);
  });

  it('groups findings by coarse key, keeping the exact fingerprints under it', () => {
    const s = summarize(
      [
        {
          shard: 's',
          entries: [
            entry('a', [v('banned', 'Island is banned', { key: 'banned: <card> is banned' })]),
            entry('b', [v('banned', 'Forest is banned', { key: 'banned: <card> is banned' })]),
          ],
        },
      ],
      { planned: 2 }
    );
    expect(s.fingerprints).toHaveLength(1);
    expect(s.fingerprints[0]).toMatchObject({
      key: 'banned: <card> is banned',
      count: 2,
      fingerprints: ['banned: Forest is banned', 'banned: Island is banned'],
    });
    expect(s.blocking).toEqual(['banned: <card> is banned']);
  });

  it('counts the rows whose pairwise pair is covered only in name', () => {
    const s = summarize(
      [
        {
          shard: 's',
          entries: [
            entry('a', [], {
              matrixRow: 'mono brawl partner=pair (nominal: no brawl pair, single commander)',
            }),
            entry('b', [], {
              matrixRow: 'mono paupercommander themes=1 (nominal: PDH reads no EDHREC theme page)',
            }),
            entry('c', [], { matrixRow: 'mono commander' }),
          ],
        },
      ],
      { planned: 3 }
    );
    expect(s.nominal).toEqual({ singleCommander: 1, pdhThemes: 1 });
    expect(formatMarkdown(s)).toContain('Nominal coverage: 1 pair rows');
  });

  it('lists the HARD keys and the checks the previous run did not have, and the keys that went away', () => {
    const previous = previousRun(
      [
        JSON.stringify({ level: 'HARD', check: 'banned', fingerprint: 'banned: old' }),
        JSON.stringify({ level: 'HARD', check: 'banned', fingerprint: 'banned: kept' }),
        JSON.stringify({ level: 'SOFT', check: 'curve', fingerprint: 'curve: soft' }),
        '',
      ].join('\n')
    );
    const s = summarize(
      [
        {
          shard: 's',
          entries: [entry('a', [v('banned', 'new'), v('banned', 'kept'), v('count', 'short')])],
        },
      ],
      { planned: 1, previous }
    );
    expect(s.newFingerprints).toEqual(['banned: new', 'count: short']);
    expect(s.goneFingerprints).toEqual(['banned: old']);
    expect(s.newChecks).toEqual(['count']);
    const md = formatMarkdown(s);
    expect(md).toContain('New HARD findings since the previous run (2)');
    expect(md).toContain('New checks since the previous run: count.');
    expect(md).toContain('| HARD | 1 | 1 | 1 | yes | banned: new | s/a.json |');
  });

  it('reads a corrupt previous findings file as nothing to compare with', () => {
    expect(previousRun('{"level":"HARD"')).toBeNull();
    expect(previousRun('{"no":"check"}')).toBeNull();
    expect(previousRun('')).toEqual({ keys: new Set(), checks: new Set() });
  });
});

describe('cell', () => {
  it('escapes a backslash before a pipe, so finding text cannot break the table', () => {
    expect(cell('a|b')).toBe('a\\|b');
    expect(cell('a\\|b')).toBe('a\\\\\\|b');
    expect(cell('one\ntwo')).toBe('one two');
  });
});

describe('findingsOf', () => {
  it('writes one line per violation with its row and dump', () => {
    const f = findingsOf([
      { shard: 's', entries: [entry('a', [v('banned', 'x')], { matrixRow: 'simic brawl' })] },
    ]);
    expect(f).toEqual([
      expect.objectContaining({
        fingerprint: 'banned: x',
        matrixRow: 'simic brawl',
        dump: 's/a.json',
        degraded: false,
      }),
    ]);
  });
});
