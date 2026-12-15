import {
  BRACKET_SCHEME,
  legacyBracketMap,
  normalizeBracket,
  type BracketScheme,
} from '@spellcontrol/deck-metrics';

/**
 * Bracket numbers stored on server rows (`deck_publications`, `deck_feedback`),
 * read in today's bracket scheme (E1153). Each row carries a `bracket_scheme`
 * stamp of the scheme its numbers were written under; NULL means the row
 * predates the stamp and is legacy. The map runs on read, so a row is never
 * rewritten; a republish or a feedback edit writes a fresh stamp.
 *
 * `current` reads `BRACKET_SCHEME` from the package import at call time (never
 * a module-level copy), so a test can flip it.
 */
export function storedBracket(
  bracket: number | null,
  scheme: string | null | undefined,
  current: BracketScheme = BRACKET_SCHEME
): number | null {
  return normalizeBracket(bracket, scheme, current);
}

/** A publication row's two bracket columns, read in today's scheme. */
export function publishedBrackets(
  row: { bracket: number | null; estimated_bracket: number | null; bracket_scheme?: string | null },
  current: BracketScheme = BRACKET_SCHEME
): { bracket: number | null; estimatedBracket: number | null } {
  return {
    bracket: storedBracket(row.bracket, row.bracket_scheme, current),
    estimatedBracket: storedBracket(row.estimated_bracket, row.bracket_scheme, current),
  };
}

/**
 * The SQL twin of {@link storedBracket}, for a WHERE clause: `column` read in
 * today's scheme, off the row's `schemeColumn` stamp. While the map is dormant
 * this is the bare column, so the query plan is unchanged. Both names are
 * code-owned identifiers and the scheme is a typed constant, never user input.
 */
export function storedBracketSql(
  column: string,
  schemeColumn: string,
  current: BracketScheme = BRACKET_SCHEME
): string {
  const moves = legacyBracketMap(current);
  if (moves.length === 0) return column;
  const cases = moves.map(([from, to]) => `WHEN ${from} THEN ${to}`).join(' ');
  return `(CASE WHEN ${schemeColumn} IS DISTINCT FROM '${current}' THEN (CASE ${column} ${cases} ELSE ${column} END) ELSE ${column} END)`;
}
