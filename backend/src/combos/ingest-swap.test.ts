import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createTestEnv, type TestEnv } from '../test-helpers';
import { ComboIngestBusyError, ingestCombos } from './ingest';

/**
 * E1123: the ingest must never block or empty the live combo tables while it
 * downloads. These run against the real Postgres schema from createTestEnv
 * (the one schema-parity.test.ts holds to ensureSchema), with a source the
 * test can park mid-download.
 */

let env: TestEnv;
let pool: Pool;

beforeAll(async () => {
  env = await createTestEnv();
  pool = env.pool;
});

afterAll(async () => {
  await env.cleanup();
});

function variants(prefix: string, n: number): unknown[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    identity: 'u',
    uses: [
      { card: { name: `${prefix} A ${i}`, oracleId: `${prefix}-a-${i}` } },
      { card: { name: `${prefix} B ${i}`, oracleId: `${prefix}-b-${i}` } },
    ],
    produces: [{ feature: { name: 'Infinite mana' } }],
    legalities: { commander: true },
    popularity: i,
  }));
}

const idsOf = (rows: unknown[]) => rows.map((v) => (v as { id: string }).id).sort();

/**
 * Yields `items`, but stops before item `parkAt` until `release()` is called.
 * `parked` resolves once the ingest is waiting there, i.e. mid-download with
 * earlier batches already written. `failAt` throws there instead, like a
 * dropped connection to Spellbook.
 */
function controllableSource(items: unknown[], opts: { parkAt?: number; failAt?: number } = {}) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let markParked!: () => void;
  const parked = new Promise<void>((r) => (markParked = r));
  async function* gen(): AsyncIterable<unknown> {
    for (let i = 0; i < items.length; i++) {
      if (i === opts.failAt) throw new Error('feed dropped mid-download');
      if (i === opts.parkAt) {
        markParked();
        await released;
      }
      yield items[i];
    }
  }
  return { source: gen(), parked, release };
}

/**
 * Reads the live dataset the way a request would, but gives up after 1 s of
 * waiting for a lock, so a reader blocked behind the ingest fails the test
 * instead of hanging it.
 */
