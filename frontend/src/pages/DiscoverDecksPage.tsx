import './DiscoverDecksPage.css';
import { LayoutGrid, List as ListIconLucide, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DiscoverPanel, DiscoverSwitch } from '@/components/decks/DiscoverSwitch';
import { HubPage } from '@/components/app-shell/HubPage';
import {
  DiscoverDeckTile,
  DiscoverTileSkeleton,
  DISCOVER_SKELETON_COUNT,
  type DiscoverTileView,
} from '@/components/decks/DiscoverDeckTile';
import { DiscoverFiltersPopover } from '@/components/decks/DiscoverFiltersPopover';
import { TrendingRail } from '../components/aggregates/TrendingRail';
import { PreconsRail } from '@/components/decks/PreconsRail';
import { DiscoverSearch } from '@/components/decks/DiscoverSearch';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { type SelectOption } from '@/lib/util/select-option';
import { ViewModeToggle } from '@/components/shared/ViewModeToggle';
import { EmptyState } from '@/components/shared/EmptyState';
import { FilterChipsRow, type FilterChipDescriptor } from '../components/shared/FilterChipsRow';
import { colorChipLabel } from '@/lib/search/filter-summary';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { BRACKET_LABELS } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  listDiscoverDecks,
  type DiscoverDeck,
  type DiscoverSortKey,
} from '@/lib/discover/discover-client';
import {
  parseDiscoverFiltersFromSearchParams,
  discoverFiltersToSearchParams,
  DISCOVER_BUDGET_LABELS,
  NO_DISCOVER_FILTERS,
  type DiscoverFilters,
} from '@/lib/discover/discover-filters';
import { computeBuildablePercent } from '@/lib/discover/discover-buildable';
import { useStoredSort } from '@/lib/util/use-stored-sort';
import { useStoredView } from '@/lib/util/use-stored-view';
import { useDocumentTitle } from '@/lib/util/use-document-title';
import { useAuth } from '../store/auth';
import { useCollectionStore } from '../store/collection';

import { userMessage } from '@/lib/util/user-error';
import { Button } from '@/components/shared/Button';
import { resultCountLabel } from '@/lib/search/result-count-label';
type DiscoverSortField = DiscoverSortKey | 'buildable';

// No sort here has a real asc/desc — the server always orders each column
// one way, and `buildable` wants highest-percent-first. `useStoredSort`'s dir
// is only ever flipped by re-picking the same option in the dropdown, which
// is inert since it's never read; kept only to reuse that hook's persistence
// (DecksIndexPage's own pattern) rather than hand-rolling one.
const DISCOVER_SORT_DIR: Record<DiscoverSortField, 'asc' | 'desc'> = {
  newest: 'desc',
  'most-copied': 'desc',
  'most-viewed': 'desc',
  'most-liked': 'desc',
  buildable: 'desc',
};

const BASE_SORT_OPTIONS: SelectOption<DiscoverSortField>[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'most-copied', label: 'Most copied' },
  { value: 'most-viewed', label: 'Most viewed' },
  { value: 'most-liked', label: 'Most liked' },
];

/**
 * /decks/discover — filterable/sortable browse of every public deck on the
 * platform (`w2-discover-filters-sort`). Unauthenticated read — the
 * search box, filters popover, and grid/list toggle work
 * identically for guests and signed-in users; only the `buildable` sort
 * (percent of the viewer's OWN collection each deck builds from) is
 * authed + non-empty-collection gated, and is computed entirely client-side
 * — never sent to the server.
 */
