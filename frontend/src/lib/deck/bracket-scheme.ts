/**
 * Read a deck's saved bracket numbers in today's bracket scheme (E1153).
 *
 * A stated bracket (`bracketOverride`) carries the deck's `bracketScheme`
 * stamp; a build's target (`generationContext.targetBracket`, and the same
 * field inside its saved customization) carries `generationContext.bracketScheme`;
 * a build report carries its own, and so does a persisted estimate
 * (`bracketEstimation.scheme`, set by `persistedEstimate`). A missing stamp means the number predates
 * the December 2026 update. See `bracketScheme.ts` in @spellcontrol/deck-metrics
 * for the map and why it runs on read instead of rewriting the synced row.
 *
 * Type-only imports from the store keep this a leaf module.
 */
import {
  BRACKET_SCHEME,
  normalizeBracket,
  normalizeEstimatedBracket,
  normalizeStatedBracket,
  stampEstimate,
  normalizeTargetBracket,
  type BracketScheme,
} from '@spellcontrol/deck-metrics';
import type { BuildReport } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';

type Bracket = 1 | 2 | 3 | 4 | 5;

/** The owner's stated bracket, or null/undefined when none is set. */
export function statedBracket(
  deck: Pick<Deck, 'bracketOverride' | 'bracketScheme'>,
  current: BracketScheme = BRACKET_SCHEME
): Bracket | null | undefined {
  return normalizeStatedBracket(deck.bracketOverride, deck.bracketScheme, current);
}

/**
 * True when the owner set the deck's bracket before the scheme in use and
 * reading it in `current` moved the number (an old 4 that now reads 5), so the
 * surface can say why the deck shows a bracket its owner never picked (E1153,
 * ruling D10).
 */
export function statedBeforeUpdate(
  deck: Pick<Deck, 'bracketOverride' | 'bracketScheme'>,
  current: BracketScheme = BRACKET_SCHEME
): boolean {
  const raw = deck.bracketOverride;
  return raw != null && statedBracket(deck, current) !== raw;
}

/**
 * The bracket to show for a deck everywhere it surfaces: the user's manual
 * override when set, otherwise the live auto estimate. Returns undefined when
 * neither exists (no override and the estimate hasn't been computed yet).
 * The override is read in today's bracket scheme. Re-exported by the store.
 */
export function effectiveBracket(
  deck: Pick<Deck, 'bracketOverride' | 'bracketScheme' | 'bracketEstimation'>,
  current: BracketScheme = BRACKET_SCHEME
): number | undefined {
  return statedBracket(deck, current) ?? estimatedBracket(deck, current);
}

/** The deck's persisted estimate, read in `current` off the estimate's own stamp. */
export function estimatedBracket(
  deck: Pick<Deck, 'bracketEstimation'>,
  current: BracketScheme = BRACKET_SCHEME
): number | undefined {
  return normalizeEstimatedBracket(deck.bracketEstimation, current);
}

type Estimation = NonNullable<Deck['bracketEstimation']>;

/** An estimate as the app persists it: stamped with the scheme it was computed under. */
export function persistedEstimate<E extends Estimation | undefined>(estimation: E): E {
  return (estimation ? stampEstimate(estimation, BRACKET_SCHEME) : estimation) as E;
}

/**
 * A persisted estimate read in today's scheme, for a view that shows it but
 * never recomputes it (a visitor's copy of a shared deck). Returns the same
 * object when nothing moves.
 */
export function estimateInCurrentScheme<E extends Estimation | undefined>(
  estimation: E,
  current: BracketScheme = BRACKET_SCHEME
): E {
  if (!estimation) return estimation;
  const bracket = normalizeEstimatedBracket(estimation, current);
  return (
    bracket === estimation.bracket ? estimation : { ...estimation, bracket, scheme: current }
  ) as E;
}

/** The patch that sets (or clears) a stated bracket, stamped with today's scheme. */
export function bracketOverridePatch(
  bracketOverride: Bracket | null
): Pick<Deck, 'bracketOverride' | 'bracketScheme'> {
  return { bracketOverride, bracketScheme: BRACKET_SCHEME };
}

/**
 * The bracket a generated deck was built for (its saved settings first, then
 * the context's own field), or undefined for a hand-built deck.
 */
export function builtForBracket(
  gc: Deck['generationContext'] | undefined,
  current: BracketScheme = BRACKET_SCHEME
): number | 'all' | undefined {
  if (!gc) return undefined;
  const target = gc.customization?.targetBracket ?? gc.targetBracket;
  return normalizeTargetBracket(target, gc.bracketScheme, current);
}

/** One saved target bracket off a generation context, read in today's scheme. */
export function contextTargetBracket<T extends number | 'all' | null | undefined>(
  target: T,
  gc: Deck['generationContext'] | undefined,
  current: BracketScheme = BRACKET_SCHEME
): T {
  return normalizeTargetBracket(target, gc?.bracketScheme, current);
}

/** A build report's target and build-time estimate, read in today's scheme. */
export function reportBrackets<R extends Pick<BuildReport, 'targetBracket' | 'estimatedBracket'>>(
  report: R & { bracketScheme?: BracketScheme },
  current: BracketScheme = BRACKET_SCHEME
): R {
  const targetBracket = normalizeTargetBracket(report.targetBracket, report.bracketScheme, current);
  const estimatedBracket = normalizeBracket(report.estimatedBracket, report.bracketScheme, current);
  return targetBracket === report.targetBracket && estimatedBracket === report.estimatedBracket
    ? report
    : { ...report, targetBracket, estimatedBracket };
}
