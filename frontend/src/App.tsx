import { logger } from '@/lib/util/logger';
import { Suspense, useEffect, useRef, type ComponentType } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Layout } from '@/components/app-shell/Layout';
import { CollectionHubLayout } from '@/components/collection/CollectionHubLayout';
// Eager pages — the entry surfaces a first paint lands on. WelcomePage is the
// marketing landing (guest-fresh "/") and the auth pair is where the first-run
// gate sends a brand-new install. Everything else is lazy — including HomePage:
// its bento cards statically reach game-night polls, trade offers and friend
// hubs, which made every first-time visitor download the whole social surface
// before the landing could paint. Its chunk is immutable-cached, so a returning
// signed-in user pays one request once.
import { WelcomePage } from './pages/WelcomePage';
import AuthPage from './pages/AuthPage';
import ChooseUsernamePage from './pages/ChooseUsernamePage';
// Account recovery (T117): reached from an emailed link, possibly in a fresh
// tab/device with nothing else warmed — lazy like the rest of the app, but
// exempted from the first-run gate below (see isFirstRunExempt).
const ForgotPasswordPage = retryableLazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = retryableLazy(() => import('./pages/ResetPasswordPage'));
const VerifyEmailPage = retryableLazy(() => import('./pages/VerifyEmailPage'));
import { useAuth } from './store/auth';
import { useCollectionStore } from './store/collection';
import { deviceOwnerId, startSync, hydrateLocal } from '@/lib/sync';
import { discardUnoptedComboCache } from '@/lib/offline/ensure-combos';
import { pruneAnalysisCache } from '@/lib/deck-analysis/deck-analysis-cache';
import { useDecksStore } from '@/store/decks';
import { dropBootRead, startBootRead } from '@/lib/sync/boot-read';
import { setAppNavigator } from '@/lib/util/navigate-bridge';
import { AutoLinkBanner } from '@/components/account/AutoLinkBanner';
import { RecoveryBanner } from '@/components/account/RecoveryBanner';
import { useFirstRunGate } from '@/lib/home/use-first-run-gate';
import { useTradeSettlement } from '@/lib/trade/use-trade-settlement';
import { hasEverVisited } from '@/lib/home/first-run';
import { noteVitalsRoute, setUsageSuppressed, track } from '@/lib/util/analytics';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { DeckIdeaRedirect } from '@/pages/DeckIdeaRedirect';
import { withPdhRarity } from '@/lib/deck/pdh-rarity';
import { retryableLazy } from '@/lib/util/retryable-lazy';
import { installLinkPreload, preloadBootPage, preloadWhenIdle } from '@/lib/util/page-preload';

/** Named-export adapter for lazy pages (every page below exports by name).
 *  The pages that judge a Pauper Commander commander also wait for the PDH
 *  rarity snapshot (`withPdhRarity`), so none renders a verdict before it.
 *  Retryable, so a page whose chunk failed offline loads once the network
 *  is back (the route boundary in Layout asks for the retry). */
function lazyPage<K extends string, T extends Record<K, ComponentType>>(
  load: () => Promise<T>,
  name: K
) {
  return retryableLazy(() => load().then((m) => ({ default: m[name] })));
}

