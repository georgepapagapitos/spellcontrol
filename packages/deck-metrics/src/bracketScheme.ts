/**
 * Which Commander bracket scheme a saved bracket number was written under, and
 * how to read an old one in today's scheme (E1153).
 *
 * The Brackets Beta Update of 2026-12-14 merged the old Bracket 4 (Optimized)
 * and Bracket 5 (cEDH) into a new Bracket 5 and inserted a new Bracket 4. A
 * bracket the owner stated, or a build targeted, before that means something
 * else now: an old 4 is a new 5. Brackets 1-3 keep their numbers.
 *
 * Saved data is mapped when it is READ, never rewritten: deck rows sync
 * last-write-wins per whole row, so a rewrite races other devices and a stale
 * tab pushes the old value straight back. Every place a bracket is written
 * stamps the scheme it was written under; a value without a stamp is legacy.
 *
 * {@link BRACKET_SCHEME} is the December 2026 scheme, the one the bracket
 * names and rules follow, so every legacy 4 reads as 5. (It shipped dormant,
 * at the legacy scheme, and flipped with the new names and rules.)
 */

/** `2025-10`: the scheme of the October 2025 update (4 Optimized, 5 cEDH).
 *  `2026-12`: the 2026-12-14 update (4 High-Power, 5 Unlimited). */
export type BracketScheme = '2025-10' | '2026-12';

export const LEGACY_BRACKET_SCHEME: BracketScheme = '2025-10';
export const DECEMBER_2026_BRACKET_SCHEME: BracketScheme = '2026-12';

/**
 * The scheme the app's bracket names and rules follow today, and the stamp
 * every newly written bracket carries.
 */
export const BRACKET_SCHEME: BracketScheme = DECEMBER_2026_BRACKET_SCHEME;

/*
 * Every reader below takes `current` explicitly, with no default. A default of
 * BRACKET_SCHEME would bind this module's own copy of the constant, which a
 * consumer's test cannot flip; callers pass the BRACKET_SCHEME they import.
 */

/** Narrow an untrusted stamp (a synced row, a JSON column) to a known scheme. */
export function asBracketScheme(value: unknown): BracketScheme | undefined {
  return value === '2025-10' || value === '2026-12' ? value : undefined;
}

/**
 * The `[old, new]` bracket numbers a legacy value moves by when read in
 * `current`: none while `current` is the legacy scheme, `[4, 5]` under the
 * December 2026 one (old 5 is already 5). The one table both the in-memory
 * normalizers and the backend's SQL filters read.
 */
export function legacyBracketMap(current: BracketScheme): ReadonlyArray<readonly [number, number]> {
  return current === DECEMBER_2026_BRACKET_SCHEME ? [[4, 5]] : [];
}

/**
 * A bracket number written under `scheme` (absent = legacy), read in `current`.
 * Old 4 and old 5 both read 5 under the December 2026 scheme; anything else
 * passes through unchanged, including null and undefined.
 */
export function normalizeBracket<T extends number | null | undefined>(
  bracket: T,
  scheme: unknown,
  current: BracketScheme
): T {
  if (typeof bracket !== 'number' || asBracketScheme(scheme) === current) return bracket;
  const moved = legacyBracketMap(current).find(([from]) => from === bracket);
  return (moved ? moved[1] : bracket) as T;
}

/** The owner's stated bracket (`Deck.bracketOverride`), read in `current`. */
export function normalizeStatedBracket<T extends number | null | undefined>(
  bracket: T,
  scheme: unknown,
  current: BracketScheme
): T {
  return normalizeBracket(bracket, scheme, current);
}

/** A build's target bracket (`generationContext.targetBracket`), read in
 *  `current`. `'all'` (no target) passes through. */
export function normalizeTargetBracket<T extends number | 'all' | null | undefined>(
  target: T,
  scheme: unknown,
  current: BracketScheme
): T {
  return typeof target === 'number' ? (normalizeBracket(target, scheme, current) as T) : target;
}

/**
 * A persisted bracket estimate's number, read in `current`. The estimate
 * carries its own `scheme` stamp, set where the app persists it (never by the
 * estimator itself); an unstamped estimate predates the stamp and is legacy.
 * A recompute under the new scheme writes a fresh stamp.
 */
export function normalizeEstimatedBracket(
  estimation: { bracket?: unknown; scheme?: unknown } | null | undefined,
  current: BracketScheme
): number | undefined {
  const bracket = estimation?.bracket;
  if (typeof bracket !== 'number' || !Number.isFinite(bracket)) return undefined;
  return normalizeBracket(bracket, estimation?.scheme, current);
}

/** Stamp an estimate with the scheme it was computed under, for persisting. */
export function stampEstimate<E extends object>(
  estimation: E,
  current: BracketScheme
): E & { scheme: BracketScheme } {
  return { ...estimation, scheme: current };
}
