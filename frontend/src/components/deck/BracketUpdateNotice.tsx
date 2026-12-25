import './BracketBreakdown.css';
import { useState, type JSX } from 'react';
import { BRACKET_SCHEME, DECEMBER_2026_BRACKET_SCHEME } from '@spellcontrol/deck-metrics';
import { bracketLabel } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { safeLocalStorage } from '@/lib/util/safe-local-storage';
import { formatBracketLabel } from '@/lib/deck-analysis/format-bracket-label';
import { KeepTogether } from '@/components/shared/SeparatedList';
import { Button } from '@/components/shared/Button';

/** Set once the owner has read the December 2026 notice (ruling D10). */
export const BRACKET_UPDATE_SEEN_KEY = 'spellcontrol-bracket-update-2026-12-seen';

/**
 * The one-time note that the brackets changed under the reader's feet: a deck
 * that read 4 last week can read 5 today with no card changed. Shown until
 * dismissed, once per device, and only while the app runs the new scheme.
 */
export function BracketUpdateNotice(): JSX.Element | null {
  const [seen, setSeen] = useState(
    () =>
      BRACKET_SCHEME !== DECEMBER_2026_BRACKET_SCHEME ||
      safeLocalStorage.getItem(BRACKET_UPDATE_SEEN_KEY) === '1'
  );
  if (seen) return null;
  return (
    <div className="bracket-update-notice" role="note" aria-label="Bracket update">
      <p className="bracket-update-notice-text">
        <strong>The brackets changed on December 14, 2026.</strong> Bracket 4 is now{' '}
        <KeepTogether>{bracketLabel(4)}</KeepTogether>, with up to six Game Changers, and what was
        Bracket 4 reads as <KeepTogether>{formatBracketLabel(5)}</KeepTogether>. Estimates use the
        new rules.
      </p>
      <div className="bracket-update-notice-actions">
        {/* The checker page holds the FAQ this points at, so no link there. */}
        {typeof window !== 'undefined' && window.location.pathname !== '/bracket' && (
          <a className="text-link" href="/bracket">
            What changed
          </a>
        )}
        <Button
          variant="link"
          onClick={() => {
            void safeLocalStorage.setItem(BRACKET_UPDATE_SEEN_KEY, '1');
            setSeen(true);
          }}
        >
          Got it
        </Button>
      </div>
    </div>
  );
}