const HomePage = lazyPage(() => import('./pages/HomePage'), 'HomePage');
// Collection hub
const CollectionPage = lazyPage(() => import('./pages/CollectionPage'), 'CollectionPage');
const BinderPage = lazyPage(() => import('./pages/BinderPage'), 'BinderPage');
const BindersIndexPage = lazyPage(() => import('./pages/BindersIndexPage'), 'BindersIndexPage');
const ListsPage = lazyPage(() => import('./pages/ListsPage'), 'ListsPage');
const CollectionCombosPage = lazyPage(
  () => import('./pages/CollectionCombosPage'),
  'CollectionCombosPage'
);
const SetsPage = lazyPage(() => import('./pages/SetsPage'), 'SetsPage');
// Decks hub
const DecksIndexPage = lazyPage(
  () => withPdhRarity(import('./pages/DecksIndexPage')),
  'DecksIndexPage'
);
const DiscoverBrewersPage = lazyPage(
  () => import('./pages/DiscoverBrewersPage'),
  'DiscoverBrewersPage'
);
const DiscoverDecksPage = lazyPage(() => import('./pages/DiscoverDecksPage'), 'DiscoverDecksPage');
const SavedDecksPage = lazyPage(() => import('./pages/SavedDecksPage'), 'SavedDecksPage');
const DeckNewPage = lazyPage(() => withPdhRarity(import('./pages/DeckNewPage')), 'DeckNewPage');
const DeckGeneratePage = lazyPage(
  () => withPdhRarity(import('./pages/DeckGeneratePage')),
  'DeckGeneratePage'
);
const BrewBuildPage = lazyPage(
  () => withPdhRarity(import('./pages/BrewBuildPage')),
  'BrewBuildPage'
);
const DeckEditorPage = lazyPage(
  () => withPdhRarity(import('./pages/DeckEditorPage')),
  'DeckEditorPage'
);
const DeckComparePage = lazyPage(() => import('./pages/DeckComparePage'), 'DeckComparePage');
const ProxySheetPage = lazyPage(() => import('./pages/ProxySheetPage'), 'ProxySheetPage');
const CubeIndexPage = lazyPage(() => import('./pages/CubeIndexPage'), 'CubeIndexPage');
const CubeChooserPage = lazyPage(() => import('./pages/cube/CubeChooserPage'), 'CubeChooserPage');
const CubeImportPage = lazyPage(() => import('./pages/cube/CubeImportPage'), 'CubeImportPage');
const CubeBuildPage = lazyPage(() => import('./pages/cube/CubeBuildPage'), 'CubeBuildPage');
const CubeDetailPage = lazyPage(() => import('./pages/cube/CubeDetailPage'), 'CubeDetailPage');
// Play
const PlayPage = lazyPage(() => import('./pages/PlayPage'), 'PlayPage');
const PlaytestPage = lazyPage(() => import('./pages/PlaytestPage'), 'PlaytestPage');
const GoldfishListPage = lazyPage(() => import('./pages/GoldfishListPage'), 'GoldfishListPage');
const StarterDeckPlaytestPage = lazyPage(
  () => import('./pages/StarterDeckPlaytestPage'),
  'StarterDeckPlaytestPage'
);
const PlaytestLogPage = lazyPage(() => import('./pages/PlaytestLogPage'), 'PlaytestLogPage');
// Social
const YouPage = lazyPage(() => import('./pages/YouPage'), 'YouPage');
const FriendsPage = lazyPage(() => import('./pages/FriendsPage'), 'FriendsPage');
const FriendHubPage = lazyPage(() => import('./pages/FriendHubPage'), 'FriendHubPage');
const TradesPage = lazyPage(() => import('./pages/TradesPage'), 'TradesPage');
const PodsIndexPage = lazyPage(() => import('./pages/PodsIndexPage'), 'PodsIndexPage');
const PodHubPage = lazyPage(() => import('./pages/PodHubPage'), 'PodHubPage');
// Utility / public
// Component catalog (T176 W3): lazy, unlinked, noindex. See pages/CatalogPage.tsx.
const CatalogPage = lazyPage(() => import('./pages/CatalogPage'), 'CatalogPage');
const SearchPage = lazyPage(() => import('./pages/SearchPage'), 'SearchPage');
const BrowseListPage = lazyPage(() => import('./pages/BrowseListPage'), 'BrowseListPage');
const TagsPage = lazyPage(() => import('./pages/TagsPage'), 'TagsPage');
const RulesPage = lazyPage(() => import('./pages/RulesPage'), 'RulesPage');
const RulesWalkthroughsPage = lazyPage(
  () => import('./pages/RulesWalkthroughsPage'),
  'RulesWalkthroughsPage'
);
const RulesWalkthroughPage = lazyPage(
  () => import('./pages/RulesWalkthroughPage'),
  'RulesWalkthroughPage'
);
const BracketCheckerPage = lazyPage(
  () => import('./pages/BracketCheckerPage'),
  'BracketCheckerPage'
);
const DailyPage = lazyPage(() => import('./pages/DailyPage'), 'DailyPage');
const AdminPage = lazyPage(() => import('./pages/AdminPage'), 'AdminPage');
const SharedView = lazyPage(() => withPdhRarity(import('./pages/SharedView')), 'SharedView');
const PublicProfilePage = lazyPage(() => import('./pages/PublicProfilePage'), 'PublicProfilePage');
const PublicDeckPage = lazyPage(
  () => withPdhRarity(import('./pages/PublicDeckPage')),
  'PublicDeckPage'
);
const PublicBinderPage = lazyPage(() => import('./pages/PublicResourcePage'), 'PublicBinderPage');
const PublicListPage = lazyPage(() => import('./pages/PublicResourcePage'), 'PublicListPage');
const PublicDeckPlaytestPage = lazyPage(
  () => import('./pages/PublicDeckPlaytestPage'),
  'PublicDeckPlaytestPage'
);
const GameNightView = lazyPage(() => import('./pages/GameNightView'), 'GameNightView');
const GameNightSeriesView = lazyPage(
  () => import('./pages/GameNightSeriesView'),
  'GameNightSeriesView'
);
const GameNightInviteView = lazyPage(
  () => import('./pages/GameNightLinkForward'),
  'GameNightInviteView'
);