export function DiscoverDecksPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const searchKey = searchParams.toString();
  // `?source=precons` is the precons shelf (PreconsRail's "View all"): the
  // same grid, search and filters over the house account's precons. It isn't
  // a filter, so Clear all keeps it; the header's link is the way back.
  const precons = searchParams.get('source') === 'precons';
  const source = precons ? 'precons' : 'community';
  useDocumentTitle(precons ? 'Commander precons' : 'Discover public decks');
  // Memoized off that stable string key, not the `searchParams` object
  // itself (react-router doesn't guarantee its identity is stable across
  // renders) — so the fetch effect/callbacks below can depend on `filters`
  // directly without refetching on every unrelated re-render.
  const filters = useMemo(
    () => parseDiscoverFiltersFromSearchParams(new URLSearchParams(searchKey)),
    [searchKey]
  );
  const setFilters = (next: DiscoverFilters) => {
    const params = discoverFiltersToSearchParams(next);
    if (precons) params.set('source', 'precons');
    setSearchParams(params, { replace: true });
  };

  const authed = useAuth((s) => s.status === 'authed');
  const collectionCards = useCollectionStore((s) => s.cards);
  const buildableAvailable = authed && collectionCards.length > 0;
  // Oracle ids the viewer owns — mirrors `ownership-lens.ts`'s own
  // `byOracle` construction (same store, same field, same undefined-filter).
  const ownedOracleIds = useMemo(() => {
    if (!buildableAvailable) return null;
    const set = new Set<string>();
    for (const c of collectionCards) if (c.oracleId) set.add(c.oracleId);
    return set;
  }, [buildableAvailable, collectionCards]);

  const sortOptions = useMemo<SelectOption<DiscoverSortField>[]>(
    () =>
      buildableAvailable
        ? [...BASE_SORT_OPTIONS, { value: 'buildable', label: 'Percent buildable' }]
        : BASE_SORT_OPTIONS,
    [buildableAvailable]
  );
  const { sortField, toggleSort } = useStoredSort<DiscoverSortField>(
    'discover-sort',
    DISCOVER_SORT_DIR,
    'newest'
  );
  const [view, setView] = useStoredView<DiscoverTileView>(
    'discover-view',
    ['grid', 'list'],
    'grid'
  );

  // `buildable` never reaches the server — it re-sorts the already-fetched
  // page(s) client-side below.
  const serverSort: DiscoverSortKey = sortField === 'buildable' ? 'newest' : sortField;

  const [decks, setDecks] = useState<DiscoverDeck[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  // Always-current ref for handleLoadMore's async callback below to check
  // itself against — a load-more in flight when the sort/filters change
  // underneath it must not append its (now stale) results onto the fresh
  // page-1 list the effect below just replaced them with. Updated from an
  // effect, never during render (react-hooks/refs forbids the latter).
  const fetchKey = `${serverSort}|${searchKey}`;
  const fetchKeyRef = useRef(fetchKey);
  useEffect(() => {
    fetchKeyRef.current = fetchKey;
  }, [fetchKey]);

  // Render-phase reset when the fetch key changes — React's own recommended
  // alternative to a synchronous setState at the top of an effect body (which
  // react-hooks/set-state-in-effect flags as cascading an extra render); same
  // "previous value" comparison idiom CommanderSearch.tsx's `prevOwnedOnly`
  // already uses in this codebase. Resets to page 1, discarding the
  // accumulated Load-More list and any stale load-more error, per spec.
  const [prevFetchKey, setPrevFetchKey] = useState(fetchKey);
  if (prevFetchKey !== fetchKey) {
    setPrevFetchKey(fetchKey);
    setLoading(true);
    setError(null);
    setLoadMoreError(null);
  }

  // Imperative reload for the Retry button (an event handler, not an
  // effect — setState there is unproblematic).
  const loadFirstPage = useCallback(() => {
    setLoading(true);
    setError(null);
    listDiscoverDecks({ page: 1, sort: serverSort, source, ...filters })
      .then((res) => {
        setDecks(res.decks);
        setPage(res.page);
        setHasMore(res.hasMore);
      })
      .catch((err: unknown) => {
        setError(
          userMessage(err, "Couldn't load public decks. Check your connection and try again.")
        );
      })
      .finally(() => setLoading(false));
  }, [serverSort, source, filters]);

  // Fetches page 1 whenever sort/filters change (the render-phase block
  // above already flipped `loading`/reset `error` for this render). Every
  // setState here lives inside the promise callbacks, not the effect body
  // itself, so react-hooks/set-state-in-effect has nothing to flag.
  useEffect(() => {
    let cancelled = false;
    listDiscoverDecks({ page: 1, sort: serverSort, source, ...filters })
      .then((res) => {
        if (cancelled) return;
        setDecks(res.decks);
        setPage(res.page);
        setHasMore(res.hasMore);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          userMessage(err, "Couldn't load public decks. Check your connection and try again.")
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverSort, source, filters]);

  const handleLoadMore = useCallback(() => {
    const requestKey = fetchKey;
    setLoadingMore(true);
    setLoadMoreError(null);
    listDiscoverDecks({ page: page + 1, sort: serverSort, source, ...filters })
      .then((res) => {
        // Stale — sort/filters changed (and page 1 already reloaded) while
        // this request was in flight; discard rather than append.
        if (fetchKeyRef.current !== requestKey) return;
        setDecks((prev) => [...prev, ...res.decks]);
        setPage(res.page);
        setHasMore(res.hasMore);
      })
      .catch((err: unknown) => {
        setLoadMoreError(userMessage(err, "Couldn't load more decks. Try again."));
      })
      .finally(() => setLoadingMore(false));
  }, [page, serverSort, source, filters, fetchKey]);

  // Client-side buildable resort over the full accumulated (all Load-More
  // pages fetched so far) list. Stable: a fresh `[...decks].sort()` off the
  // same fetch-order source array ties-breaks by that original order every
  // time (Array#sort is spec-guaranteed stable), so repeated renders of the
  // same decks/ownedOracleIds don't jitter tile order.
  const displayDecks = useMemo(() => {
    if (sortField !== 'buildable' || !ownedOracleIds) return decks;
    return [...decks].sort(
      (a, b) =>
        computeBuildablePercent(b.cardOracleIds, ownedOracleIds) -
        computeBuildablePercent(a.cardOracleIds, ownedOracleIds)
    );
  }, [decks, sortField, ownedOracleIds]);

  const hasActiveFilters =
    filters.query != null ||
    filters.commander != null ||
    filters.format != null ||
    filters.brackets.length > 0 ||
    filters.colors.length > 0 ||
    filters.budget != null;

  // Active-filter chips — same affordance the collection/lists/decks carry.
  // Filters live in the URL here, so each × is just a narrower setFilters.
  const filterChips = useMemo<FilterChipDescriptor[]>(() => {
    const chips: FilterChipDescriptor[] = [];
    if (filters.commander)
      chips.push({
        id: 'commander',
        label: `Commander: ${filters.commander}`,
        onClear: () => setFilters({ ...filters, commander: null }),
      });
    if (filters.format)
      chips.push({
        id: 'format',
        label: `Format: ${DECK_FORMAT_CONFIGS[filters.format]?.label ?? filters.format}`,
        onClear: () => setFilters({ ...filters, format: null }),
      });
    if (filters.brackets.length > 0)
      chips.push({
        id: 'brackets',
        label: `Bracket: ${filters.brackets.map((n) => BRACKET_LABELS[n] ?? n).join(', ')}`,
        onClear: () => setFilters({ ...filters, brackets: [] }),
      });
    if (filters.colors.length > 0)
      chips.push({
        id: 'colors',
        label: `Color: ${colorChipLabel(filters.colors, filters.colorMode)}`,
        onClear: () => setFilters({ ...filters, colors: [] }),
      });
    if (filters.budget)
      chips.push({
        id: 'budget',
        label: `Budget: ${DISCOVER_BUDGET_LABELS[filters.budget]}`,
        onClear: () => setFilters({ ...filters, budget: null }),
      });
    return chips;
    // setFilters is re-created each render (it closes over setSearchParams);
    // the chips only need to track the filter values themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  return (
    <>
      <HubPage
        hub="decks"
        section="Discover"
        className="decks-index-page"
        intro={
          precons
            ? 'Every Commander precon Wizards has printed.'
            : 'Decks other brewers have published.'
        }
        // On a phone this goes to the ⋮ menu; the Discover tab is the same way
        // back and always shows.
        actions={
          precons ? [{ label: 'Community decks', icon: Users, to: '/decks/discover' }] : undefined
        }
      >
        <DiscoverSwitch value="decks" />

        <DiscoverPanel section="decks">
          {!precons && <TrendingRail enabled={true} />}

          <div className="discover-toolbar">
            <DiscoverSearch
              query={filters.query}
              onQueryChange={(query) => setFilters({ ...filters, query })}
              onPickCommander={(commander) => setFilters({ ...filters, commander, query: null })}
              source={source}
              placeholder={precons ? 'Search precons and commanders…' : undefined}
              trailing={
                <DiscoverFiltersPopover
                  filters={filters}
                  onChange={setFilters}
                  resultLabel={
                    loading || error ? undefined : resultCountLabel(decks.length, 'deck', hasMore)
                  }
                />
              }
            />
            <div className="discover-sort-bar">
              <SelectMenu
                value={sortField}
                options={sortOptions}
                onChange={toggleSort}
                ariaLabel="Sort discover decks by"
              />
              <ViewModeToggle<DiscoverTileView>
                ariaLabel="Discover view mode"
                value={view}
                onChange={setView}
                options={[
                  {
                    value: 'grid',
                    label: 'Grid view',
                    icon: <LayoutGrid width={14} height={14} strokeWidth={1.8} aria-hidden />,
                  },
                  {
                    value: 'list',
                    label: 'List view',
                    icon: <ListIconLucide width={14} height={14} strokeWidth={1.8} aria-hidden />,
                  },
                ]}
              />
            </div>
          </div>

          <FilterChipsRow
            chips={filterChips}
            onClearAll={() => setFilters({ ...NO_DISCOVER_FILTERS })}
          />

          {filters.budget != null && (
            <p className="discover-budget-note">The budget filter skips decks with no price yet.</p>
          )}

          {loading ? (
            <>
              <p role="status" aria-live="polite" className="sr-only">
                Loading public decks…
              </p>
              <ul className={`decks-index-list is-${view}`} aria-hidden="true">
                {Array.from({ length: DISCOVER_SKELETON_COUNT }, (_, i) => (
                  <DiscoverTileSkeleton key={i} view={view} />
                ))}
              </ul>
            </>
          ) : error ? (
            <div className="discover-decks-error" role="alert">
              <span>{error}</span>
              <Button onClick={loadFirstPage} className="discover-decks-error-retry">
                Retry
              </Button>
            </div>
          ) : displayDecks.length === 0 ? (
            hasActiveFilters ? (
              <EmptyState
                tagline={
                  filters.query && filterChips.length === 0
                    ? `No ${precons ? 'precons' : 'public decks'} match “${filters.query}”.`
                    : `No ${precons ? 'precons' : 'public decks'} match these filters.`
                }
                actions={
                  <Button variant="link" onClick={() => setFilters(NO_DISCOVER_FILTERS)}>
                    Clear filters
                  </Button>
                }
              />
            ) : precons ? (
              <EmptyState tagline="Precons are still loading." />
            ) : (
              <EmptyState
                tagline="No public decks yet."
                hint="Publish one of your own from the Decks page to be the first."
              />
            )
          ) : (
            <>
              <ul
                className={`decks-index-list is-${view}`}
                aria-label={precons ? 'Commander precons' : 'Public decks'}
              >
                {displayDecks.map((deck) => (
                  <DiscoverDeckTile
                    key={deck.slug}
                    deck={deck}
                    view={view}
                    onPreconsShelf={precons}
                    buildablePercent={
                      ownedOracleIds
                        ? computeBuildablePercent(deck.cardOracleIds, ownedOracleIds)
                        : null
                    }
                  />
                ))}
              </ul>
              {loadMoreError ? (
                <div className="discover-decks-error" role="alert">
                  <span>{loadMoreError}</span>
                  <Button onClick={handleLoadMore} className="discover-decks-error-retry">
                    Retry
                  </Button>
                </div>
              ) : (
                hasMore && (
                  <div className="discover-decks-load-more">
                    <Button onClick={handleLoadMore} disabled={loadingMore} aria-busy={loadingMore}>
                      {loadingMore && <span className="spinner" aria-hidden="true" />}
                      Load more
                    </Button>
                  </div>
                )
              )}
            </>
          )}

          {/* Below the community grid, not above it: players' decks are this
            page's content, and precons fill in until there are more of them. */}
          {!precons && (
            <PreconsRail
              filters={filters}
              viewAllTo={`/decks/discover?${new URLSearchParams([
                ...discoverFiltersToSearchParams(filters),
                ['source', 'precons'],
              ]).toString()}`}
            />
          )}
        </DiscoverPanel>
      </HubPage>
    </>
  );
}
