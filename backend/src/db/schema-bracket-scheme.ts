/**
 * The bracket scheme stamps (E1153): the scheme a row's bracket numbers were
 * written under. NULL is a row from before the stamp and reads as legacy, so
 * once the scheme flips a legacy 4 reads (and filters) as 5. Rows are mapped on
 * read, never rewritten (publications/bracket-scheme.ts).
 *
 * - `deck_publications.bracket_scheme`: for `bracket` and `estimated_bracket`.
 * - `deck_feedback.bracket_scheme`: for `bracket_suggestion`.
 *
 * Raw ALTERs here because db/index.ts is at its size ceiling; the Drizzle
 * columns are in db/schema.ts. Runs after both tables exist, in ensureSchema()
 * and the test schema, through FEATURE_TABLES_DDL.
 */
export const BRACKET_SCHEME_DDL = `
    ALTER TABLE deck_publications ADD COLUMN IF NOT EXISTS bracket_scheme TEXT;
    ALTER TABLE deck_feedback ADD COLUMN IF NOT EXISTS bracket_scheme TEXT;
`;
