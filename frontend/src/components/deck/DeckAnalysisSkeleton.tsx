import type { JSX } from 'react';
import { Button } from '@/components/shared/Button';
import './DeckAnalysisSkeleton.css';
import { LoadError } from '@/components/shared/LoadError';

export interface DeckAnalysisSkeletonProps {
  /**
   * 'pending' shows the shimmer placeholder; 'error' shows a failure message +
   * retry. 'edhrec-missing' shows the same failure shape for a PARTIAL
   * analysis — the bracket already computed fine locally, but this lane is
   * EDHREC-derived and EDHREC couldn't be reached.
   */
  status: 'pending' | 'error' | 'edhrec-missing';
  /** Retries the failed/stalled analysis. Omit to hide the retry affordance. */
  onRetry?: () => void;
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
export function DeckAnalysisSkeleton({ status, onRetry }: DeckAnalysisSkeletonProps): JSX.Element {
  if (status === 'error') {
    return (
      <div className="deck-analysis-skeleton is-error">
        <p className="deck-analysis-skeleton-eyebrow">Analysis unavailable</p>
        <LoadError message="Couldn't analyze this deck." onRetry={onRetry} />
      </div>
    );
  }
  // A partial result, not a failure: what is current stays, and the note says
  // which part is missing (a polite status, not LoadError's alert).
  if (status === 'edhrec-missing') {
    return (
      <div className="deck-analysis-skeleton is-error" role="status" aria-live="polite">
        <p className="deck-analysis-skeleton-eyebrow">Some analysis is missing</p>
        <p className="deck-analysis-skeleton-error-text">
          Couldn't reach EDHREC. Bracket and win conditions are current. EDHREC suggestions are
          missing.
          {onRetry && (
            <>
              {' '}
              <Button variant="link" onClick={onRetry}>
                Retry
              </Button>
            </>
          )}
        </p>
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
