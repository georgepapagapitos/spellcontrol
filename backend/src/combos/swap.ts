import { sql } from 'drizzle-orm';
import { logger } from '../logger';
import { getDb, getPool } from '../db';
import lowPowerSeed from './low-power-seed.json';

/**
 * Stage-and-swap for the combo dataset (E1123).
 *
 * The ingest used to TRUNCATE `combos` and `combo_cards` and then stream the
 * Spellbook feed into them inside one transaction. TRUNCATE takes ACCESS
 * EXCLUSIVE, held to the commit, so every combo reader blocked for the whole
 * download (2 to 6 minutes in production), each one holding a pool connection.
 *
 * Now the slow work never touches the live tables:
 *
 * 1. `acquireIngestLock` takes a transaction-scoped advisory lock on a
 *    connection of its own, so two ingests (two boots, the admin refresh, the
 *    CLI script) cannot interleave. The loser is told the ingest is busy.
 * 2. `createStaging` builds `combos_next` / `combo_cards_next` as copies of the
 *    live tables' definitions (columns, defaults, indexes, foreign keys) and
 *    stamps them with the run's id.
 * 3. The caller streams rows into them with `insertStagingRows`, one committed
 *    batch at a time. Readers keep seeing the previous dataset.
 * 4. `swapStaging` replaces the live tables in one short transaction: lock,
 *    check the stamp, drop the old pair, rename the staging pair into place,
 *    restore the index names. Acquiring the locks is bounded as a whole by
 *    `lockTimeoutMs`, so the swap can never queue behind a long reader with
 *    everyone else queued behind it; on a timeout or a deadlock it backs off
 *    and tries again.
 *
 * A crash or error at any point before the swap commits leaves the live tables
 * as they were. Staging tables a crash leaves behind are dropped by the next run.
 */

export const STAGING_SUFFIX = '_next';
const LIVE_TABLES = ['combos', 'combo_cards'] as const;
const STAGING_TABLES = LIVE_TABLES.map((t) => `${t}${STAGING_SUFFIX}`);
/**
 * The live tables in the order the swap locks them: `combos`, then
 * `combo_cards`. That is the order the one request-path statement that reads
 * both acquires them in (`/match`'s candidate query in routes/combos.ts,
 * `FROM combos WHERE id IN (SELECT … FROM combo_cards …)`; asserted against
 * Postgres in ingest-swap.test.ts), so a user request can never close a
 * deadlock cycle with the swap. Every other request-path read touches one
 * table per statement, outside any transaction.
 *
 * `ensureSchema()` alters them the other way round (`combo_cards`, then
 * `combos`). A boot that overlaps a swap can therefore deadlock with it; that
 * is rare (the in-process ingest starts after the schema is applied), and both
 * sides retry: the swap on 40P01, the boot through prepareDatabase's backoff.
 */
export const LIVE_LOCK_ORDER = ['combos', 'combo_cards'] as const;
/** The staging pair first (no reader touches it), then the live tables. */
const LOCK_ORDER = [...STAGING_TABLES, ...LIVE_LOCK_ORDER];

/** Advisory-lock name; the schema is appended so per-schema test files don't contend. */
export const INGEST_LOCK_NAME = 'spellcontrol:combo-ingest:';

/**
 * How long one swap attempt may wait for its locks, in total across all four
 * tables (a statement timeout on the one LOCK statement, not a per-lock wait).
 * A reader that arrives while the attempt waits queues behind it for at most
 * this long.
 */
export const SWAP_LOCK_TIMEOUT_MS = 2_000;
/** How many swap attempts before the run gives up (the dataset stays as it was). */
export const SWAP_ATTEMPTS = 5;
/** Wait before the second attempt; doubles for each one after. */
export const SWAP_BACKOFF_MS = 1_000;
/**
 * The staged dataset must hold at least this fraction of the live combo count,
 * or the swap is refused: a feed that suddenly lost half its variants is far
 * more likely broken than real. Skipped while the live table is empty.
 * `COMBOS_MIN_STAGED_FRACTION` overrides it for a run (see minStagedFraction).
 */
