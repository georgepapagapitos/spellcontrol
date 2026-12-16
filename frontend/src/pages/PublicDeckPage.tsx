import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import {
  fetchPublicDeckPage,
  PublicDeckNotFoundError,
  recordDeckView,
  type PublicDeckPage as PublicDeckPageData,
} from '@/lib/social/share-client';
import { SharedDeckSurface } from '../components/share/SharedDeckSurface';
import { NotFoundView, ErrorView, LoadingView } from '../components/share/SharedShell';
import { useAuth } from '../store/auth';
import { useDecksStore } from '../store/decks';
import { useDocumentTitle } from '@/lib/util/use-document-title';
import { useOwnershipLens } from '@/lib/collection/use-ownership-lens';
import { OwnershipLensStrip } from '../components/deck/OwnershipLensStrip';
import { OwnershipLensSheet } from '../components/deck/OwnershipLensSheet';
import type { PublicDeckCard } from '@/lib/social/shared-types';

import { userMessage } from '@/lib/util/user-error';
// Stable empty array — passed to useOwnershipLens before the deck has
// loaded, so its useMemo deps don't thrash on a fresh [] literal every render.
const EMPTY_DECK_CARDS: PublicDeckCard[] = [];

function alreadyViewedThisSession(slug: string): boolean {
  try {
    return sessionStorage.getItem(`viewed:${slug}`) != null;
  } catch {
    return false;
  }
}

function markViewedThisSession(slug: string): void {
  try {
    sessionStorage.setItem(`viewed:${slug}`, '1');
  } catch {
    // sessionStorage unavailable — the dedupe just won't persist this session.
  }
}

/**
 * Public read-only page for a published deck at /d/:slug. Fetches via the
 * unauthenticated public-reads endpoint (no audience gating, unlike
 * /s/:token) and renders the same deck surface that page uses, threading the
 * additive `publicMeta` prop for the owner-profile link, view/copy counts, and
 * Report action. Like /s/:token it is a normal page inside <Layout> — a
 * published deck is part of the app, not a separate microsite.
 */
export function PublicDeckPage() {
  const { slug } = useParams<{ slug: string }>();
  if (!slug) {
    return <NotFoundView />;
  }
  // Remount on slug change so per-page state (and the view-beacon dedupe
  // effect) is fresh, mirroring SharedView.tsx's token-keyed remount.
  return <PublicDeckPageInner key={slug} slug={slug} />;
}

function PublicDeckPageInner({ slug }: { slug: string }) {
  const authUsername = useAuth((s) => s.user?.username);
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'notFound' }
    | { status: 'error'; message: string }
    | { status: 'ready'; payload: PublicDeckPageData }
  >({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchPublicDeckPage(slug)
      .then((payload) => {
        if (!cancelled) setState({ status: 'ready', payload });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof PublicDeckNotFoundError) {
          setState({ status: 'notFound' });
        } else {
          setState({
            status: 'error',
            message: userMessage(err, "Couldn't load this deck. Check the link and try again."),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug, attempt]);

  // View beacon: fires at most once per tab session per slug (sessionStorage
  // dedupe, so a refresh doesn't double-count), and never for the deck's own
  // owner — an owner revisiting in a new session must not be able to inflate
  // their own count past the ghost-town-hide threshold. The server
  // independently excludes the owner too (routes/public.ts's optionalAuth
  // check), so this is belt-and-suspenders for honesty + skipping a
  // pointless request, not the sole guard.
  useEffect(() => {
    if (state.status !== 'ready') return;
    if (authUsername && authUsername === state.payload.deck.ownerUsername) return;
    if (alreadyViewedThisSession(slug)) return;
    markViewedThisSession(slug);
    void recordDeckView(slug);
  }, [state, slug, authUsername]);

  // Undefined until the deck loads — the hook no-ops until then, so the tab
  // keeps whatever title it already had through the loading/error states.
  useDocumentTitle(state.status === 'ready' ? state.payload.deck.name : undefined);

  // Hooks must run unconditionally (before the early returns below), so this
  // computes over an empty array until the deck has loaded — cheap, and the
  // strip is never actually rendered during the loading/notFound/error states.
  const deckCards = state.status === 'ready' ? state.payload.deck.cards : EMPTY_DECK_CARDS;
  const {
    lens,
    missingCost,
    missingCardPrices,
    loading: lensLoading,
  } = useOwnershipLens(deckCards);
  const [lensOpen, setLensOpen] = useState(false);

  // Your own deck, opened through its public link (Discover, a rail, your
  // profile): the read-only visitor's view of a deck you can edit is the wrong
  // page, and the `/d/:slug` URL makes it read as somebody else's. Send the
  // owner to the real thing. Keyed on the deck id the payload carries, and
  // only once the local decks are hydrated — an owner whose deck hasn't synced
  // to this device has nowhere to go, so they keep the public page.
  const isOwner =
    state.status === 'ready' && !!authUsername && authUsername === state.payload.deck.ownerUsername;
  const decksHydrated = useDecksStore((s) => s.hydrated);
  const ownDeckId = useDecksStore((s) =>
    isOwner && state.status === 'ready'
      ? (s.decks.find((d) => d.id === state.payload.deck.id)?.id ?? null)
      : null
  );

  if (state.status === 'loading' || (isOwner && !decksHydrated)) {
    return <LoadingView />;
  }
  if (ownDeckId) {
    return <Navigate to={`/decks/${ownDeckId}`} replace />;
  }
  if (state.status === 'notFound') {
    return (
      <NotFoundView
        title="Deck not found"
        message="This deck isn't public anymore, or the link is wrong."
      />
    );
  }
  if (state.status === 'error') {
    return (
      <ErrorView
        title="Deck"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setAttempt((n) => n + 1);
        }}
      />
    );
  }

  const { payload } = state;
  // A guest gets the sign-in hook; a signed-in viewer's lens lives in the deck
  // view (covered rows, the strip's "missing" stat opening the sheet).
  const isGuest = !lens && !lensLoading;
  return (
    <>
      <SharedDeckSurface
        lead={isGuest ? <OwnershipLensStrip /> : undefined}
        viewerMissing={
          lens && lens.missingCardNames.length > 0
            ? {
                count: lens.missingCardNames.length,
                price: missingCost,
                onOpen: () => setLensOpen(true),
              }
            : undefined
        }
        data={payload.deck}
        sourceKey={payload.slug}
        publicMeta={{
          slug: payload.slug,
          deckId: payload.deck.id,
          viewCount: payload.viewCount,
          copyCount: payload.copyCount,
          official: payload.official,
          publishedAt: payload.publishedAt,
        }}
        ownership={lens?.perCard}
      />
      {lensOpen && lens && (
        <OwnershipLensSheet
          lens={lens}
          missingCardPrices={missingCardPrices}
          onClose={() => setLensOpen(false)}
        />
      )}
    </>
  );
}
