import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { logger } from '../logger';
import { Pool } from 'pg';
import { createTestEnv, testDatabaseUrl, type TestEnv } from '../test-helpers';
import { ComboIngestBusyError, ingestCombos } from './ingest';
import { LIVE_LOCK_ORDER } from './swap';
import { loadRelevantCombosWithMeta } from '../routes/combos';

/**
 * E1123: the ingest must never block or empty the live combo tables while it
 * downloads. These run against the real Postgres schema from createTestEnv
 * (the one schema-parity.test.ts holds to ensureSchema), with a source the
 * test can park mid-download.
 */

let env: TestEnv;
let pool: Pool;
/** A second pool on the same schema for lock holders and lock polling, so they
 *  never compete with the ingest for the app pool's four connections. */
let side: Pool;

beforeAll(async () => {
  env = await createTestEnv();
  pool = env.pool;
  const schema = (await pool.query<{ s: string }>('SELECT current_schema() AS s')).rows[0].s;
  side = new Pool({
    connectionString: testDatabaseUrl(),
    max: 4,
    options: `-c search_path=${schema}`,
  });
});

afterAll(async () => {
  await side.end();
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
    bracket: 1,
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
    // Start each test from exactly `previous` (the FK cascades to combo_cards).
    await pool.query('DELETE FROM combos');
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
    // At least half the live count, or the floor refuses it (MIN_STAGED_FRACTION).
    const third = variants('third', 400);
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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Waits until some backend is queued for a lock on `table` in `mode` (the swap's by default). */
async function swapWaitingOn(table: string, mode = 'AccessExclusiveLock'): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const res = await side.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE NOT granted AND mode = $2 AND relation = to_regclass($1)`,
      [table, mode]
    );
    if (res.rows[0].n > 0) return;
    await sleep(20);
  }
  throw new Error(`nothing queued for ${mode} on ${table}`);
}

/** Backend pid holding this schema's ingest advisory lock. */
async function ingestLockPid(): Promise<number> {
  const res = await side.query<{ pid: number }>(
    `WITH k AS (SELECT hashtext('spellcontrol:combo-ingest:' || current_schema())::bigint AS key)
     SELECT l.pid FROM pg_locks l, k
      WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
        AND l.classid::bigint = ((k.key >> 32) & 4294967295)
        AND l.objid::bigint = (k.key & 4294967295)`
  );
  if (res.rows.length !== 1)
    throw new Error(`expected one ingest lock holder, saw ${res.rows.length}`);
  return res.rows[0].pid;
}

describe('ingestCombos stage-and-swap: review cases (E1123)', () => {
  beforeEach(async () => {
    await pool.query('DELETE FROM combos');
    await ingestCombos(previous);
  });

  it('a reader holding combos and then reading combo_cards (the request order) does not deadlock the swap', async () => {
    // The swap locks in the same order, so it queues on combos and holds
    // nothing the reader needs.
    const reader = await side.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM combos');
      const next = variants('dl', 5);
      const run = ingestCombos(next);
      await swapWaitingOn('combos');
      await reader.query('SELECT count(*) FROM combo_cards');
      await reader.query('COMMIT');
      await run;
      expect((await readLive()).ids).toEqual(idsOf(next));
    } finally {
      await reader.query('ROLLBACK').catch(() => {});
      reader.release();
    }
  });

  it('a swap chosen as a deadlock victim retries instead of failing the run', async () => {
    // The reverse order (ensureSchema's: combo_cards, then combos). The swap
    // holds combos and waits on combo_cards while the reader holds that and
    // asks for combos. Postgres aborts the swap (it waited first) with 40P01;
    // the reader's query succeeds and the next attempt lands.
    const reader = await side.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM combo_cards');
      const warn = vi.spyOn(logger, 'warn');
      const next = variants('victim', 5);
      const run = ingestCombos(next, { backoffMs: 50 });
      await swapWaitingOn('combo_cards');
      await reader.query('SELECT count(*) FROM combos');
      await reader.query('COMMIT');
      await run;
      expect(warn.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining('swap attempt 1 was chosen as a deadlock victim')
      );
      warn.mockRestore();
      expect((await readLive()).ids).toEqual(idsOf(next));
    } finally {
      await reader.query('ROLLBACK').catch(() => {});
      reader.release();
    }
  });

  it('/match reads combos before combo_cards in one statement, the order the swap locks', async () => {
    // Hold each table in turn and look at which one the match query waits on,
    // and what it already holds while it waits.
    const oracleIds = ['old-a-0', 'old-a-1'];
    const lockedBy = async (held: string) => {
      const holder = await side.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE ${held} IN ACCESS EXCLUSIVE MODE`);
        const query = loadRelevantCombosWithMeta(oracleIds);
        await swapWaitingOn(held, 'AccessShareLock');
        const res = await side.query<{ rel: string; granted: boolean }>(
          `SELECT c.relname AS rel, l.granted FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
            WHERE l.pid IN (SELECT pid FROM pg_locks WHERE NOT granted AND relation = to_regclass($1))
              AND c.relname IN ('combos', 'combo_cards')
            ORDER BY 1`,
          [held]
        );
        await holder.query('COMMIT');
        expect((await query).combos.map((c) => c.id).sort()).toEqual(['old-0', 'old-1']);
        return res.rows.map((r) => `${r.rel}:${r.granted ? 'held' : 'waiting'}`);
      } finally {
        await holder.query('ROLLBACK').catch(() => {});
        holder.release();
      }
    };
    // Blocked on combos, it has not touched combo_cards yet.
    expect(await lockedBy('combos')).toEqual(['combos:waiting']);
    // Blocked on combo_cards, it already holds combos.
    expect(await lockedBy('combo_cards')).toEqual(['combo_cards:waiting', 'combos:held']);
    expect(LIVE_LOCK_ORDER).toEqual(['combos', 'combo_cards']);
  });

  it('/match keeps answering, without error, while a swap retries against a long reader', async () => {
    const reader = await side.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM combo_cards');
      const warn = vi.spyOn(logger, 'warn');
      const next = variants('during', 5);
      const run = ingestCombos(next, { lockTimeoutMs: 200, attempts: 20, backoffMs: 20 });
      await swapWaitingOn('combo_cards');
      // Each call queues behind a waiting attempt at most once, then runs.
      for (let i = 0; i < 6; i++) {
        const { combos } = await loadRelevantCombosWithMeta(['old-a-0', 'old-b-2']);
        expect(combos.map((c) => c.id).sort()).toEqual(['old-0', 'old-2']);
      }
      expect(warn.mock.calls.some((c) => String(c[0]).includes('could not lock'))).toBe(true);
      warn.mockRestore();
      await reader.query('COMMIT');
      await run;
      expect((await readLive()).ids).toEqual(idsOf(next));
    } finally {
      await reader.query('ROLLBACK').catch(() => {});
      reader.release();
    }
  });

  it('stores a lone UTF-16 surrogate in a description or card name as U+FFFD instead of failing', async () => {
    const next = [
      ...variants('ok', 2),
      {
        id: 'surrogate',
        identity: 'u',
        description: 'bad \ud800 char',
        uses: [{ card: { name: 'Name \udc00 here', oracleId: 'surrogate-a' } }],
        produces: [{ feature: { name: 'Infinite \ud800 mana' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 1,
      },
    ];
    await ingestCombos(next);
    const row = await pool.query<{ description: string; produces: string[] }>(
      `SELECT description, produces FROM combos WHERE id = 'surrogate'`
    );
    expect(row.rows[0].description).toBe('bad � char');
    expect(row.rows[0].produces).toEqual(['Infinite � mana']);
    const card = await pool.query<{ card_name: string }>(
      `SELECT card_name FROM combo_cards WHERE combo_id = 'surrogate'`
    );
    expect(card.rows[0].card_name).toBe('Name � here');
  });

  it('a run that lost its lock never swaps in staging tables another run rebuilt', async () => {
    const a = controllableSource(variants('a', 1000), { parkAt: 500 });
    const runA = ingestCombos(a.source).then(
      () => 'swapped',
      (e: unknown) => (e instanceof Error ? e.message : String(e))
    );
    await a.parked;
    // A's lock connection dies (Neon recycling compute, an idle timeout).
    await side.query('SELECT pg_terminate_backend($1)', [await ingestLockPid()]);
    await sleep(200);

    // B takes the free lock, rebuilds the staging tables and writes a batch.
    const b = controllableSource(variants('b', 1000), { parkAt: 500 });
    const runB = ingestCombos(b.source).then(
      () => 'swapped',
      (e: unknown) => (e instanceof Error ? e.message : String(e))
    );
    try {
      await b.parked;

      // A finishes into B's tables. Its row count matches what it wrote, so
      // only knowing whose tables they are can stop it.
      a.release();
      expect(await runA).toMatch(/belong to another ingest run/);
      const live = await readLive();
      expect(live.ids).toEqual(idsOf(previous));
    } finally {
      a.release();
      b.release();
    }
    // B can fail too (A's late batches landed in its tables: a duplicate key
    // or a staged-count mismatch). Either way nothing is mixed and nothing is
    // left behind, so the next scheduled run starts clean.
    await runB;
    const after = await readLive();
    expect([idsOf(previous), idsOf(variants('b', 1000))]).toContainEqual(after.ids);
    expect(await stagingTables()).toEqual([]);
  });

  it('one swap attempt blocks for at most its timeout in total, not per table', async () => {
    const holdCombos = await side.connect();
    const holdCards = await side.connect();
    try {
      await holdCombos.query('BEGIN');
      await holdCombos.query('SELECT count(*) FROM combos');
      await holdCards.query('BEGIN');
      await holdCards.query('SELECT count(*) FROM combo_cards');
      const run = ingestCombos(variants('bound', 5), { lockTimeoutMs: 1000, attempts: 1 }).then(
        () => 'swapped',
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      );
      // The attempt is queued on its first table (combos); free that one late,
      // keep the other.
      await swapWaitingOn('combos');
      const t0 = Date.now();
      // A request that arrives now queues behind the attempt: the worst case for a reader.
      const fresh = side.query('SELECT count(*) FROM combos').then(() => Date.now() - t0);
      await sleep(700);
      await holdCombos.query('COMMIT');
      expect(await run).toMatch(/swap gave up/);
      // One bound for the whole LOCK statement: about 1000 ms, not 700 + 1000.
      expect(Date.now() - t0).toBeLessThan(1400);
      expect(await fresh).toBeLessThan(1400);
    } finally {
      await holdCombos.query('ROLLBACK').catch(() => {});
      await holdCards.query('ROLLBACK').catch(() => {});
      holdCombos.release();
      holdCards.release();
    }
    expect((await readLive()).ids).toEqual(idsOf(previous));
  });

  it('refuses a feed under half the live count and records both counts', async () => {
    const live = variants('big', 10);
    await ingestCombos(live);
    await expect(ingestCombos(variants('short', 4))).rejects.toThrow(
      'the feed staged 4 combos against 10 live'
    );
    expect((await readLive()).ids).toEqual(idsOf(live));
    expect(await stagingTables()).toEqual([]);
    const run = await pool.query<{ error: string }>(
      'SELECT error FROM combo_ingest_runs ORDER BY started_at DESC LIMIT 1'
    );
    expect(run.rows[0].error).toContain('4 combos against 10 live');
  });

  it('swaps a feed at exactly half the live count', async () => {
    await ingestCombos(variants('four', 4));
    const half = variants('half', 2);
    await ingestCombos(half);
    expect((await readLive()).ids).toEqual(idsOf(half));
  });

  it('a first ingest into empty tables is not held to the floor', async () => {
    await pool.query('DELETE FROM combos');
    const first = variants('first-ever', 1);
    await ingestCombos(first);
    expect((await readLive()).ids).toEqual(idsOf(first));
  });

  it('stores and rethrows a failed batch as a short message with the SQLSTATE', async () => {
    // A fractional popularity fails the INTEGER column for the whole 500-row batch.
    const bad = variants('bad', 600).map((v, i) =>
      i === 3 ? { ...(v as object), popularity: 1.5 } : v
    );
    const err = await ingestCombos(bad).then(
      () => null,
      (e: unknown) => e as Error & { code?: string }
    );
    expect(err?.code).toBe('22P02');
    expect(err?.message).toContain('(22P02)');
    expect(err?.message).not.toContain('params:');
    expect(err!.message.length).toBeLessThanOrEqual(500);
    const run = await pool.query<{ error: string }>(
      'SELECT error FROM combo_ingest_runs ORDER BY started_at DESC LIMIT 1'
    );
    expect(run.rows[0].error).toBe(err?.message);
    expect((await readLive()).ids).toEqual(idsOf(previous));
  });

  it('COMBOS_MIN_STAGED_FRACTION=0 lets a short feed through, for a real upstream shrink', async () => {
    await ingestCombos(variants('big', 10));
    vi.stubEnv('COMBOS_MIN_STAGED_FRACTION', '0');
    try {
      const short = variants('short', 2);
      await ingestCombos(short);
      expect((await readLive()).ids).toEqual(idsOf(short));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('an invalid COMBOS_MIN_STAGED_FRACTION falls back to 0.5 with a warning', async () => {
    await ingestCombos(variants('big', 10));
    const warn = vi.spyOn(logger, 'warn');
    vi.stubEnv('COMBOS_MIN_STAGED_FRACTION', '1.5');
    try {
      await expect(ingestCombos(variants('short', 4))).rejects.toThrow(
        'the feed staged 4 combos against 10 live, under the 50% floor'
      );
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines).toContainEqual(
        expect.stringContaining('ignoring COMBOS_MIN_STAGED_FRACTION="1.5"')
      );
      // Every refusal is logged with both counts, not only stored.
      expect(lines).toContainEqual(expect.stringContaining('staged 4 combos against 10 live'));
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});