export const MIN_STAGED_FRACTION = 0.5;

/**
 * The floor for this run: `COMBOS_MIN_STAGED_FRACTION` when it is a number from
 * 0 to 1 (0 turns the floor off), else MIN_STAGED_FRACTION. Read at ingest time,
 * not at boot, so the escape hatch for a real upstream shrink (RUNBOOK.md) is
 * "set it, run one ingest, unset it". Without it a feed that legitimately
 * halved would be downloaded and refused on every boot and every daily tick,
 * since a refusal never counts as the success the 20 h freshness skip needs.
 */
export function minStagedFraction(): number {
  const raw = process.env.COMBOS_MIN_STAGED_FRACTION;
  if (raw === undefined || raw.trim() === '') return MIN_STAGED_FRACTION;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  logger.warn(
    `[combos] ignoring COMBOS_MIN_STAGED_FRACTION=${JSON.stringify(raw)}, which is not a number from 0 to 1; using ${MIN_STAGED_FRACTION}`
  );
  return MIN_STAGED_FRACTION;
}

export interface SwapOptions {
  lockTimeoutMs?: number;
  attempts?: number;
  backoffMs?: number;
}

/** Thrown when another ingest holds the lock. Nothing was written. */
export class ComboIngestBusyError extends Error {
  constructor() {
    super('Another combo ingest is already running');
    this.name = 'ComboIngestBusyError';
  }
}

const ident = (name: string) => sql.identifier(name);
/** The run id goes into `COMMENT ON TABLE` as a literal, so it must be a plain UUID. */
const stampOf = (runId: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) {
    throw new Error(`combo ingest run id is not a UUID: ${JSON.stringify(runId)}`);
  }
  return `combo ingest run ${runId}`;
};

/**
 * Takes the ingest lock, or returns null when another ingest has it.
 *
 * The lock is transaction-scoped and its transaction does nothing else, so it
 * holds no snapshot and no table lock and works through a transaction-mode
 * pooler (a session-level lock would not). It costs one pool connection for
 * the whole run.
 */
