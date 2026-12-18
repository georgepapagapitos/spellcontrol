import { forwardRef, type ReactNode } from 'react';
import { useSearchCards } from '@/lib/search/use-search-cards';
import { CardSearchResults, type CardSearchResultsView } from './CardSearchResults';
import { type CardSearchResultsHandle } from '@/lib/search/use-results-keys';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Finish } from '@/types/index';
import { EmptyState } from '@/components/shared/EmptyState';
import { Button } from '@/components/shared/Button';
import { LoadError } from '@/components/shared/LoadError';
import '@/styles/inline-card-search.css';

/** Result layouts: `list` (thumbnail rows — the default everywhere this panel
 *  is embedded), `grid` (card-image tiles, preview-first), `compact`
 *  (text-only rows). Grid/compact are offered by the standalone /search page. */
export type InlineCardSearchView = CardSearchResultsView;

interface Props {
  /** The shared collection search term — this panel never owns an input. */
  query: string;
  /** Result layout. Defaults to the thumbnail-row list. */
  view?: InlineCardSearchView;
  /** When provided, a Hide control is shown that calls this. */
  onClose?: () => void;
  /**
   * Add action. Defaults to adding the card to the collection
   * (`store.addCard`). Pass to retarget the same results UI elsewhere — e.g.
   * the list view adds a list entry instead. Receives the chosen printing and
   * finish (finish omitted on a plain quick-add → the result's default).
   * Retargeted adds hide the collection-only extras (quantity/condition/
   * language pickers and the remove-last-added undo).
   */
  onAdd?: (card: ScryfallCard, finish?: Finish) => Promise<void> | void;
  /**
   * Fired after ANY successful add — quick-add or a specific printing —
   * regardless of whether `onAdd` was passed. Doesn't replace the default
   * collection-add behavior (`onAdd` does that); it's a side-channel for a
   * host that needs to react to "a card just landed" without owning the add
   * itself, e.g. the import-review unresolved-name repair row collapsing
   * once its search produces a match.
   */
  onAdded?: (card: ScryfallCard, finish?: Finish) => void;
  /** Pass-through to {@link CardSearchResults} — see its own doc comment. */
  onActiveChange?: (card: ScryfallCard | null) => void;
  /**
   * Page through every Scryfall match behind "Show more" instead of stopping at
   * the first 60 (board E341). Default off: the add-card sheets keep the short
   * preview. /search and /tags turn it on.
   */
  paged?: boolean;
  /**
   * A page whose whole content is these results (/search) passes this: a
   * query with no match then gets the full empty state with a way forward
   * ("Reset search" empties the box), not one quiet line. An embedded panel
   * leaves it off and keeps the line.
   */
  onClearQuery?: () => void;
  /** Controls over the results (the layout toggle). Rendered only while
   *  there are results to lay out, or they are on their way. */
  toolbar?: ReactNode;
}

const RESULT_LIMIT = 60;
const PAGE_SIZE = 10;

/**
 * Live Scryfall search-and-add results panel, driven entirely by the
 * collection's own search bar (no second input — typing up top updates
 * these results). The trigger that opens it lives in the grid/list as
 * the trailing card/row. The row, its add/undo/toast behavior and the
 * preview carousel all live in {@link CardSearchResults}, shared with
 * {@link AddCardSearchPanel} so this panel and the Add-cards sheet can't
 * drift apart.
 *
 * Renders no input of its own — a host with one on screen (SearchPage,
 * ListAddCardSheet, ListDetailView's Scryfall panel, the import review's
 * unresolved-name repair row, ...) drives keyboard navigation through the
 * forwarded ref (`moveActive` / `addActive`) and `onActiveChange`, typically
 * via the shared `useResultsKeys` hook. TagsPage's own search box queries
 * tags, not these card results, so it leaves the ref unwired.
 */
export const InlineCardSearch = forwardRef<CardSearchResultsHandle, Props>(
  function InlineCardSearch(
    {
      query,
      view = 'list',
      onClose,
      onAdd,
      onAdded,
      onActiveChange,
      paged = false,
      onClearQuery,
      toolbar,
    },
    ref
  ) {
    const q = query.trim();
    const { results, loading, error, total, hasMore, loadingMore, moreError, loadMore, retry } =
      useSearchCards<ScryfallCard>(query, { limit: RESULT_LIMIT, paged });
    const noMatch = q.length >= 2 && !loading && !error && results.length === 0;

    return (
      <div className={`inline-card-search${view === 'grid' ? ' inline-card-search--grid' : ''}`}>
        {/* A layout toggle over nothing reads as broken (E1164, P3-8), and
            one that shows while a search runs and then vanishes on no match
            shifts the page: it waits for results. */}
        {results.length > 0 && !error && toolbar}
        {/* The page-level empty state and failure name the query themselves,
            so on the page the head waits for results too (no shift). */}
        {(!onClearQuery || results.length > 0) && (
          <div className="inline-card-search-head">
            <span className="inline-card-search-head-title">Scryfall results for “{q}”</span>
            {onClose && (
              <button type="button" className="inline-card-search-hide" onClick={onClose}>
                Hide
              </button>
            )}
          </div>
        )}
        {q.length < 2 && <p className="inline-card-search-status">Type at least two characters.</p>}
        {q.length >= 2 && loading && (
          <p className="inline-card-search-status">Searching Scryfall…</p>
        )}
        {error && <LoadError message={error} onRetry={retry} />}
        {noMatch &&
          (onClearQuery ? (
            <EmptyState
              status
              tagline={`No cards match “${q}”.`}
              hint="Check the spelling, or try fewer words. Search syntax lists what each term does."
              actions={<Button onClick={onClearQuery}>Reset search</Button>}
            />
          ) : (
            <EmptyState compact status className="inline-card-search-status">
              No cards on Scryfall match “{q}”.
            </EmptyState>
          ))}
        <CardSearchResults
          ref={ref}
          results={results}
          view={view}
          pageSize={PAGE_SIZE}
          total={total}
          hasMore={hasMore}
          loadingMore={loadingMore}
          moreError={moreError}
          onLoadMore={paged ? loadMore : undefined}
          onAdd={onAdd}
          onAdded={onAdded}
          onActiveChange={onActiveChange}
        />
      </div>
    );
  }
);
