/**
 * Settings for the pg Pool in `db/index.ts`, kept here because that file is at
 * its line ceiling (file-size-ratchet.test.ts).
 *
 * `DB_CONNECT_TIMEOUT_MS` is the Pool's `connectionTimeoutMillis`. It bounds
 * two different waits:
 *
 * - One connection attempt, TCP through the startup handshake (`pg` clears the
 *   timer on ReadyForQuery). Without it `pg` waits forever, so a host that
 *   accepts the connection and never answers hung the boot with nothing logged
 *   (E1120). 10 s leaves room for a Neon compute waking from suspend, which
 *   takes a few seconds.
 * - A request waiting for a free slot when all `DB_POOL_MAX` connections are
 *   checked out (pg-pool applies the same option there). Before this a request
 *   queued until a slot freed; now it fails after 10 s. That matters while a
 *   long transaction holds a lock other requests block on, because the blocked
 *   requests keep their slots. The combo ingest used to be one: its TRUNCATE
 *   was held while it streamed the Spellbook feed. Since E1123 it loads staging
 *   tables and swaps them in with a short transaction (combos/swap.ts) whose
 *   lock wait is bounded as a whole by SWAP_LOCK_TIMEOUT_MS (2 s), so a combo
 *   query queues for at most about 2 s per swap attempt, five attempts at most.
 *
 * `PG_CONNECT_TIMEOUT_MS` overrides the timeout (the boot test uses 3 s).
 */
export const DB_CONNECT_TIMEOUT_MS = Number(process.env.PG_CONNECT_TIMEOUT_MS) || 10_000;

export const DB_POOL_MAX = 10;
