import type { JSX } from 'react';
import './DeckAnalysisSkeleton.css';
import { LoadError } from '@/components/shared/LoadError';
import { noPageSubject, type EdhrecGap } from '@/deck-builder/services/edhrec/missing';

export interface DeckAnalysisSkeletonProps {
  /**
   * 'pending' shows the shimmer placeholder; 'error' shows a failure message +
   * retry. An EDHREC reason (E1174) is a PARTIAL analysis — the bracket
   * already computed fine locally, but this lane is EDHREC-derived: 'no-page'
   * says EDHREC has none (no Retry), 'unreachable' and 'offline' are a failed
   * load with Retry, and 'loading' (the page is being fetched again) is the
   * shimmer.
   */
  status: 'pending' | 'error' | EdhrecGap;
  /** Retries the failed/stalled analysis. Omit to hide the retry affordance. */
  onRetry?: () => void;
  /** A Retry is being answered: the button says so. */
  retrying?: boolean;
  /** A partner pair: the no-page note says "these commanders". */
  pair?: boolean;
}

/**
 * The Power/Tune tabs' (and CoachFeed's) shared "analysis not ready yet"
 * placeholder — shimmer bars while the first commander-deck analysis is
 * in-flight, or a plain failure message + retry once it's given up (E162).
 * Previously this shimmer block was the ONLY state these surfaces rendered:
 * a fetch failure (EDHREC unreachable, an un-indexed commander, a stalled
 * request) left it shimmering "Analyzing your deck…" forever with no signal
 * that anything had gone wrong and no way to try again.
 */
export function DeckAnalysisSkeleton({
  status,
  onRetry,
  retrying,
  pair,
}: DeckAnalysisSkeletonProps): JSX.Element {
  if (status === 'error') {
    return (
      <div className="deck-analysis-skeleton is-error">
        <p className="deck-analysis-skeleton-eyebrow">Analysis unavailable</p>
        <LoadError message="Couldn't analyze this deck." onRetry={onRetry} retrying={retrying} />
      </div>
    );
  }
  // A partial result: what is current stays, and the note says which part is
  // missing. No page is a fact, not a failure (a polite status, no Retry).
  if (status === 'no-page') {
    return (
      <div className="deck-analysis-skeleton is-error" role="status" aria-live="polite">
        <p className="deck-analysis-skeleton-eyebrow">Some analysis is missing</p>
        <p className="deck-analysis-skeleton-error-text">
          {`EDHREC has no page for ${noPageSubject(pair)} yet, so there are no EDHREC suggestions. `}
          Bracket and win conditions are current.
        </p>
      </div>
    );
  }
  if (status === 'unreachable' || status === 'offline') {
    return (
      <div className="deck-analysis-skeleton is-error">
        <p className="deck-analysis-skeleton-eyebrow">Some analysis is missing</p>
        <LoadError
          tone="partial"
          message={
            status === 'offline'
              ? "You're offline. EDHREC suggestions load once you're back online."
              : "Couldn't reach EDHREC. Bracket and win conditions are current."
          }
          onRetry={onRetry}
          retrying={retrying}
        />
      </div>
    );
  }

  return (
    <div
      className="deck-analysis-skeleton"
      role="status"
      aria-label="Analyzing your deck…"
      aria-live="polite"
    >
      <p className="deck-analysis-skeleton-eyebrow">Analyzing your deck…</p>
      <div className="deck-analysis-skeleton-bar is-headline" />
      <div className="deck-analysis-skeleton-bar is-body" />
      <div className="deck-analysis-skeleton-bar is-body is-short" />
      <div className="deck-analysis-skeleton-lane">
        <div className="deck-analysis-skeleton-bar is-body" />
        <div className="deck-analysis-skeleton-bar is-body is-short" />
      </div>
      <div className="deck-analysis-skeleton-lane">
        <div className="deck-analysis-skeleton-bar is-body" />
        <div className="deck-analysis-skeleton-bar is-body is-short" />
      </div>
    </div>
  );
}
