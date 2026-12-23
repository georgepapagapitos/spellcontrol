import { countCards } from '@/lib/util/format-count';
import { EmptyState } from '../components/shared/EmptyState';
import { PageHeader } from '@/components/app-shell/PageHeader';
import { HubPage } from '@/components/app-shell/HubPage';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  List as ListIconLucide,
  Plus,
} from 'lucide-react';
import './SetsPage.css';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Finish } from '../types';
import { fetchPrintings, getSetCards, getSetMap, useSetMap, type SetMap } from '@/lib/api';
import {
  CARD_SEARCH_MIN_CHARS,
  SET_SORT_LABEL,
  completionPct,
  computeSetProgress,
  computeSldDropProgress,
  filterSetRows,
  overlaySetOwnership,
  searchCollectionCardSets,
  releaseYear,
  searchSldDrops,
  sortSetRows,
  type CardSetMatch,
  type SetGridRow,
  type SetSortKey,
} from '@/lib/cards/set-completion';
import {
  SLD_CODE,
  SLD_UNASSIGNED,
  dropsForNumber,
  resolveSldDropName,
  useSldDrops,
  type SldDropsIndex,
} from '@/lib/cards/sld-drops';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { type SelectOption } from '@/lib/util/select-option';
import { SearchPill } from '@/components/search/SearchPill';
import { ViewModeToggle } from '@/components/shared/ViewModeToggle';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { useCollectionStore } from '../store/collection';
import { useAwaitingFirstPull } from '@/lib/sync/use-awaiting-first-pull';
import { useToastsStore } from '../store/toasts';
import { CardPreview } from '@/components/card/CardPreview';
import { RarityBadge } from '../components/shared/RarityBadge';
import { Tabs } from '@/components/overlays/Tabs';
import { MeterBar } from '../components/shared/MeterBar';
import { useSealMoment } from '../components/shared/SealMoment';
import { CardName } from '@/components/shared/CardName';
import { Button } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { ArtBadge } from '@/components/shared/ArtBadge';
import { DropRowList, SetProgressRow } from './sets/SetProgressRow';
import { LoadError } from '@/components/shared/LoadError';

/** Sets whose 100%-completion seal already fired this app-open (STYLE_GUIDE
 *  "Completion moments": once per subject per app-open). */
const celebratedSetComplete = new Set<string>();

const CARD_REVEAL_STEP = 6;

export function SetsPage() {
  const { code } = useParams();
  return code ? <SetDetail code={code} /> : <SetsIndex />;
}

const SORT_OPTIONS: SelectOption<SetSortKey>[] = (
  Object.entries(SET_SORT_LABEL) as [SetSortKey, string][]
).map(([value, label]) => ({ value, label }));

const SORT_STORAGE_KEY = 'sets-sort';

function loadSort(): SetSortKey {
  const saved = localStorage.getItem(SORT_STORAGE_KEY);
  return saved && saved in SET_SORT_LABEL ? (saved as SetSortKey) : 'release';
}

// Checklist layout (grid of card images / dense list rows), persisted per
// device like the collection view mode. Grid default per STYLE_GUIDE E127.
type SetDetailView = 'grid' | 'list';

const DETAIL_VIEW_KEY = 'sets-detail-view';

function loadDetailView(): SetDetailView {
  return localStorage.getItem(DETAIL_VIEW_KEY) === 'list' ? 'list' : 'grid';
}

// ── Card → sets search results (hub "Cards in your collection" section) ─────

interface CardLineProps {
  setCode: string;
  collectorNumber: string;
  setMap: SetMap | undefined;
  sldIndex: SldDropsIndex | null | undefined;
  /** Owned copies of this printing; shown as ×N when > 1. */
  qty?: number;
  /** Owned/Missing badge (all-printings rows only). */
  owned?: boolean;
}

