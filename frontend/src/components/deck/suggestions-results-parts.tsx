import { Button } from '@/components/shared/Button';
import { LoadError } from '@/components/shared/LoadError';
import { noPageSubject, type EdhrecMissing } from '@/deck-builder/services/edhrec/missing';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import { hiddenGemReason } from '@/deck-builder/services/deckBuilder/hiddenGems';
import type { SuggestionRow } from '@/lib/coach/deck-suggestions';
import type { CarouselEntry } from './useCardCarousel';

/**
 * The way out of the suggestion list into a real search of the typed text (the
 * panel's one input, so the query carries over). `trailing` is the footer under
 * the rows; without it the buttons sit inside the zero-match message.
 */
export function SuggestionsHandoff({
  trailing,
  onSearchCollection,
  onSearchScryfall,
}: {
  trailing?: boolean;
  onSearchCollection: () => void;
  onSearchScryfall: () => void;
}) {
  const actions = (
    <div className="card-search-empty-actions" role="group" aria-label="Search further">
      <Button onClick={onSearchCollection}>Search your collection</Button>
      <Button onClick={onSearchScryfall}>Search all of Scryfall</Button>
    </div>
  );
  return trailing ? <div className="card-search-handoff">{actions}</div> : actions;
}

/**
 * The Suggestions tab when the deck's analysis has no EDHREC page (E1174). An
 * unreachable EDHREC is a load failure with a Retry; offline says so in the
 * offline copy and keeps Retry (`navigator.onLine` can be wrong). A commander
 * EDHREC has no page for gets an honest note and the searches that still
 * work, never a Retry that can't succeed.
 */
export function SuggestionsUnavailable({
  reason,
  pair,
  onRetry,
  onSearchCollection,
  onSearchScryfall,
}: {
  reason: EdhrecMissing;
  /** A partner pair: the no-page note says "these commanders". */
  pair?: boolean;
  onRetry?: () => void;
  onSearchCollection: () => void;
  onSearchScryfall: () => void;
}) {
  if (reason === 'no-page') {
    return (
      <div className="card-search-empty-wrap">
        {/* Spoken here: the panel's announcer stays quiet for every reason. */}
        <p className="card-search-empty" role="status">
          {`EDHREC has no page for ${noPageSubject(pair)} yet, so there are no staples to suggest.`}
        </p>
        <SuggestionsHandoff
          onSearchCollection={onSearchCollection}
          onSearchScryfall={onSearchScryfall}
        />
      </div>
    );
  }
  const message =
    reason === 'offline'
      ? "You're offline. Suggestions load once you're back online."
      : "Couldn't reach EDHREC for suggestions.";
  return <LoadError message={message} onRetry={onRetry} />;
}

/** Context line under the art: why a card surfaced (EDHREC % / role, or the combo it completes). */
export function suggestionPreviewEntries(rows: SuggestionRow[]): CarouselEntry[] {
  return rows.map((row) => {
    if (row.kind === 'combo') {
      return {
        name: row.name,
        label: row.produces ? `Completes: ${row.produces}` : 'Completes a combo',
      };
    }
    if (row.kind === 'gem') {
      return {
        name: row.name,
        label: row.signals?.length ? hiddenGemReason({ signals: row.signals }) : 'Hidden gem',
      };
    }
    const info = classifyInclusion(row.inclusion);
    const pct = info.kind === 'pct' ? `In ${info.pct}% of decks` : 'Off-meta';
    return { name: row.name, label: row.roleLabel ? `${pct} · ${row.roleLabel}` : pct };
  });
}