export async function acquireIngestLock(): Promise<{ release: () => Promise<void> } | null> {
  const client = await getPool().connect();
  // The connection sits idle for the whole run, which is exactly when a dropped
  // connection surfaces as an 'error' event. getPool() attaches a listener to
  // every client it opens, but a client opened before an injected pool got its
  // handlers (tests) has none, and an unhandled 'error' is fatal to the process.
  const onError = (err: Error) => {
    logger.warn(`[combos] the ingest lock connection dropped: ${err.message}`);
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const res = await client.query<{ ok: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext($1 || current_schema())) AS ok`,
      [INGEST_LOCK_NAME]
    );
    if (!res.rows[0]?.ok) {
      await client.query('ROLLBACK');
      client.off('error', onError);
      client.release();
      return null;
    }
  } catch (err) {
    client.off('error', onError);
    client.release(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
  return {
    release: async () => {
      try {
        await client.query('ROLLBACK');
        client.off('error', onError);
        client.release();
      } catch (err) {
        // A broken connection: discarding it ends the session, which frees the lock.
        client.off('error', onError);
        client.release(err instanceof Error ? err : new Error(String(err)));
      }
    },
  };
}

/**
 * (Re)creates the empty staging tables from the live tables' definitions and
 * stamps them with `runId`. `LIKE … INCLUDING ALL` copies columns, defaults,
 * NOT NULL, checks and indexes, so a column `ensureSchema` adds later is
 * staged too. It does not copy foreign keys; those are recreated pointing at
 * the staging tables. Each statement commits on its own, so the live tables
 * are locked only for the instant `LIKE` reads their definition.
 */
export async function createStaging(runId: string): Promise<void> {
  const db = getDb();
  await dropStaging();
  for (const table of LIVE_TABLES) {
    await db.execute(
      sql`CREATE TABLE ${ident(table + STAGING_SUFFIX)} (LIKE ${ident(table)} INCLUDING ALL)`
    );
  }
  for (const table of LIVE_TABLES) {
    const fks = await db.execute<{ conname: string; def: string }>(
      sql`SELECT conname, pg_get_constraintdef(oid) AS def
            FROM pg_constraint
           WHERE conrelid = to_regclass(${table}) AND contype = 'f'
           ORDER BY conname`
    );
    for (const fk of fks.rows) {
      // `REFERENCES combos(id)` → `REFERENCES combos_next(id)`, keeping any schema prefix.
      const def = fk.def.replace(
        /REFERENCES ((?:"?\w+"?\.)?)(combos|combo_cards)\(/,
        `REFERENCES $1$2${STAGING_SUFFIX}(`
      );
      await db.execute(
        sql`ALTER TABLE ${ident(table + STAGING_SUFFIX)} ADD CONSTRAINT ${ident(fk.conname)} ${sql.raw(def)}`
      );
    }
  }
  // The stamp is how the swap knows these are still this run's tables. A run
  // whose lock connection died can be overtaken by a second run that drops
  // and rebuilds them; the first must then never swap the second's tables in.
  for (const table of STAGING_TABLES) {
    await db.execute(sql`COMMENT ON TABLE ${ident(table)} IS ${sql.raw(`'${stampOf(runId)}'`)}`);
  }
}

/**
 * Drops the staging tables if they exist. With `runId`, drops them only while
 * they still carry that run's stamp, so a run cleaning up after a failure
 * cannot drop the tables of a run that overtook it. Safe after a swap.
 */
export async function dropStaging(runId?: string): Promise<void> {
  const db = getDb();
  if (runId === undefined) {
    await db.execute(
      sql`DROP TABLE IF EXISTS ${sql.join([...STAGING_TABLES].reverse().map(ident), sql`, `)}`
    );
    return;
  }
  await db.transaction(async (tx) => {
    const stamped = await tx.execute<{ relname: string }>(
      sql`SELECT relname FROM pg_class
           WHERE oid IN (${sql.join(
             STAGING_TABLES.map((t) => sql`to_regclass(${t})`),
             sql`, `
           )})
             AND obj_description(oid, 'pg_class') = ${stampOf(runId)}`
    );
    if (stamped.rows.length === 0) return;
    await tx.execute(
      sql`DROP TABLE ${sql.join(
        stamped.rows.map((r) => ident(r.relname)),
        sql`, `
      )}`
    );
  });
}

/**
 * Replaces lone UTF-16 surrogates with U+FFFD in every string, object key
 * included. The rows travel as JSON text, and Postgres rejects a lone
 * `\ud800` escape outright (22P02), which would fail the whole run; the old
 * per-column parameters went through UTF-8 encoding, which made the same
 * replacement silently.
 */
function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') {
    return (value as string & { toWellFormed(): string }).toWellFormed();
  }
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[wellFormed(k) as string] = wellFormed(v);
    return out;
  }
  return value;
}

/**
 * Inserts one batch into a staging table. The rows travel as a single JSON
 * parameter, so a batch has no bind-parameter ceiling, and only the columns
 * present in the rows are written (any other column takes its default).
 */
export async function insertStagingRows(
  table: (typeof LIVE_TABLES)[number],
  rows: Record<string, unknown>[]
): Promise<void> {
  if (rows.length === 0) return;
  const staging = ident(table + STAGING_SUFFIX);
  const cols = sql.join(Object.keys(rows[0]).map(ident), sql`, `);
  await getDb().execute(
    sql`INSERT INTO ${staging} (${cols})
        SELECT ${cols} FROM json_populate_recordset(NULL::${staging}, ${JSON.stringify(wellFormed(rows))}::json)`
  );
}

/**
 * Spellbook 8.1 dropped `bracketTag`. A staged combo with none takes the live
 * row's by id, so each one keeps its last known tag from ingest to ingest, and
 * failing that the one low-power-seed.json recorded before 8.1 (a dataset that
 * had already taken the tagless feed has none to carry). The estimator's
 * two-card rule reads it. A feed that still carries tags wrote its own and is
 * left alone. A combo new since 8.1 has none.
 *
 * The seed is `{ "E": [ids], "C": [ids] }`; a fuller list replaces the file.
 */
export async function carryOverBracketTags(): Promise<void> {
  const [combos] = LIVE_TABLES;
  await getDb().execute(sql`
    UPDATE ${ident(combos + STAGING_SUFFIX)} AS n SET bracket_tag = c.bracket_tag
    FROM ${ident(combos)} AS c
    WHERE c.id = n.id AND n.bracket_tag IS NULL AND c.bracket_tag IS NOT NULL
  `);
  const seed = Object.fromEntries(
    (['E', 'C'] as const).flatMap((tag) => lowPowerSeed[tag].map((id) => [id, tag]))
  );
  await getDb().execute(sql`
    UPDATE ${ident(combos + STAGING_SUFFIX)} AS n SET bracket_tag = s.value
    FROM jsonb_each_text(${JSON.stringify(seed)}::jsonb) AS s
    WHERE s.key = n.id AND n.bracket_tag IS NULL
  `);
}

/** Refreshes planner statistics on the staged tables before they go live. */
export async function analyzeStaging(): Promise<void> {
  await getDb().execute(sql`ANALYZE ${sql.join(STAGING_TABLES.map(ident), sql`, `)}`);
}

/**
 * The swap's lock wait ran out (57014, the statement timeout on LOCK; 55P03
 * if a lock_timeout is set) or Postgres chose it as a deadlock victim
 * (40P01). Either way nothing changed and the next attempt can land.
 */
function retryableLockFailure(err: unknown): '57014' | '55P03' | '40P01' | null {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (code === '57014' || code === '55P03' || code === '40P01') return code;
  }
  return null;
}

/**
 * After the swap the staged indexes carry the names `LIKE` generated
 * (`combo_cards_next_oracle_id_idx`). Pairs each live index with the staged
 * index of the same definition, so the swap can give it the live name back
 * and `ensureSchema`'s `CREATE INDEX IF NOT EXISTS` keeps matching it.
 */
async function indexRenames(
  tx: Pick<ReturnType<typeof getDb>, 'execute'>
): Promise<Array<[string, string]>> {
  const res = await tx.execute<{ tbl: string; name: string; def: string }>(
    sql`SELECT t.relname AS tbl, c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
          FROM pg_index i
          JOIN pg_class c ON c.oid = i.indexrelid
          JOIN pg_class t ON t.oid = i.indrelid
         WHERE i.indrelid IN (${sql.join(
           [...LIVE_TABLES, ...STAGING_TABLES].map((t) => sql`to_regclass(${t})`),
           sql`, `
         )})
         ORDER BY c.relname`
  );
  const keyOf = (tbl: string, def: string) => {
    const m = /^CREATE (UNIQUE )?INDEX \S+ ON (?:ONLY )?\S+ (.*)$/.exec(def);
    return `${tbl.replace(new RegExp(`${STAGING_SUFFIX}$`), '')}|${m?.[1] ?? ''}${m?.[2] ?? def}`;
  };
  const staged = res.rows
    .filter((r) => r.tbl.endsWith(STAGING_SUFFIX))
    .map((r) => ({ name: r.name, key: keyOf(r.tbl, r.def) }));
  const renames: Array<[string, string]> = [];
  for (const live of res.rows.filter((r) => !r.tbl.endsWith(STAGING_SUFFIX))) {
    const key = keyOf(live.tbl, live.def);
    const i = staged.findIndex((s) => s.key === key);
    if (i < 0) throw new Error(`staged ${live.tbl} has no index matching ${live.name}`);
    const [match] = staged.splice(i, 1);
    if (match.name !== live.name) renames.push([match.name, live.name]);
  }
  return renames;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Puts the staged dataset live in one short transaction. `expectedCombos` is
 * what this run wrote: staging tables that are not this run's (`runId`
 * stamp), do not hold exactly that many combos, or hold under
 * minStagedFraction() of the live count are never swapped in.
 */
export async function swapStaging(
  runId: string,
  expectedCombos: number,
  opts: SwapOptions = {}
): Promise<void> {
  const lockTimeoutMs = opts.lockTimeoutMs ?? SWAP_LOCK_TIMEOUT_MS;
  const attempts = opts.attempts ?? SWAP_ATTEMPTS;
  const backoffMs = opts.backoffMs ?? SWAP_BACKOFF_MS;
  const db = getDb();

  const counts = await db.execute<{ staged: number; live: number }>(
    sql`SELECT (SELECT count(*)::int FROM ${ident(`combos${STAGING_SUFFIX}`)}) AS staged,
               (SELECT count(*)::int FROM combos) AS live`
  );
  const { staged, live } = counts.rows[0];
  if (staged !== expectedCombos) {
    throw new Error(`staged combos hold ${staged} rows, expected ${expectedCombos}; not swapping`);
  }
  const floor = minStagedFraction();
  if (live > 0 && staged < live * floor) {
    const message = `the feed staged ${staged} combos against ${live} live, under the ${floor * 100}% floor; keeping the current dataset (COMBOS_MIN_STAGED_FRACTION overrides it, see RUNBOOK.md)`;
    // Logged here as well as by the caller so every refusal, run after run, shows both counts.
    logger.warn(`[combos] ${message}`);
    throw new Error(message);
  }

  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      await db.transaction(async (tx) => {
        // One bound for the whole LOCK statement. lock_timeout would apply to
        // each table's lock separately, so a reader could stall behind the
        // attempt for close to twice the timeout.
        const prev = await tx.execute<{ v: string }>(
          sql`SELECT current_setting('statement_timeout') AS v`
        );
        await tx.execute(
          sql`SELECT set_config('statement_timeout', ${`${lockTimeoutMs}ms`}, true)`
        );
        await tx.execute(
          sql`LOCK TABLE ${sql.join(LOCK_ORDER.map(ident), sql`, `)} IN ACCESS EXCLUSIVE MODE`
        );
        await tx.execute(sql`SELECT set_config('statement_timeout', ${prev.rows[0].v}, true)`);

        const stamps = await tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM pg_class
               WHERE oid IN (${sql.join(
                 STAGING_TABLES.map((t) => sql`to_regclass(${t})`),
                 sql`, `
               )})
                 AND obj_description(oid, 'pg_class') = ${stampOf(runId)}`
        );
        if (stamps.rows[0].n !== STAGING_TABLES.length) {
          throw new Error(
            'the staging tables belong to another ingest run (this run lost its lock); not swapping'
          );
        }

        const renames = await indexRenames(tx);
        await tx.execute(
          sql`DROP TABLE ${sql.join([...LIVE_TABLES].reverse().map(ident), sql`, `)}`
        );
        for (const table of LIVE_TABLES) {
          await tx.execute(
            sql`ALTER TABLE ${ident(table + STAGING_SUFFIX)} RENAME TO ${ident(table)}`
          );
          // The stamp has done its job; the live tables carry no comment.
          await tx.execute(sql`COMMENT ON TABLE ${ident(table)} IS NULL`);
        }
        // Renaming a constraint's index renames the constraint too (combos_pkey).
        for (const [from, to] of renames) {
          await tx.execute(sql`ALTER INDEX ${ident(from)} RENAME TO ${ident(to)}`);
        }
      });
      logger.info(
        `[combos] swapped in the new dataset (attempt ${attempt}, ${Date.now() - started} ms)`
      );
      return;
    } catch (err) {
      const code = retryableLockFailure(err);
      if (!code) throw err;
      if (attempt >= attempts) {
        throw new Error(
          `swap gave up: could not lock the combo tables within ${lockTimeoutMs} ms on any of ${attempts} attempts`,
          { cause: err }
        );
      }
      const wait = backoffMs * 2 ** (attempt - 1);
      const why =
        code === '40P01'
          ? 'was chosen as a deadlock victim'
          : `could not lock the combo tables within ${lockTimeoutMs} ms`;
      logger.warn(`[combos] swap attempt ${attempt} ${why}; retrying in ${wait} ms`);
      await sleep(wait);
    }
  }
}
