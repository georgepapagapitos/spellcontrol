import type { JSX } from 'react';
import { Button } from '@/components/shared/Button';
import type { BracketFitPlan } from '@/deck-builder/services/deckBuilder/bracketFit';
import type { CutLane } from '@/lib/coach/coach-cut-swaps';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { formatMoney } from '@/lib/collection/format-money';
import { PRESETS } from './upgrade-plan-sheet-data';

/** The bracket-fit lane's summary line (a plan that is not already aligned). */
export function BracketFitStrip({ plan }: { plan: BracketFitPlan }): JSX.Element {
  return (
    <div className="coach-feed-bracket-strip">
      <span className="coach-feed-bracket-summary">{plan.summary}</span>
      {plan.note && <span className="coach-feed-bracket-note">{plan.note}</span>}
    </div>
  );
}

/**
 * What the Cuts lane shows besides its rows (E540 S6): the existing skeleton
 * while each cut is paired with its replacement (at most about 4 s), a note when
 * the rows are today's unpaired ones (the deck can't be scored, or the pairing
 * failed, with a retry), and the empty state when every cut had no replacement.
 */
export function CutsLaneStatus({
  lane,
  loading,
  rows,
  onRetry,
}: {
  lane: CutLane;
  loading: boolean;
  /** Rows the lane shows. */
  rows: number;
  onRetry: () => void;
}): JSX.Element | null {
  if (loading) return <DeckAnalysisSkeleton status="pending" />;
  if (lane.note && rows > 0) {
    return (
      <div className="coach-feed-collection-strip">
        <span className="coach-feed-collection-summary">
          {lane.note === 'fallback'
            ? 'No replacements for these cuts right now.'
            : lane.note === 'combos-slow'
              ? "Combos were still loading, so these cuts aren't paired with replacements yet."
              : lane.note === 'cards-slow'
                ? "Replacement cards were still loading, so these cuts aren't paired yet."
                : "Couldn't pair these cuts with replacements."}
        </span>
        {lane.note !== 'fallback' && (
          <Button variant="link" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  if (rows === 0 && lane.withheld > 0) {
    return (
      <p className="coach-feed-empty-filter">
        Nothing to cut. No weak card here has a better one to take its place.
      </p>
    );
  }
  return null;
}

/** The upgrade plan's way in (E458). */
export function PlanBox({ onOpen }: { onOpen: () => void }): JSX.Element {
  const [first, second] = PRESETS.map((n) => formatMoney(n, { wholeDollars: true }));
  return (
    <section className="coach-plan" aria-labelledby="coach-plan-title">
      <div>
        <h2 id="coach-plan-title" className="coach-plan-title">
          Have a budget?
        </h2>
        <p>
          Get the best swaps for {first}, {second} or any amount.
        </p>
      </div>
      <Button onClick={onOpen}>Plan upgrades</Button>
    </section>
  );
}