/**
 * Full-viewport boot loader. Doubles as the auth-bootstrap holding state and
 * the Suspense fallback for lazy routes that render OUTSIDE <Layout/> (share
 * links, public profiles, game night) — for those the chunk fetch happens
 * before any app chrome exists. It is the same spinner as Layout's in-chrome
 * fallback, so boot and a hub's chunk load read as one loading state. No logo:
 * the app ships without a brand mark for now (board T167).
 */
function BootSplash() {
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">Loading SpellControl</span>
    </div>
  );
}

/** `/collection/cube/:id` lived under Collection before the cube moved to the
 *  Decks hub — forward saved links and muscle memory to the new home. */
function LegacyCubeRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `/decks/cube/${id}` : '/decks/cube'} replace />;
}

/** `/settings` is the You page's old address; the backend's OAuth link
 *  callback and old bookmarks still use it. The query string has to survive
 *  the forward — `/settings?linked=google` is how the "Google account
 *  linked." toast reaches the Account section, and a bare
 *  `<Navigate to="/you">` silently dropped it. */
function SettingsRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/you${search}`} replace />;
}

/** On a device that holds the remembered account's rows, start reading them and
 *  fetching the landing page's files while `/api/auth/me` is out
 *  (lib/sync/boot-read, lib/util/page-preload). */
function startAheadOfSessionCheck(pathname: string): void {
  if (startBootRead(useAuth.getState().user?.id)) void preloadBootPage(pathname);
}

/** Read at boot, before the first-run gate marks this visit: a signed-out
 *  visitor who has not been here before is loaded nothing ahead. */
const returningAtBoot = hasEverVisited();

/** How long a guest hydrate may take before the expired-session dialog shows anyway. */
const GUEST_HYDRATE_WAIT_MS = 10_000;

export default function App() {
  const status = useAuth((s) => s.status);
  const userId = useAuth((s) => s.user?.id);
  const username = useAuth((s) => s.user?.username);
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const bootstrap = useAuth((s) => s.bootstrap);
  const syncStartedFor = useRef<string | null>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const bootPath = useRef(pathname);
  useEffect(() => {
    // The request goes out first: nothing below may delay it.
    void bootstrap();
    startAheadOfSessionCheck(bootPath.current);
  }, [bootstrap]);

  // The combo dataset is opt-in (Settings, offline card data) since E560, but
  // earlier builds downloaded it the first time any visitor opened a deck. Once
  // the app has settled, drop that copy for anyone who didn't opt in.
  useEffect(() => {
    const t = window.setTimeout(() => {
      void discardUnoptedComboCache().catch(() => {});
      // Same pass: analysis entries of decks that no longer exist. Skipped while
      // the deck list is empty, which also reads as "not loaded yet".
      const ids = useDecksStore.getState().decks.map((d) => d.id);
      if (ids.length > 0) void pruneAnalysisCache(ids).catch(() => {});
    }, 4000);
    return () => window.clearTimeout(t);
  }, []);

  // Keep the app's own admin out of the usage counters. The beacon holds no
  // identity by design, so this is the only way to tell the owner's browsing
  // from a visitor's; errors and vitals still report either way.
  useEffect(() => {
    setUsageSuppressed(isAdmin);
  }, [isAdmin]);

  // Hub pages are fetched ahead of the tap (lib/util/page-preload): on a
  // link's press, and for someone signed in or back again on hover and focus
  // too, plus the hubs they are likely to open once boot has settled. A
  // first-time visitor on a shared link or the landing page has shown no sign
  // of wanting any until they press.
  const eagerPreload = status === 'authed' || returningAtBoot;
  useEffect(() => installLinkPreload(eagerPreload), [eagerPreload]);
  useEffect(() => {
    if (status === 'authed') return preloadWhenIdle(['/home', '/collection', '/decks']);
    if (status === 'guest' && returningAtBoot) return preloadWhenIdle(['/collection', '/decks']);
  }, [status]);

  // Vitals are credited to the route they happen on: leaving a route flushes it.
  useEffect(() => {
    noteVitalsRoute(pathname);
  }, [pathname]);

  // First-party, cookieless page-view counter (lib/util/analytics). Path only,
  // ids/tokens collapsed client-side, so the server holds nothing per-person.
  // Held until auth resolves, so an admin's first view of a session isn't
  // counted before we know who they are; bootstrap always lands on 'authed'
  // or 'guest', even offline, so no view is dropped.
  useEffect(() => {
    if (status === 'unknown' || status === 'loading') return;
    track('pageview', pathname);
  }, [pathname, status]);

  // First-run gate: on a brand-new install, send the user to /auth before
  // dropping them into the app. The gate flips off as soon as any
  // intentional first auth choice is made (login, register, finish Google
  // sign-in, or "Continue without an account"). Only fires once status
  // has resolved to 'guest'; the bootstrap loading window is ignored.
  useFirstRunGate(status);

  // Hand the router to non-React callers (e.g. binder-move toasts fired from
  // the collection store need to route to the destination binder on tap).
  useEffect(() => {
    setAppNavigator(navigate);
    return () => setAppNavigator(null);
  }, [navigate]);

  // Apply any trade a friend accepted while this device wasn't looking. The
  // accepting side settles inline when they click Accept, so this is really
  // for the person who SENT the offer — their collection should already be
  // right by the time they next open it.
  useTradeSettlement();

  // Once the collection has hydrated, silently bring stale card prices up to
  // date. Scryfall refreshes prices at most once a day, so this self-gates to
  // a daily, on-stale background refresh (no-op when offline / nothing stale /
  // attempted recently). Runs for guests and authed users alike — prices live
  // device-local.
  //
  // Keyed on `hasCards` as well as `hydrating`, NOT a one-shot ref: on a fresh
  // device the local cache is empty, so `hydrating` flips false with zero cards
  // and that first attempt no-ops — the cards only arrive later via the server
  // sync pull. Re-firing when the collection becomes non-empty is what lets a
  // freshly-synced device price itself instead of sitting at $0 until a manual
  // refresh. autoRefreshStalePrices is internally throttled (device-local 1h
  // key + in-flight guard + stale check), so the extra firings are cheap no-ops.
  const hydrating = useCollectionStore((s) => s.hydrating);
  const hasCards = useCollectionStore((s) => s.cards.length > 0);
  useEffect(() => {
    if (hydrating) return;
    void useCollectionStore.getState().autoRefreshStalePrices();
    // Same hydration gating: backfill oracleId on pre-oracleId cards so combos
    // and the Scryfall-query binder rule can join on it. One-shot per device,
    // local-only (no push) — see backfillOracleIds.
    void import('@/lib/sync').then((s) => s.backfillOracleIds());
  }, [hydrating, hasCards]);

  // Pull the server snapshot once per authed user. The ref prevents a re-pull
  // on every status change while still firing again if a different user logs in
  // (e.g. logout → login as someone else). startSync runs in the background;
  // we don't block the UI on it — the store is hydrated from the local cache
  // first so the user sees their data immediately.
  useEffect(() => {
    if (status === 'guest') {
      syncStartedFor.current = null;
      dropBootRead();
      // Guests run fully local — no account, no sync. Hydrate the cached
      // collection from IndexedDB so the collection page isn't stuck on its
      // loading state; signing in later promotes this data to the account.
      // An ended session's unsaved changes come back as a lock, which
      // SignOutPanel shows instead of the rows (E1125).
      void hydrateLocal(useAuth.getState().sessionCheckpoint)
        .then((found) => {
          // Signed in while it ran: the guest's result is stale (E1127).
          if (useAuth.getState().status !== 'guest') return;
          // Another tab signed this device in after the check that made this
          // one a guest: ask again instead of locking rows it just adopted.
          if (found === 'recheck') void useAuth.getState().bootstrap();
          else useAuth.getState().setSessionLock(found);
        })
        .catch((err) => {
          logger.warn('[sync] guest hydrate failed:', err);
          useAuth.getState().guestHydrateFailed();
          // A guest's own rows only: with an account's rows on the device, an
          // empty store marked loaded could be diffed against them (E1125).
          if (deviceOwnerId() === null && useCollectionStore.getState().hydrating) {
            useCollectionStore.setState({ hydrating: false });
          }
        });
      // A hydrate that never answers (a hung IndexedDB) must not leave a
      // device with an account's rows on a loader forever: the dialog shows.
      const stalled = window.setTimeout(
        () => useAuth.getState().guestHydrateFailed(),
        GUEST_HYDRATE_WAIT_MS
      );
      return () => window.clearTimeout(stalled);
    }
    if (status !== 'authed' || !userId) return;
    if (syncStartedFor.current === userId) return;
    syncStartedFor.current = userId;
    void startSync(userId).catch((err) => {
      logger.warn('[sync] startSync failed:', err);
      // Backstop: hydration is owned by the sync layer, but a failure here
      // (network down, wipeLocal throwing, etc.) must NOT leave the UI stuck
      // on "still hydrating" forever — the local IndexedDB cache is loaded
      // independently of sync success. Clear the flag so the app renders
      // whatever's cached instead of an indefinite loading state.
      if (useCollectionStore.getState().hydrating) {
        useCollectionStore.setState({ hydrating: false });
      }
    });
  }, [status, userId, username]);

  if (status === 'unknown' || status === 'loading') {
    // Public share links must remain reachable while auth bootstraps and
    // when no user is signed in — render the SharedView routes outside the
    // auth gate so a friend with a link doesn't get bounced to /auth. They
    // render inside <Layout> here too, so the app chrome doesn't pop in a
    // beat later when auth resolves.
    return (
      <Suspense fallback={<BootSplash />}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/s/:token" element={<SharedView />} />
            <Route path="/u/:username" element={<PublicProfilePage />} />
            <Route path="/d/:slug" element={<PublicDeckPage />} />
            <Route path="/b/:slug" element={<PublicBinderPage />} />
            <Route path="/l/:slug" element={<PublicListPage />} />
            <Route path="/s/:token/playtest" element={<PublicDeckPlaytestPage />} />
            <Route path="/d/:slug/playtest" element={<PublicDeckPlaytestPage />} />
            <Route path="/bracket" element={<BracketCheckerPage />} />
          </Route>
          <Route path="/gn/s/:token" element={<GameNightSeriesView />} />
          <Route path="/gn/i/:token" element={<GameNightInviteView />} />
          <Route path="/gn/:token" element={<GameNightView />} />
          <Route path="*" element={<BootSplash />} />
        </Routes>
      </Suspense>
    );
  }
  // Guests and signed-in users share the same app. Auth is opt-in (WotC Fan
  // Content policy forbids a sign-up wall): a guest works fully offline from
  // local storage; signing in only adds cross-device sync. AuthPage is a
  // normal, dismissable route reached from the header / Settings.
  return (
    <>
      <RecoveryBanner />
      <AutoLinkBanner />
      {/* Outer boundary: catches lazy routes that render outside <Layout/>
          (share views, game night). Layout has its own inner fallback. */}
      <Suspense fallback={<BootSplash />}>
        <Routes>
          {/* Someone else's deck/collection/profile is a normal page of this
              app, not a separate microsite: same header, nav and tab bar, so a
              reader can go from a shared link straight into their own
              collection instead of hitting a dead end. The game-night surfaces
              stay outside the shell (their own chrome); the public playtest
              lives inside it like the owner's /decks/:id/playtest — the board
              is position:fixed over the chrome either way, and Layout is what
              gives the page its <main> landmark. */}
          <Route path="/gn/s/:token" element={<GameNightSeriesView />} />
          <Route path="/gn/i/:token" element={<GameNightInviteView />} />
          <Route path="/gn/:token" element={<GameNightView />} />
          {/* Root: the public marketing landing for first-time/logged-out
            visitors (and search-engine crawlers — empty storage + guest auth);
            authed users land on /home; returning guests fall back to
            /collection. Rendered outside <Layout> so the landing has no app
            chrome. Canonical homepage URL is `/`. */}
          <Route
            path="/"
            element={
              status === 'guest' && !hasEverVisited() ? (
                <WelcomePage />
              ) : status === 'authed' ? (
                <Navigate to="/home" replace />
              ) : (
                <Navigate to="/collection" replace />
              )
            }
          />
          {/* Legacy onboarding path → single canonical landing URL. */}
          <Route path="/welcome" element={<Navigate to="/" replace />} />
          <Route path="/dev/catalog" element={<CatalogPage />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/auth/choose-username" element={<ChooseUsernamePage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route element={<Layout />}>
            {/* Public reads — someone else's shared link, published deck, or
              profile. In the shell like every other page (see the note above
              the playtest routes). */}
            <Route path="/s/:token" element={<SharedView />} />
            <Route path="/u/:username" element={<PublicProfilePage />} />
            <Route path="/d/:slug" element={<PublicDeckPage />} />
            <Route path="/b/:slug" element={<PublicBinderPage />} />
            <Route path="/l/:slug" element={<PublicListPage />} />
            <Route path="/s/:token/playtest" element={<PublicDeckPlaytestPage />} />
            <Route path="/d/:slug/playtest" element={<PublicDeckPlaytestPage />} />
            {/* Public tool, no sign-in: paste a list, read its bracket (E1090). */}
            <Route path="/bracket" element={<BracketCheckerPage />} />
            {/* The default landing for authed users (w3-nav-activation) — the "/"
              and catch-all routes below send them here. Still reachable by
              direct URL for guests, who are never auto-routed here. */}
            <Route path="/home" element={<HomePage />} />
            <Route path="/collection" element={<CollectionHubLayout />}>
              <Route index element={<CollectionPage />} />
              <Route path="binders" element={<BindersIndexPage />} />
              <Route path="binders/:id" element={<BinderPage />} />
              <Route path="lists" element={<ListsPage />} />
              <Route path="lists/:id" element={<ListsPage />} />
              <Route path="combos" element={<CollectionCombosPage />} />
              <Route path="sets" element={<SetsPage />} />
              <Route path="sets/:code" element={<SetsPage />} />
              {/* The cube moved to the Decks hub — it's a thing you BUILD, like
                a deck, not a thing you own. Old links keep working. */}
              <Route path="cube" element={<LegacyCubeRedirect />} />
              <Route path="cube/:id" element={<LegacyCubeRedirect />} />
            </Route>

            <Route path="/decks" element={<DecksIndexPage />} />
            <Route path="/decks/discover" element={<DiscoverDecksPage />} />
            <Route path="/decks/discover/brewers" element={<DiscoverBrewersPage />} />
            <Route path="/decks/saved" element={<SavedDecksPage />} />
            <Route path="/decks/new" element={<DeckNewPage />} />
            <Route path="/decks/new/generate" element={<DeckGeneratePage />} />
            <Route path="/decks/new/generate/idea/:slug" element={<DeckIdeaRedirect />} />
            <Route path="/decks/new/brew" element={<BrewBuildPage />} />
            <Route path="/decks/goldfish" element={<GoldfishListPage />} />
            {/* A precon on a board, owned by nobody. Ahead of `/decks/:id` so
                "starters" can't be read as a deck id. */}
            <Route
              path="/decks/starters/:fileName/playtest"
              element={<StarterDeckPlaytestPage />}
            />
            <Route path="/decks/compare" element={<DeckComparePage />} />
            <Route path="/decks/cube" element={<CubeIndexPage />} />
            <Route path="/decks/cube/new" element={<CubeChooserPage />} />
            {/* "With friends" folded into the "Draw from" picker on the collection
                start (board note) — forward any bookmarked/shared link to it. */}
            <Route
              path="/decks/cube/new/friends"
              element={<Navigate to="/decks/cube/new/collection" replace />}
            />
            <Route path="/decks/cube/new/import" element={<CubeImportPage />} />
            <Route path="/decks/cube/new/collection" element={<CubeBuildPage />} />
            <Route path="/decks/cube/:id" element={<CubeDetailPage />} />
            <Route path="/decks/:id" element={<DeckEditorPage />} />
            <Route path="/decks/:id/proxies" element={<ProxySheetPage />} />
            <Route path="/decks/:id/playtest" element={<PlaytestPage />} />
            <Route path="/decks/:id/playtest/log" element={<PlaytestLogPage />} />
            <Route path="/play" element={<PlayPage />} />
            <Route path="/play/:section" element={<PlayPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/rules/walkthroughs" element={<RulesWalkthroughsPage />} />
            <Route path="/rules/walkthroughs/:id" element={<RulesWalkthroughPage />} />
            <Route path="/daily" element={<DailyPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/search/top/:list" element={<BrowseListPage />} />
            <Route path="/tags" element={<TagsPage />} />
            {/* `/you` is the hub; each section is `/you/<id>` (pages/you/sections.ts). */}
            <Route path="/you/:section?" element={<YouPage />} />
            <Route path="/friends" element={<FriendsPage />} />
            <Route path="/friends/:friendId" element={<FriendHubPage />} />
            <Route path="/trades" element={<TradesPage />} />
            <Route path="/pods" element={<PodsIndexPage />} />
            <Route path="/pods/:id" element={<PodHubPage />} />
            <Route path="/settings" element={<SettingsRedirect />} />
            <Route
              path="/admin"
              element={isAdmin ? <AdminPage /> : <Navigate to="/collection" replace />}
            />
            <Route
              path="*"
              element={<NotFoundPage homePath={status === 'authed' ? '/home' : '/collection'} />}
            />
          </Route>
        </Routes>
      </Suspense>
    </>
  );
}