/** One compact "this card lives in this set" line, linking to the checklist. */
function CardSetLine({ setCode, collectorNumber, setMap, sldIndex, qty, owned }: CardLineProps) {
  const meta = setMap?.[setCode];
  // SLD printings deep-link straight to their drop when the map knows it.
  let to = `/collection/sets/${setCode.toLowerCase()}`;
  if (setCode === SLD_CODE && sldIndex) {
    const drops = dropsForNumber(sldIndex, collectorNumber);
    if (drops[0]) to += `?drop=${encodeURIComponent(drops[0].name)}`;
  }
  const setName = meta?.name || setCode;
  return (
    <li>
      <Link
        to={to}
        className="sets-card-line"
        aria-label={`${setName}, #${collectorNumber}${
          owned === undefined ? '' : owned ? ', owned' : ', missing'
        }`}
      >
        {meta?.iconSvgUri ? (
          <img src={meta.iconSvgUri} alt="" aria-hidden className="sets-card-line-icon" />
        ) : (
          <span className="sets-card-line-icon sets-row-icon-ph" aria-hidden />
        )}
        <span className="sets-card-line-name">{setName}</span>
        <span className="sets-card-line-meta">
          {releaseYear(meta?.releasedAt ?? '') && (
            <span>{releaseYear(meta?.releasedAt ?? '')}</span>
          )}
          <span>#{collectorNumber}</span>
          {qty !== undefined && qty > 1 && <span>×{qty}</span>}
        </span>
        {owned !== undefined && (
          <Chip className="sets-card-badge" tone={owned ? 'success' : 'neutral'}>
            {owned ? 'Owned' : 'Missing'}
          </Chip>
        )}
      </Link>
    </li>
  );
}

const PRINTINGS_PREVIEW = 8;

type PrintingsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'done'; printings: ScryfallCard[] };

/** One matched card: its owned sets, plus an on-demand full printing list. */
function CardMatchGroup({
  match,
  setMap,
  sldIndex,
}: {
  match: CardSetMatch;
  setMap: SetMap | undefined;
  sldIndex: SldDropsIndex | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<PrintingsState>({ status: 'idle' });
  const [showEvery, setShowEvery] = useState(false);

  const ownedSorted = useMemo(
    () =>
      [...match.printings].sort((a, b) =>
        (setMap?.[b.setCode]?.releasedAt ?? '').localeCompare(setMap?.[a.setCode]?.releasedAt ?? '')
      ),
    [match.printings, setMap]
  );

  const loadAll = () => {
    setAll({ status: 'loading' });
    fetchPrintings(match.name)
      .then((printings) => setAll({ status: 'done', printings }))
      .catch(() => setAll({ status: 'error' }));
  };

  const toggleAll = () => {
    const next = !open;
    setOpen(next);
    if (next && all.status === 'idle') loadAll();
  };

  const bodyId = `sets-card-printings-${match.name.replace(/\W+/g, '-').toLowerCase()}`;
  const visible =
    all.status === 'done'
      ? showEvery
        ? all.printings
        : all.printings.slice(0, PRINTINGS_PREVIEW)
      : [];

  return (
    <div className="sets-card-group">
      <h3 className="sets-card-group-name">{match.name}</h3>
      <ul className="list-stack list-stack--flush sets-card-lines">
        {ownedSorted.map((p) => (
          <CardSetLine
            key={`${p.setCode}:${p.collectorNumber}`}
            setCode={p.setCode}
            collectorNumber={p.collectorNumber}
            qty={p.qty}
            setMap={setMap}
            sldIndex={sldIndex}
          />
        ))}
      </ul>
      <button
        type="button"
        className="sets-card-expander"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggleAll}
      >
        All printings
        {open ? (
          <ChevronUp width={14} height={14} strokeWidth={1.8} aria-hidden />
        ) : (
          <ChevronDown width={14} height={14} strokeWidth={1.8} aria-hidden />
        )}
      </button>
      <div id={bodyId} hidden={!open}>
        {all.status === 'loading' && (
          <p className="sets-status" role="status">
            Loading printings…
          </p>
        )}
        {all.status === 'error' && (
          <LoadError message="Couldn't load printings." onRetry={loadAll} />
        )}
        {all.status === 'done' &&
          (all.printings.length === 0 ? (
            <p className="sets-status" role="status">
              Scryfall lists no printings for {match.name}.
            </p>
          ) : (
            <>
              <ul className="list-stack list-stack--flush sets-card-lines">
                {visible.map((card) => {
                  const code = (card.set ?? '').toUpperCase();
                  const cn = card.collector_number ?? '';
                  return (
                    <CardSetLine
                      key={card.id}
                      setCode={code}
                      collectorNumber={cn}
                      owned={match.printings.some(
                        (p) => p.setCode === code && p.collectorNumber === cn
                      )}
                      setMap={setMap}
                      sldIndex={sldIndex}
                    />
                  );
                })}
              </ul>
              {!showEvery && all.printings.length > PRINTINGS_PREVIEW && (
                <button
                  type="button"
                  className="sets-card-expander"
                  onClick={() => setShowEvery(true)}
                >
                  Show all {all.printings.length} printings
                </button>
              )}
            </>
          ))}
      </div>
    </div>
  );
}

