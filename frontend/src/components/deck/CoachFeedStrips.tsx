import type { JSX } from 'react';
import { ChevronRight } from 'lucide-react';
import { InfoTip } from '@/components/overlays/InfoTip';
import { Button } from '@/components/shared/Button';
import type { BracketFitPlan } from '@/deck-builder/services/deckBuilder/bracketFit';
import type { CutLane } from '@/lib/coach/coach-cut-swaps';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { FILTER_LABELS, type FilterId } from './coach-feed-filters';

/** What each budget-swap confidence badge means (budget lane only). */
export function BudgetConfidenceStrip(): JSX.Element {
  return (
    <div className="coach-feed-budget-strip">
      <span className="coach-feed-budget-summary">
        How close each cheaper pick is to the card it replaces:
      </span>
      <InfoTip
        label="budget confidence"
        text={
          <ul className="info-tip-list">
            <li>
              <strong>Drop-in</strong>: near-identical, swap freely.
            </li>
            <li>
              <strong>Sidegrade</strong>: a lateral trade, a bit less played.
            </li>
            <li>
              <strong>Budget</strong>: a real downgrade for the savings.
            </li>
          </ul>
        }
      />
    </div>
  );
}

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

/** The one row that opens the upgrade plan (E458). */
export function UpgradePlanEntry({ onOpen }: { onOpen: () => void }): JSX.Element {
  return (
    <button type="button" className="upgrade-plan-entry" onClick={onOpen}>
      <span className="upgrade-plan-entry-text">
        <span className="upgrade-plan-entry-title">Upgrade plan</span>
        <span className="upgrade-plan-entry-hint">
          Spend a budget on the best swaps for this deck
        </span>
      </span>
      <ChevronRight width={18} height={18} aria-hidden />
    </button>
  );
}

/** What a lane says when it has no rows: hidden by a toggle (with the way back), or just empty. */
export function EmptyFilterNote({
  filter,
  kind,
  hiddenByOwned,
  onShowUnowned,
  onShowAll,
  onRetry,
}: {
  filter: FilterId;
  /** `unfinished`: the lane is empty only as far as the lookups that loaded. */
  kind: 'owned' | 'off-meta' | 'none' | 'unfinished';
  hiddenByOwned: number;
  onShowUnowned: () => void;
  onShowAll: () => void;
  onRetry?: () => void;
}): JSX.Element {
  const lane = filter === 'all' ? '' : FILTER_LABELS[filter] + ' ';
  if (kind === 'owned') {
    return (
      <div className="coach-feed-empty-filter coach-feed-empty-owned">
        <p>
          {hiddenByOwned === 1 ? 'The only' : `All ${hiddenByOwned}`} {lane}
          suggestion{hiddenByOwned === 1 ? ' is a card' : 's are cards'} you don't own yet.
        </p>
        <Button variant="link" onClick={onShowUnowned}>
          Show unowned too
        </Button>
      </div>
    );
  }
  if (kind === 'off-meta') {
    return (
      <div className="coach-feed-empty-filter coach-feed-empty-owned">
        <p>No off-meta {lane}picks right now. This lane's suggestions are all played staples.</p>
        <Button variant="link" onClick={onShowAll}>
          Show all suggestions
        </Button>
      </div>
    );
  }
  if (kind === 'unfinished') {
    return (
      <div className="coach-feed-empty-filter coach-feed-empty-owned">
        <p>Some card prices and details didn't load, so this list may be short.</p>
        {onRetry && (
          <Button variant="link" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    );
  }
  return <p className="coach-feed-empty-filter">No {lane}suggestions right now.</p>;
}
