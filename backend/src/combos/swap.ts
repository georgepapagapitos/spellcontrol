import { sql } from 'drizzle-orm';
import { logger } from '../logger';
import { getDb, getPool } from '../db';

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
 *    live tables' definitions (columns, defaults, indexes, foreign keys).
 * 3. The caller streams rows into them with `insertStagingRows`, one committed
 *    batch at a time. Readers keep seeing the previous dataset.
 * 4. `swapStaging` replaces the live tables in one short transaction: lock,
 *    drop the old pair, rename the staging pair into place, restore the index
 *    names. It waits at most `lockTimeoutMs` for readers to finish, so it can
 *    never queue behind a long reader with everyone else queued behind it; on a
 *    timeout it backs off and tries again.
 *
 * A crash or error at any point before the swap commits leaves the live tables
 * as they were. Staging tables a crash leaves behind are dropped by the next run.
 */

export const STAGING_SUFFIX = '_next';
const LIVE_TABLES = ['combos', 'combo_cards'] as const;
const STAGING_TABLES = LIVE_TABLES.map((t) => `${t}${STAGING_SUFFIX}`);

/** How long one swap attempt waits for readers of the live tables. */
export const SWAP_LOCK_TIMEOUT_MS = 2_000;
/** How many swap attempts before the run gives up (the dataset stays as it was). */
export const SWAP_ATTEMPTS = 5;
/** Wait before the second attempt; doubles for each one after. */
export const SWAP_BACKOFF_MS = 1_000;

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

/**
 * Takes the ingest lock, or returns null when another ingest has it.
 *
 * The lock is transaction-scoped and its transaction does nothing else, so it
 * holds no snapshot and no table lock and works through a transaction-mode
 * pooler (a session-level lock would not). The key includes the schema so
 * test files, each in their own schema, do not contend.
 */
export async function acquireIngestLock(): Promise<{ release: () => Promise<void> } | null> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{ ok: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext('spellcontrol:combo-ingest:' || current_schema())) AS ok`
    );
    if (!res.rows[0]?.ok) {
      await client.query('ROLLBACK');
      client.release();
      return null;
    }
  } catch (err) {
    client.release(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
  return {
    release: async () => {
      try {
        await client.query('ROLLBACK');
        client.release();
      } catch (err) {
        // A broken connection: discarding it ends the session, which frees the lock.
        client.release(err instanceof Error ? err : new Error(String(err)));
      }
    },
  };
}

/**
 * (Re)creates the empty staging tables from the live tables' definitions.
 * `LIKE … INCLUDING ALL` copies columns, defaults, NOT NULL, checks and
 * indexes, so a column `ensureSchema` adds later is staged too. It does not copy
 * foreign keys; those are recreated pointing at the staging tables. Each
 * statement commits on its own, so the live tables are locked only for the
 * instant `LIKE` reads their definition.
 */
export async function createStaging(): Promise<void> {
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
}

/** Drops the staging tables if they exist. Safe at any point, including after a swap. */
export async function dropStaging(): Promise<void> {
  await getDb().execute(
    sql`DROP TABLE IF EXISTS ${sql.join([...STAGING_TABLES].reverse().map(ident), sql`, `)}`
  );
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
        SELECT ${cols} FROM json_populate_recordset(NULL::${staging}, ${JSON.stringify(rows)}::json)`
  );
}

/** Refreshes planner statistics on the staged tables before they go live. */
export async function analyzeStaging(): Promise<void> {
  await getDb().execute(sql`ANALYZE ${sql.join(STAGING_TABLES.map(ident), sql`, `)}`);
}

function isLockTimeout(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === '55P03') return true;
  }
  return false;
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
 * what this run wrote: a staged table that does not hold exactly that many
 * rows is never swapped in.
 */
export async function swapStaging(expectedCombos: number, opts: SwapOptions = {}): Promise<void> {
  const lockTimeoutMs = opts.lockTimeoutMs ?? SWAP_LOCK_TIMEOUT_MS;
  const attempts = opts.attempts ?? SWAP_ATTEMPTS;
  const backoffMs = opts.backoffMs ?? SWAP_BACKOFF_MS;
  const db = getDb();

  const staged = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM ${ident(`combos${STAGING_SUFFIX}`)}`
  );
  if (staged.rows[0]?.n !== expectedCombos) {
    throw new Error(
      `staged combos hold ${staged.rows[0]?.n} rows, expected ${expectedCombos}; not swapping`
    );
  }

  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`);
        await tx.execute(
          sql`LOCK TABLE ${sql.join(LIVE_TABLES.map(ident), sql`, `)} IN ACCESS EXCLUSIVE MODE`
        );
        const renames = await indexRenames(tx);
        await tx.execute(
          sql`DROP TABLE ${sql.join([...LIVE_TABLES].reverse().map(ident), sql`, `)}`
        );
        for (const table of LIVE_TABLES) {
          await tx.execute(
            sql`ALTER TABLE ${ident(table + STAGING_SUFFIX)} RENAME TO ${ident(table)}`
          );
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
      if (!isLockTimeout(err)) throw err;
      if (attempt >= attempts) {
        throw new Error(
          `swap gave up: readers held the combo tables past the ${lockTimeoutMs} ms lock timeout on all ${attempts} attempts`,
          { cause: err }
        );
      }
      const wait = backoffMs * 2 ** (attempt - 1);
      logger.warn(
        `[combos] swap attempt ${attempt} waited ${lockTimeoutMs} ms for readers; retrying in ${wait} ms`
      );
      await sleep(wait);
    }
  }
}