function SetsIndex() {
  const cards = useCollectionStore((s) => s.cards);
  const hydrating = useCollectionStore((s) => s.hydrating);
  const awaitingFirstPull = useAwaitingFirstPull();
  // The collection is still arriving (local hydrate, or a fresh device's first
  // pull): show the loader, not "No sets to track yet." The empty state used to
  // flash for a frame on every visit, and the short page parked the footer
  // mid-screen before the sets shoved it away (CLS 0.15 on desktop, E1049).
  const setMap = useSetMap();
  // The set list arrives on its own request. Rows painted before it came back
  // were re-sorted newest first, gained their totals and meter bars, and shoved
  // the page down (CLS 0.28 on phone, E1086). Hold the loader until the list is
  // here; a failed fetch stops holding it so the rows still render by code.
  const [setMapFailed, setSetMapFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getSetMap().catch(() => {
      if (!cancelled) setSetMapFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const loadingCollection =
    hydrating || (cards.length === 0 && awaitingFirstPull) || (!setMap && !setMapFailed);
  const sldIndex = useSldDrops();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SetSortKey>(loadSort);

  // One row per set code — Secret Lair stays a single row here; its per-drop
  // breakdown lives inside the SLD page ("Your drops"), not at the top level.
  const progress = useMemo(
    () => sortSetRows(computeSetProgress(cards, setMap), sort),
    [cards, setMap, sort]
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return progress;
    return progress.filter(
      (s) => s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q)
    );
  }, [progress, query]);
  const completeCount = useMemo(() => progress.filter((s) => s.pct === 100).length, [progress]);
  // Secret Lair drops by name, owned or not: Scryfall files every drop under
  // the one SLD set, so the set filter above can't reach them. Same 3-char
  // noise floor as the card search.
  const dropResults = useMemo(
    () =>
      sldIndex && query.trim().length >= CARD_SEARCH_MIN_CHARS
        ? searchSldDrops(cards, sldIndex, query, setMap?.[SLD_CODE]?.iconSvgUri ?? '')
        : [],
    [cards, sldIndex, query, setMap]
  );
  // Card-name search: which sets is this card in? (fires at 3+ characters)
  // The reveal count belongs to the query it was raised for, so typing again
  // starts back at the first handful without a reset effect.
  const [cardReveal, setCardReveal] = useState({ q: '', n: CARD_REVEAL_STEP });
  const cardLimit = cardReveal.q === query ? cardReveal.n : CARD_REVEAL_STEP;
  const cardResults = useMemo(
    () => searchCollectionCardSets(cards, query, cardLimit),
    [cards, query, cardLimit]
  );

  // The Show more button had focus and vanished (the last reveal): hand focus
  // to the closing count line instead of dropping it to the document.
  const [revealed, setRevealed] = useState(false);
  const cardEndRef = useRef<HTMLParagraphElement>(null);
  const allShown = cardResults.total > 0 && cardResults.total <= cardResults.matches.length;
  useEffect(() => {
    if (revealed && allShown && document.activeElement === document.body) {
      cardEndRef.current?.focus();
    }
  }, [revealed, allShown]);

  return (
    <HubPage
      hub="collection"
      section="Sets"
      className="sets-page"
      intro={
        progress.length === 0 ? undefined : (
          <SeparatedList>
            <span>
              {progress.length} {progress.length === 1 ? 'set' : 'sets'} in your collection
            </span>
            {completeCount > 0 && <span>{completeCount} complete</span>}
          </SeparatedList>
        )
      }
    >
      {loadingCollection ? (
        <div className="page-loader page-loader--message" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span className="page-loader-message">Loading your collection…</span>
        </div>
      ) : progress.length === 0 ? (
        <EmptyState
          tagline="No sets to track yet."
          hint="Add or import cards and your set completion shows up here."
          actions={
            <Button variant="primary" to="/collection">
              Add cards
            </Button>
          }
        />
      ) : (
        <>
          <div className="sets-toolbar">
            <SearchPill
              className="sets-search"
              placeholder="Filter sets, drops or cards"
              ariaLabel="Filter sets by name or code, or search Secret Lair drops and cards by name"
              value={query}
              onChange={setQuery}
            />
            <SelectMenu
              ariaLabel="Sort sets"
              value={sort}
              options={SORT_OPTIONS}
              onChange={(s) => {
                setSort(s);
                localStorage.setItem(SORT_STORAGE_KEY, s);
              }}
              className="sets-sort-menu"
            />
          </div>
          {shown.length === 0 && dropResults.length === 0 && cardResults.total === 0 ? (
            <p className="sets-empty" role="status">
              No sets{query.trim().length >= CARD_SEARCH_MIN_CHARS ? ', drops or cards' : ''} match
              “{query.trim()}”.
            </p>
          ) : (
            <>
              {shown.length > 0 && (
                <ul className="list-stack sets-list">
                  {shown.map((s) => (
                    <SetProgressRow key={s.code} s={s} />
                  ))}
                </ul>
              )}
              {dropResults.length > 0 && (
                <section className="sets-detail-drops" aria-label="Secret Lair drops">
                  <h2 className="sets-detail-drops-title">Secret Lair drops</h2>
                  <DropRowList rows={dropResults} query={query} />
                </section>
              )}
              {cardResults.total > 0 && (
                <section className="sets-card-results" aria-label="Cards in your collection">
                  <h2 className="sets-detail-drops-title">Cards in your collection</h2>
                  {cardResults.matches.map((m) => (
                    <CardMatchGroup key={m.name} match={m} setMap={setMap} sldIndex={sldIndex} />
                  ))}
                  {cardResults.total > CARD_REVEAL_STEP && (
                    <p
                      ref={cardEndRef}
                      tabIndex={-1}
                      role="status"
                      aria-live="polite"
                      className="sets-card-more"
                    >
                      {cardResults.total > cardResults.matches.length
                        ? `Showing ${cardResults.matches.length} of ${cardResults.total} cards.`
                        : `Showing all ${cardResults.total} cards.`}
                    </p>
                  )}
                  {cardResults.total > cardResults.matches.length && (
                    <Button
                      onClick={() => {
                        setRevealed(true);
                        setCardReveal({ q: query, n: cardLimit + CARD_REVEAL_STEP });
                      }}
                    >
                      Show{' '}
                      {Math.min(CARD_REVEAL_STEP, cardResults.total - cardResults.matches.length)}{' '}
                      more
                    </Button>
                  )}
                </section>
              )}
            </>
          )}
        </>
      )}
    </HubPage>
  );
}

type FetchState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; cards: ScryfallCard[] };

