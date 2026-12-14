import { describe, expect, it } from 'vitest';
import {
  EXIT,
  cell,
  findingsOf,
  formatMarkdown,
  hardFingerprints,
  isDegraded,
  shardCount,
  shardName,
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
      fingerprint: 'budget-band: over by N',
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
    const s = summarize([
      { shard: 's', entries: [entry('a', [v('banned', 'Sol Ring is banned')])] },
    ]);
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
    const ok = summarize([{ shard: 's', entries: [degraded, ...clean] }], {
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

  it('lists the HARD fingerprints the previous run did not have, and the ones that went away', () => {
    const previous = hardFingerprints(
      [
        JSON.stringify({ level: 'HARD', fingerprint: 'banned: old' }),
        JSON.stringify({ level: 'SOFT', fingerprint: 'curve: soft' }),
        '',
      ].join('\n')
    );
    const s = summarize(
      [{ shard: 's', entries: [entry('a', [v('banned', 'new'), v('banned', 'kept')])] }],
      { previous: new Set([...previous, 'banned: kept']) }
    );
    expect(s.newFingerprints).toEqual(['banned: new']);
    expect(s.goneFingerprints).toEqual(['banned: old']);
    const md = formatMarkdown(s);
    expect(md).toContain('New HARD fingerprints since the previous run (1)');
    expect(md).toContain('| HARD | 1 | 1 | yes | banned: new | s/a.json |');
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
