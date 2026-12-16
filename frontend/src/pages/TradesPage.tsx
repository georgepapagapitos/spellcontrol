import '@/styles/social-shared.css';
import './TradesPage.css';
import { HubPage } from '@/components/app-shell/HubPage';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { useAuth } from '../store/auth';
import { toast } from '../store/toasts';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';
import { EmptyState } from '@/components/shared/EmptyState';
import { SearchPill } from '@/components/search/SearchPill';
import { FriendPicker } from '../components/trade/FriendPicker';
import { Handshake } from 'lucide-react';
import { TradeOfferList } from '../components/trade/TradeOfferList';
import {
  clearTradeHistory,
  listTrades,
  subscribeTradesChanged,
  type TradeOffer,
} from '@/lib/trade/trades-client';

import { userMessage } from '@/lib/util/user-error';
import { Button } from '@/components/shared/Button';
import { Count } from '@/components/shared/Count';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { LoadError } from '@/components/shared/LoadError';
/**
 * `/trades` — every offer the viewer is party to, both directions, one place.
 *
 * Offers otherwise live only inside a friend's hub, so three people mid-trade
 * meant hunting person by person from Home's badge. This is the index that
 * closes that.
 *
 * Grouped by **what the viewer has to do**, not by friend: the whole reason to
 * come here is "what's waiting on me", and a per-friend grouping just rebuilds
 * the hunt one level up. Proposing still lives on the friend hub — it needs
 * that friend's collection — so this page has no composer; every row links to
 * the hub. Counter is reachable from here too: it sends you to the hub with
 * `?counter=<offerId>`, which opens the composer prefilled.
 */

const GROUPS = [
  {
    id: 'needs-you',
    title: 'Needs your answer',
    /** Incoming and still open — the only rows that are actually blocking. */
    match: (o: TradeOffer) => o.status === 'proposed' && !o.mine,
    empty: 'Nothing waiting on you right now.',
  },
  {
    id: 'waiting',
    title: 'Waiting on them',
    match: (o: TradeOffer) => o.status === 'proposed' && o.mine,
    empty: 'You have no offers out.',
  },
  {
    id: 'past',
    title: 'Settled & past',
    match: (o: TradeOffer) => o.status !== 'proposed',
    empty: 'Answered trades land here.',
  },
] as const;

/** Row count past which the page offers a filter. See `searchable` below. */
const SEARCH_THRESHOLD = 12;

/**
 * What a person actually searches this page for: a PERSON ("that trade with
 * Ruby") or a CARD ("where did my Sol Ring go"). Both sides are matched — the
 * card you gave away is as findable as the one you got.
 */
function matchesQuery(offer: TradeOffer, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (offer.counterpartyDisplayName?.toLowerCase().includes(q)) return true;
  if (offer.counterpartyUsername.toLowerCase().includes(q)) return true;
  return [...offer.give, ...offer.receive].some((c) => c.name.toLowerCase().includes(q));
}

function TradesSkeleton() {
  return (
    <div
      className="trades-skeleton"
      aria-label="Loading your trades"
      role="status"
      aria-busy="true"
    >
      <span className="trades-skeleton-bar" />
      <span className="trades-skeleton-bar" />
      <span className="trades-skeleton-bar" />
    </div>
  );
}

/** Every return path of the body, guest gate included, is a HubPage, so the
 *  Social header and strip never move between Friends, Trades and Pods. */
export function TradesPage() {
  return (
    <>
      <TradesPageBody />
    </>
  );
}