const LOADING: FetchState = { status: 'loading' };

type OwnFilter = 'all' | 'owned' | 'missing';

function SetDetail({ code }: { code: string }) {
  const upper = code.toUpperCase();
  const setMap = useSetMap();
  const meta = setMap?.[upper];
  const collection = useCollectionStore((s) => s.cards);
  const addCard = useCollectionStore((s) => s.addCard);
  const pushToast = useToastsStore((s) => s.push);

  // Secret Lair drop filter (E140): `?drop=<name>` narrows the flat SLD
  // checklist to one drop (or the unassigned remainder). Inert for other sets.
  const [searchParams, setSearchParams] = useSearchParams();
  const isSld = upper === SLD_CODE;
  const sldIndex = useSldDrops();
  const rawDropParam = isSld ? searchParams.get('drop') : null;
  // A link saved under an older spelling of the drop still opens it (E1129).
  const dropParam =
    rawDropParam && rawDropParam !== SLD_UNASSIGNED
      ? resolveSldDropName(sldIndex, rawDropParam)
      : rawDropParam;

  // Result is keyed by code+attempt; a key mismatch (new set / retry) reads
  // as loading, so the effect never has to set state synchronously.
  const [attempt, setAttempt] = useState(0);
  const fetchKey = `${code}:${attempt}`;
  const [result, setResult] = useState<{
    key: string;
    state: Exclude<FetchState, { status: 'loading' }>;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    getSetCards(code)
      .then((cards) => {
        if (!cancelled) setResult({ key: fetchKey, state: { status: 'done', cards } });
      })
      .catch(() => {
        if (!cancelled)
          setResult({
            key: fetchKey,
            state: {
              status: 'error',
              message: navigator.onLine
                ? "Couldn't load this set's card list from Scryfall."
                : "You're offline. Set checklists need a connection.",
            },
          });
      });
    return () => {
      cancelled = true;
    };
  }, [code, fetchKey]);
  const state: FetchState = result && result.key === fetchKey ? result.state : LOADING;

  const allRows = useMemo(
    () => (state.status === 'done' ? overlaySetOwnership(state.cards, collection, upper) : []),
    [state, collection, upper]
  );
  const rows = useMemo(() => {
    if (!dropParam || !sldIndex) return allRows;
    if (dropParam === SLD_UNASSIGNED) {
      return allRows.filter(
        (r) => dropsForNumber(sldIndex, r.card.collector_number ?? '').length === 0
      );
    }
    return allRows.filter((r) =>
      dropsForNumber(sldIndex, r.card.collector_number ?? '').some((d) => d.name === dropParam)
    );
  }, [allRows, dropParam, sldIndex]);
  const ownedCount = useMemo(() => rows.filter((r) => r.qty > 0).length, [rows]);
  const pct = completionPct(ownedCount, rows.length);
  const setName = meta?.name || upper;
  /** What this checklist is: the drop when filtered, else the set. */
  const displayName =
    dropParam && dropParam !== SLD_UNASSIGNED
      ? dropParam
      : dropParam === SLD_UNASSIGNED
        ? 'Secret Lair · unassigned'
        : setName;
  const dropOptions = useMemo<SelectOption<string>[]>(
    () =>
      sldIndex
        ? [
            { value: '', label: 'All drops' },
            ...sldIndex.drops.map((d) => ({ value: d.name, label: d.name })),
            { value: SLD_UNASSIGNED, label: 'Unassigned' },
          ]
        : [],
    [sldIndex]
  );
  const dropReleasedAt =
    (dropParam &&
      dropParam !== SLD_UNASSIGNED &&
      sldIndex?.drops.find((d) => d.name === dropParam)?.releasedAt) ||
    '';
  // Per-drop completion over the owned SLD cards — the in-set "Your drops"
  // list (collection-local; renders even while the checklist fetch is out).
  const dropRows = useMemo(
    () =>
      isSld && sldIndex ? computeSldDropProgress(collection, sldIndex, meta?.iconSvgUri ?? '') : [],
    [isSld, sldIndex, collection, meta?.iconSvgUri]
  );
  // Name search over EVERY drop, owned or not (the list above holds only the
  // drops the collection touches).
  const [dropQuery, setDropQuery] = useState('');
  const dropSearchRows = useMemo(
    () =>
      isSld && sldIndex
        ? searchSldDrops(collection, sldIndex, dropQuery, meta?.iconSvgUri ?? '')
        : [],
    [isSld, sldIndex, collection, dropQuery, meta?.iconSvgUri]
  );

  // Seal moment on an observed <100% → 100% transition (never on mount of an
  // already-complete set), once per set per app-open.
  const { fire: fireSealMoment, moment: sealMoment } = useSealMoment();
  const prevPct = useRef<number | null>(null);
  const prevSealKey = useRef<string>('');
  const sealKey = dropParam ? `${upper}:${dropParam}` : upper;
  useLayoutEffect(() => {
    // Switching drops swaps the whole checklist — never read the old drop's
    // pct as "before" for the new one.
    if (prevSealKey.current !== sealKey) {
      prevSealKey.current = sealKey;
      prevPct.current = null;
    }
    if (rows.length > 0 && prevPct.current !== null && prevPct.current < 100 && pct === 100) {
      if (!celebratedSetComplete.has(sealKey)) {
        celebratedSetComplete.add(sealKey);
        fireSealMoment();
        pushToast({
          message: `${displayName} complete: all ${countCards(rows.length)} collected.`,
          tone: 'success',
        });
      }
    }
    prevPct.current = rows.length > 0 ? pct : null;
  }, [pct, rows.length, sealKey, displayName, fireSealMoment, pushToast]);

  const [filter, setFilter] = useState<OwnFilter>('all');
  const [query, setQuery] = useState('');
  const [view, setViewRaw] = useState<SetDetailView>(loadDetailView);
  const setView = (v: SetDetailView) => {
    setViewRaw(v);
    localStorage.setItem(DETAIL_VIEW_KEY, v);
  };
  // Search narrows the checklist first; the ownership tabs then count within
  // the searched scope (mirrors the collection's "N of M" behavior). The
  // completion meter above stays whole-checklist — search never distorts it.
  const searched = useMemo(() => filterSetRows(rows, query), [rows, query]);
  const searchedOwned = useMemo(() => searched.filter((r) => r.qty > 0).length, [searched]);
  const filtered = useMemo(
    () =>
      filter === 'owned'
        ? searched.filter((r) => r.qty > 0)
        : filter === 'missing'
          ? searched.filter((r) => r.qty === 0)
          : searched,
    [searched, filter]
  );

  // Carousel over the filtered rows; missing cards are synthetic EnrichedCards
  // (same trick as InlineCardSearch) so CardPreview can render them.
  const previewCards = useMemo(
    () => filtered.map((r) => scryfallToEnrichedCard(r.card)),
    [filtered]
  );
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [addedCounts, setAddedCounts] = useState<Record<string, number>>({});

  const addFromSet = async (card: ScryfallCard) => {
    const finish: Finish = (
      !card.finishes || card.finishes.includes('nonfoil') ? 'nonfoil' : card.finishes[0]
    ) as Finish;
    await addCard(card, finish);
    setAddedCounts((prev) => ({ ...prev, [card.id]: (prev[card.id] ?? 0) + 1 }));
  };

  return (
    <div className="sets-page sets-detail">
      {sealMoment}
      <Link to="/collection/sets" className="sets-back">
        <ArrowLeft width={16} height={16} aria-hidden /> All sets
      </Link>
      <PageHeader
        title={
          <span className="sets-detail-name">
            {meta?.iconSvgUri && (
              <img src={meta.iconSvgUri} alt="" aria-hidden className="sets-detail-icon" />
            )}
            {displayName}
          </span>
        }
        meta={
          <SeparatedList>
            <span className="sets-row-code">{upper}</span>
            {dropParam ? (
              <>
                <span>Secret Lair drop</span>
                {dropReleasedAt && <span>released {dropReleasedAt}</span>}
              </>
            ) : (
              meta?.releasedAt && <span>released {meta.releasedAt}</span>
            )}
          </SeparatedList>
        }
      />

      {isSld && sldIndex && (
        <div className="sets-drop-picker">
          <SelectMenu
            label="Drop"
            ariaLabel="Filter by Secret Lair drop"
            searchable
            searchPlaceholder="Search drops…"
            value={dropParam ?? ''}
            options={dropOptions}
            onChange={(v) => {
              setSearchParams(v ? { drop: v } : {}, { replace: true });
              setPreviewIndex(null);
            }}
            className="sets-drop-picker-menu"
          />
        </div>
      )}

      {isSld && sldIndex && !dropParam && (
        <section className="sets-detail-drops" aria-label="Secret Lair drops">
          <div className="sets-detail-drops-head">
            <h2 className="sets-detail-drops-title">{dropQuery.trim() ? 'Drops' : 'Your drops'}</h2>
            <SearchPill
              className="sets-search"
              placeholder="Search all drops"
              ariaLabel="Search every Secret Lair drop by name"
              value={dropQuery}
              onChange={setDropQuery}
            />
          </div>
          {dropQuery.trim() ? (
            dropSearchRows.length > 0 ? (
              <DropRowList rows={dropSearchRows} query={dropQuery} />
            ) : (
              <p className="sets-empty" role="status">
                No drops match “{dropQuery.trim()}”.
              </p>
            )
          ) : dropRows.length > 0 ? (
            <ul className="list-stack sets-list">
              {dropRows.map((s) => (
                <SetProgressRow key={s.drop} s={s} />
              ))}
            </ul>
          ) : (
            <p className="sets-empty">No Secret Lair cards in your collection yet.</p>
          )}
        </section>
      )}

      {state.status === 'loading' && (
        <div aria-busy="true">
          <p className="sets-status" role="status">
            Loading the {displayName} checklist…
          </p>
          <div className="set-grid" aria-hidden>
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className="collection-grid-item set-grid-skeleton" />
            ))}
          </div>
        </div>
      )}

      {state.status === 'error' && (
        <LoadError message={state.message} onRetry={() => setAttempt((a) => a + 1)} />
      )}

      {state.status === 'done' && (
        <>
          <div className="sets-detail-progress">
            <p className="sets-detail-count" role="status">
              <SeparatedList>
                <span>
                  <strong>
                    {ownedCount}/{rows.length}
                  </strong>{' '}
                  collected
                </span>
                <span>{pct}%</span>
              </SeparatedList>
              {pct === 100 && (
                <CheckCircle2
                  className="sets-detail-complete-icon"
                  width={16}
                  height={16}
                  aria-hidden
                  strokeWidth={2}
                />
              )}
            </p>
            <MeterBar
              value={ownedCount}
              max={rows.length}
              size="md"
              minPct={1.5}
              color={pct === 100 ? 'var(--brand-seal-gold)' : undefined}
            />
          </div>

          <div className="sets-toolbar sets-detail-toolbar">
            <SearchPill
              className="sets-search"
              placeholder="Search this set"
              ariaLabel="Search this checklist by card name or collector number"
              value={query}
              onChange={(next) => {
                setQuery(next);
                setPreviewIndex(null);
              }}
            />
            <ViewModeToggle<SetDetailView>
              ariaLabel="Checklist view"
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

          <Tabs
            ariaLabel="Filter cards by ownership"
            variant="scrollable"
            value={filter}
            onChange={(f) => {
              setFilter(f);
              setPreviewIndex(null);
            }}
            tabs={[
              { id: 'all', label: 'All', count: searched.length },
              { id: 'owned', label: 'Owned', count: searchedOwned },
              { id: 'missing', label: 'Missing', count: searched.length - searchedOwned },
            ]}
          />

          {filtered.length === 0 ? (
            <p className="sets-status" role="status">
              {query.trim()
                ? `No cards in ${displayName} match “${query.trim()}”.`
                : filter === 'missing'
                  ? `You own every card in ${displayName}.`
                  : filter === 'owned'
                    ? `Nothing from ${displayName} yet.`
                    : `Scryfall lists no cards for ${displayName}.`}
            </p>
          ) : view === 'grid' ? (
            <div className="set-grid">
              {filtered.map((r, idx) => (
                <SetTile key={r.card.id} row={r} onOpen={() => setPreviewIndex(idx)} />
              ))}
            </div>
          ) : (
            <ul className="list-stack list-stack--flush set-list">
              {filtered.map((r, idx) => (
                <SetListRow key={r.card.id} row={r} onOpen={() => setPreviewIndex(idx)} />
              ))}
            </ul>
          )}

          {previewIndex !== null && previewCards[previewIndex] && (
            <CardPreview
              source="search"
              cards={previewCards}
              index={previewIndex}
              binderName=""
              sectionLabels={[]}
              pageNumbers={[]}
              totalPages={0}
              onIndexChange={setPreviewIndex}
              onClose={() => setPreviewIndex(null)}
              getActions={(i) => {
                const row = filtered[i];
                if (!row) return [];
                const added = addedCounts[row.card.id] ?? 0;
                return [
                  {
                    key: 'add',
                    icon:
                      added > 0 ? (
                        <Check width={18} height={18} strokeWidth={2} aria-hidden />
                      ) : (
                        <Plus width={18} height={18} strokeWidth={2} aria-hidden />
                      ),
                    label: added > 0 ? `Added ×${added}` : row.qty > 0 ? 'Add another' : 'Add',
                    onClick: () => void addFromSet(row.card),
                  },
                ];
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Dense checklist row — the list-view sibling of SetTile (same aria/behavior). */
function SetListRow({ row, onOpen }: { row: SetGridRow; onOpen: () => void }) {
  const { card, qty } = row;
  const thumb =
    card.image_uris?.small ||
    card.card_faces?.[0]?.image_uris?.small ||
    card.image_uris?.normal ||
    card.card_faces?.[0]?.image_uris?.normal;
  const missing = qty === 0;
  return (
    <li>
      <button
        type="button"
        className={`set-list-row${missing ? ' is-missing' : ''}`}
        onClick={onOpen}
        aria-label={`${card.name}, #${card.collector_number}, ${
          missing ? 'missing' : `owned${qty > 1 ? ` ×${qty}` : ''}`
        }`}
      >
        {thumb ? (
          <img src={thumb} alt="" aria-hidden loading="lazy" className="set-list-thumb" />
        ) : (
          <span className="set-list-thumb set-list-thumb-ph" aria-hidden />
        )}
        <span className="set-list-num">#{card.collector_number}</span>
        <span className="truncate-fill set-list-name">
          <CardName card={card} />
        </span>
        {qty > 1 && <span className="set-list-qty">×{qty}</span>}
        {card.rarity && <RarityBadge rarity={card.rarity} />}
        <Chip className="sets-card-badge" tone={missing ? 'neutral' : 'success'}>
          {missing ? 'Missing' : 'Owned'}
        </Chip>
      </button>
    </li>
  );
}

function SetTile({ row, onOpen }: { row: SetGridRow; onOpen: () => void }) {
  const { card, qty } = row;
  const img = card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal;
  const missing = qty === 0;
  return (
    <div
      role="button"
      tabIndex={0}
      className={`collection-grid-item grid-1x set-grid-item${missing ? ' is-missing' : ''}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      aria-label={`${card.name}, #${card.collector_number}, ${
        missing ? 'missing' : `owned${qty > 1 ? ` ×${qty}` : ''}`
      }`}
    >
      {img ? (
        <img src={img} alt={card.name} loading="lazy" className="collection-grid-img" />
      ) : (
        <div className="collection-grid-placeholder">{card.name}</div>
      )}
      {card.rarity && <RarityBadge rarity={card.rarity} className="collection-grid-rarity" />}
      <div className="collection-grid-corner">
        <ArtBadge className="collection-grid-set set-grid-num">#{card.collector_number}</ArtBadge>
        {qty > 1 && (
          <ArtBadge className="collection-grid-qty">
            <span className="collection-grid-qty-x" aria-hidden="true">
              ×
            </span>
            {qty}
          </ArtBadge>
        )}
      </div>
      {missing && (
        <Chip className="set-grid-missing-chip" aria-hidden>
          Missing
        </Chip>
      )}
    </div>
  );
}
