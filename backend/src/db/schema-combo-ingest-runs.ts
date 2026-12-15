import { bigint, integer, pgTable, text } from 'drizzle-orm/pg-core';

/** One row per nightly Commander Spellbook ingest (combos/ingest.ts). */
export const comboIngestRuns = pgTable('combo_ingest_runs', {
  id: text('id').primaryKey(),
  startedAt: bigint('started_at', { mode: 'number' }).notNull(),
  finishedAt: bigint('finished_at', { mode: 'number' }),
  combosWritten: integer('combos_written'),
  source: text('source').notNull(),
  error: text('error'),
});