async function readLive(): Promise<{ ids: string[]; cards: number; ms: number }> {
  const client = await pool.connect();
  const started = Date.now();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '1s'`);
    const combos = await client.query<{ id: string }>('SELECT id FROM combos ORDER BY id');
    const cards = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM combo_cards');
    await client.query('COMMIT');
    return { ids: combos.rows.map((r) => r.id), cards: cards.rows[0].n, ms: Date.now() - started };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function stagingTables(): Promise<string[]> {
  const res = await pool.query<{ t: string }>(
    `SELECT table_name AS t FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name LIKE '%\\_next'`
  );
  return res.rows.map((r) => r.t);
}

/** Index and constraint names and definitions on the two live tables. */
async function catalog(): Promise<string[]> {
  const idx = await pool.query<{ line: string }>(
    `SELECT tablename || ' ' || indexname || ' ' ||
            regexp_replace(indexdef, '^.* USING ', 'USING ') AS line
       FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename IN ('combos', 'combo_cards')`
  );
  const con = await pool.query<{ line: string }>(
    `SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS line
       FROM pg_constraint
      WHERE conrelid IN (to_regclass('combos'), to_regclass('combo_cards'))`
  );
  return [...idx.rows, ...con.rows].map((r) => r.line).sort();
}

const previous = variants('old', 3);

describe('ingestCombos stage-and-swap (E1123)', () => {
  beforeEach(async () => {
    await ingestCombos(previous);
  });

  it('serves the previous full dataset at once while an ingest is mid-download', async () => {
    const next = variants('new', 1200);
    // Park after two flushes (FLUSH_AT is 500), so rows are already being written.
    const feed = controllableSource(next, { parkAt: 1100 });
    const run = ingestCombos(feed.source);
    try {
      await feed.parked;
      const during = await readLive();
      expect(during.ids).toEqual(idsOf(previous));
      expect(during.cards).toBe(previous.length * 2);
      expect(during.ms).toBeLessThan(1000);
    } finally {
      feed.release();
    }
    const result = await run;
    expect(result.written).toBe(next.length);

    const after = await readLive();
    expect(after.ids).toEqual(idsOf(next));
    expect(after.cards).toBe(next.length * 2);
    expect(await stagingTables()).toEqual([]);
  });

  it('a feed that fails partway leaves the previous dataset in place', async () => {
    const feed = controllableSource(variants('broken', 1200), { failAt: 700 });
    await expect(ingestCombos(feed.source)).rejects.toThrow('feed dropped mid-download');

    const after = await readLive();
    expect(after.ids).toEqual(idsOf(previous));
    expect(after.cards).toBe(previous.length * 2);
    expect(await stagingTables()).toEqual([]);

    const runs = await pool.query<{ error: string | null; finished_at: string | null }>(
      'SELECT error, finished_at FROM combo_ingest_runs ORDER BY started_at DESC LIMIT 1'
    );
    expect(runs.rows[0].error).toBe('feed dropped mid-download');
    expect(runs.rows[0].finished_at).not.toBeNull();
  });

  it('a feed that yields no usable combos keeps the previous dataset', async () => {
    await expect(ingestCombos([{ id: 'no-cards', uses: [] }])).rejects.toThrow('no combos');
    expect((await readLive()).ids).toEqual(idsOf(previous));
  });

  it('turns a second ingest away while one is running, and the first still completes', async () => {
    const first = variants('first', 600);
    const feed = controllableSource(first, { parkAt: 550 });
    const run = ingestCombos(feed.source);
    try {
      await feed.parked;
      await expect(ingestCombos(variants('second', 5))).rejects.toBeInstanceOf(
        ComboIngestBusyError
      );
    } finally {
      feed.release();
    }
    await run;
    expect((await readLive()).ids).toEqual(idsOf(first));

    // The lock goes with the run: the next ingest is accepted.
    const third = variants('third', 4);
    await ingestCombos(third);
    expect((await readLive()).ids).toEqual(idsOf(third));
  });

  it('two ingests started together neither deadlock nor mix their datasets', async () => {
    const a = variants('a', 700);
    const b = variants('b', 650);
    const results = await Promise.allSettled([ingestCombos(a), ingestCombos(b)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ComboIngestBusyError);
    }
    const live = await readLive();
    expect([idsOf(a), idsOf(b)]).toContainEqual(live.ids);
    expect(live.cards).toBe(live.ids.length * 2);
    expect(await stagingTables()).toEqual([]);
  });

  it('the swap waits briefly for a long reader, then retries and lands', async () => {
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM combos');
      const next = variants('retry', 5);
      const run = ingestCombos(next, { lockTimeoutMs: 150, attempts: 6, backoffMs: 50 });
      await new Promise((r) => setTimeout(r, 400));
      await reader.query('COMMIT');
      await run;
      expect((await readLive()).ids).toEqual(idsOf(next));
    } finally {
      await reader.query('ROLLBACK').catch(() => {});
      reader.release();
    }
  });

  it('gives up after its attempts when a reader never lets go, keeping the previous dataset', async () => {
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM combos');
      await expect(
        ingestCombos(variants('stuck', 5), { lockTimeoutMs: 100, attempts: 2, backoffMs: 10 })
      ).rejects.toThrow(/swap gave up/);
    } finally {
      await reader.query('ROLLBACK');
      reader.release();
    }
    expect((await readLive()).ids).toEqual(idsOf(previous));
    expect(await stagingTables()).toEqual([]);
  });

  it('keeps the live tables’ index and constraint names, and the cascading foreign key', async () => {
    const before = await catalog();
    await ingestCombos(variants('shape', 2));
    expect(await catalog()).toEqual(before);
    expect(before.join('\n')).toContain('combo_cards_oracle_idx');

    await pool.query(`DELETE FROM combos WHERE id = 'shape-0'`);
    const orphans = await pool.query(
      `SELECT count(*)::int AS n FROM combo_cards WHERE combo_id = 'shape-0'`
    );
    expect(orphans.rows[0].n).toBe(0);
  });
});