function TradesPageBody() {
  const status = useAuth((s) => s.status);
  const signInHref = useSignInPath();
  const navigate = useNavigate();
  const [offers, setOffers] = useState<TradeOffer[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  // The "Clear history" confirm is open.
  const [clearing, setClearing] = useState(false);
  // The "New trade" friend picker is open.
  const [picking, setPicking] = useState(false);
  // Offers are server-authoritative (two parties, no last-write-wins), so
  // every transition re-fetches rather than patching local state — same
  // contract the friend hub's own thread view keeps.
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  // Retry after a failed load: the skeleton, not the stale strip, while it
  // asks again (LoadError's contract). The background refresh above keeps
  // what is on screen instead.
  const retry = useCallback(() => {
    setOffers(null);
    setLoadError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (status !== 'authed') return;
    let cancelled = false;
    listTrades()
      .then((listing) => {
        if (cancelled) return;
        setOffers(listing.offers);
        setTruncated(listing.truncated);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setOffers([]);
        setLoadError(userMessage(err, "Couldn't load your trades. Check your connection."));
      });
    return () => {
      cancelled = true;
    };
  }, [status, attempt]);

  // An offer arriving while this page is open never showed up — the page
  // fetched once on mount and then sat there. `useActivity()`, which feeds the
  // badge that sends people here, already refetches on window focus; matching
  // that cadence is also what stops the two from disagreeing, where you return
  // to the tab and the badge says 1 over a page still showing nothing.
  useEffect(() => {
    if (status !== 'authed') return;
    window.addEventListener('focus', refresh);
    // A settlement applied by the app shell changes rows on this page.
    const unsubscribe = subscribeTradesChanged(refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [status, refresh]);

  if (status === 'guest') {
    return (
      <HubPage hub="social" section="Trades" className="trades-page">
        <div className="friends-signin-prompt">
          <p className="friends-signin-title">Sign in to see your trades</p>
          <p className="friends-signin-body">Trades need an account on both sides.</p>
          <Button variant="primary" to={signInHref}>
            Sign in
          </Button>
        </div>
      </HubPage>
    );
  }

  const loading = offers === null;
  const all = offers ?? [];
  // A failed load is NOT an empty collection. Without the `!loadError` guard
  // the retry banner and "No trades yet." render together, which reads as
  // "you have none" when the truth is "we don't know".
  const isEmpty = !loading && all.length === 0 && !loadError;
  // Errored with nothing to show → the banner above is the whole page. The
  // groups must not render either: their per-group empty lines ("Nothing
  // waiting on you") assert the same thing we don't actually know.
  const showGroups = !loading && all.length > 0;

  // #1532 judged a search box "noise at 3 rows" and was right; that judgement
  // was always going to expire, since history only accumulates. Re-made here
  // deliberately with a threshold instead of a yes/no: past roughly a screenful
  // the three groups stop being scannable and finding "that trade with Ruby"
  // becomes a hunt, which is the exact failure this page exists to end. Below
  // it, the box would be furniture.
  const searchable = all.length > SEARCH_THRESHOLD;
  const visible = searchable ? all.filter((o) => matchesQuery(o, query)) : all;
  const noMatches = searchable && query.trim() !== '' && visible.length === 0;

  // History is the one group that only grows, and the server caps it at 100;
  // one write hides every finished trade rather than a row at a time under the
  // write limiter. Per-side on the server: the other person keeps theirs.
  async function clearHistory() {
    setClearing(false);
    try {
      const n = await clearTradeHistory();
      toast.show({
        message:
          n === 0
            ? 'Nothing to clear yet.'
            : `Removed ${n} ${n === 1 ? 'trade' : 'trades'} from your list.`,
        tone: n === 0 ? 'info' : 'success',
      });
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't clear your trades. Try again."),
        tone: 'error',
      });
    }
    refresh();
  }

  return (
    <HubPage
      hub="social"
      section="Trades"
      className="trades-page"
      actions={[
        {
          label: 'New trade',
          icon: Handshake,
          primary: true,
          opensDialog: true,
          onClick: () => setPicking(true),
        },
      ]}
      intro="Every offer you're part of, either way. Accepting settles both collections."
    >
      {loadError && <LoadError message={loadError} onRetry={retry} />}

      {loading && <TradesSkeleton />}

      {isEmpty && (
        <EmptyState
          status
          tagline="No trades yet."
          hint="Pick a friend and browse their cards."
          actions={
            <Button variant="primary" onClick={() => setPicking(true)} aria-haspopup="dialog">
              Start a trade
            </Button>
          }
        />
      )}

      {searchable && (
        <SearchPill
          value={query}
          onChange={setQuery}
          placeholder="Search by friend or card"
          ariaLabel="Search your trades by friend or card"
          className="trades-search"
        />
      )}

      {noMatches && (
        <EmptyState compact status className="trades-group-empty trades-no-matches">
          No trades match “{query.trim()}”.
        </EmptyState>
      )}

      {showGroups &&
        !noMatches &&
        GROUPS.map((group) => {
          const rows = visible.filter(group.match);
          return (
            <section className="trades-section" key={group.id} aria-labelledby={`${group.id}-head`}>
              <SectionHeader
                as="header"
                className="trades-section-head"
                variant="overline"
                id={`${group.id}-head`}
                titleClassName="trades-section-title"
                title={
                  <>
                    {group.title}
                    {/* aria-hidden like .friends-nav-link-badge: a bare "3" in the
                      section's accessible name reads as noise, and the row count
                      is already carried by the list itself. */}
                    <Count
                      className="trades-section-count"
                      value={rows.length}
                      placement="inline"
                    />
                  </>
                }
                tools={
                  group.id === 'past' &&
                  rows.length > 0 && (
                    <Button
                      variant="link"
                      onClick={() => setClearing(true)}
                      className="trades-section-action"
                    >
                      Clear history
                    </Button>
                  )
                }
              />
              {rows.length === 0 ? (
                // Per-group empty — one compact line. The page-level empty
                // state above owns the full tagline/hint treatment
                // (STYLE_GUIDE § Empty states: micro/in-panel placeholders
                // stay text-only).
                <EmptyState compact className="trades-group-empty">
                  {group.empty}
                </EmptyState>
              ) : (
                <TradeOfferList
                  offers={rows}
                  onChanged={refresh}
                  onCounter={(offer) =>
                    navigate(`/friends/${offer.counterpartyId}?counter=${offer.id}`)
                  }
                  linkCounterparty
                  label={group.title}
                />
              )}
              {/* The server returns at most 100 offers per caller. Only the
                  history group can ever reach that — the other two are open
                  offers — and it is the one that grows forever, so say so
                  rather than letting the list quietly stop. Paging was the
                  alternative and was not worth a control on three groups when
                  two of them can never need it. */}
              {group.id === 'past' && truncated && rows.length > 0 && (
                <p className="trades-group-empty trades-cap-note">
                  Showing your 100 most recent trades. Older ones aren't listed here.
                </p>
              )}
            </section>
          );
        })}

      {picking && <FriendPicker onClose={() => setPicking(false)} />}

      {clearing && (
        <ConfirmDialog
          title="Clear your trade history?"
          body="Answered trades come off your list, and the other person keeps their copy."
          confirmLabel="Clear history"
          danger
          onConfirm={() => void clearHistory()}
          onCancel={() => setClearing(false)}
        />
      )}
    </HubPage>
  );
}
