import { useEffect, useState } from 'react';
import { CircleUserRound, Home, Layers, List, Search, Users } from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useNavHighlight } from './use-nav-highlight';
import { usePlayStore } from '@/store/play';
import { useAuth, useGuestView } from '@/store/auth';
import { useActivity } from '@/lib/social/use-activity';
import { getPendingCount, hasSyncError, isOnline, onSyncedChange } from '@/lib/sync';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { Count } from '@/components/shared/Count';
import { primeKeyboard } from '@/lib/util/keyboard';

/**
 * True while sync has something a phone user should know about (offline,
 * failing, or a change still queued) — the only place this signal reaches a
 * signed-in phone user outside `/you/account`, since the full
 * indicator lives in the header, which is hidden below 1024px. Mirrors the
 * same non-happy precedence `HeaderSyncIndicator`/`SyncIndicator` use, just
 * collapsed to a boolean for a plain dot rather than a labeled pill.
 */
function useSyncNeedsAttention(): boolean {
  const isAuthed = useAuth((s) => s.status === 'authed');
  const [, force] = useState(0);
  useEffect(() => onSyncedChange(() => force((n) => n + 1)), []);
  if (!isAuthed) return false;
  return !isOnline() || hasSyncError() || getPendingCount() > 0;
}

/** A tab's classes; `selected` includes a tab whose page is still loading. */
function tabClass(base: string, selected: boolean): string {
  return selected ? `${base} active` : base;
}

/**
 * The phone bar has no Social slot, so the social cluster (/friends, /trades,
 * /pods and their subroutes) lives under You: those routes light the You tab
 * instead of leaving the bar with no active tab (PS-08). /you itself and its
 * subroutes match the same way NavLink would.
 */
const YOU_PREFIXES = ['/you', '/friends', '/trades', '/pods'];
const ICON_PROPS = {
  className: 'mobile-tab-bar-icon',
  width: 22,
  height: 22,
  strokeWidth: 1.6,
  'aria-hidden': true,
} as const;

/**
 * The 5 primary destinations (Home / Collection / Decks / Play / You) shared
 * verbatim between web mobile and native (Layout.tsx renders this on both —
 * native additionally floats <ScanFab/> on top). A 6th, visually distinct
 * Search icon rides along as a compact utility affordance, not a co-equal
 * destination — see .mobile-tab-bar-search in responsive-nav.css.
 */
export function MobileTabBar() {
  // Nothing of the last account while it is held back (E1125, `guestViewOf`).
  const shown = useGuestView() === 'open';
  const hasActiveGame = usePlayStore((s) => shown && (!!s.local || !!s.online));
  const isAuthed = useAuth((s) => s.status === 'authed');
  const user = useAuth((s) => s.user);
  const profile = useAuth((s) => s.profile);
  // One activity badge covers pending requests, trade offers, unseen directed
  // shares, feedback, and likes. It rides Home because Home is the tab bar's
  // landing destination — and because a 6th co-equal cell does not fit: six
  // 44px cells + the 44px search utility + the bar's own 12.8px padding is
  // 320.8px, wider than the 320px floor, before a single label. So the
  // phone's social door is on Home itself (Waiting on you for requests and
  // offers, the hero's ⋮ and Around the table for Friends), which is where
  // this badge already sends you; desktop, which has room, gets a nav link.
  const { count } = useActivity();
  const syncNeedsAttention = useSyncNeedsAttention();
  const { pathname } = useLocation();
  const nav = useNavHighlight();
  // Where the page on screen is, for aria-current; the highlight can lead it.
  const youCurrent = YOU_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const isSearchPath = pathname === '/search';
  return (
    <nav className="mobile-tab-bar" aria-label="Primary mobile">
      <NavLink
        viewTransition
        to="/home"
        replace={nav.replace('/home')}
        className={() => tabClass('mobile-tab-bar-link', nav.selected('/home'))}
        aria-label={count > 0 ? `Home, ${count} notification${count === 1 ? '' : 's'}` : 'Home'}
      >
        <span className="mobile-tab-bar-glyph mobile-tab-bar-glyph-wrap">
          <Home {...ICON_PROPS} />
          <Count
            className="mobile-tab-bar-badge"
            tone="accent"
            value={count}
            display={count > 9 ? '9+' : undefined}
            placement="corner"
          />
          {nav.spinner('/home')}
        </span>
        <span className="mobile-tab-bar-label">Home</span>
      </NavLink>
      <NavLink
        viewTransition
        to="/collection"
        replace={nav.replace('/collection')}
        className={() => tabClass('mobile-tab-bar-link', nav.selected('/collection'))}
        aria-label="Collection"
      >
        <span className="mobile-tab-bar-glyph">
          <List {...ICON_PROPS} />
          {nav.spinner('/collection')}
        </span>
        {/* Long/short pair (STYLE_GUIDE short-label ruling): "Collection" is
            the one label wider than a 1/5 cell on narrow phones — it swaps to
            "Cards" (the collection hub's own first tab) below 420px. */}
        <span className="mobile-tab-bar-label mobile-tab-bar-label-long">Collection</span>
        <span className="mobile-tab-bar-label mobile-tab-bar-label-short" aria-hidden="true">
          Cards
        </span>
      </NavLink>
      <NavLink
        viewTransition
        to="/decks"
        replace={nav.replace('/decks')}
        className={() => tabClass('mobile-tab-bar-link', nav.selected('/decks'))}
      >
        <span className="mobile-tab-bar-glyph">
          <Layers {...ICON_PROPS} />
          {nav.spinner('/decks')}
        </span>
        <span className="mobile-tab-bar-label">Decks</span>
      </NavLink>
      <NavLink
        viewTransition
        to="/play"
        replace={nav.replace('/play')}
        className={() => tabClass('mobile-tab-bar-link', nav.selected('/play'))}
      >
        <span className="mobile-tab-bar-glyph">
          <Users {...ICON_PROPS} />
          {hasActiveGame && (
            <span className="mobile-tab-bar-game-dot" aria-label="game in progress" role="img" />
          )}
          {nav.spinner('/play')}
        </span>
        <span className="mobile-tab-bar-label">Play</span>
      </NavLink>
      <Link
        viewTransition
        to="/you"
        replace={nav.replace('/you')}
        className={tabClass('mobile-tab-bar-link', nav.selected(...YOU_PREFIXES))}
        aria-current={youCurrent ? 'page' : undefined}
        aria-label={
          isAuthed
            ? `You, signed in as @${user?.username}${syncNeedsAttention ? ', sync needs attention' : ''}`
            : 'You'
        }
      >
        <span className="mobile-tab-bar-glyph">
          {isAuthed ? (
            <UserAvatar
              imageUrl={profile?.avatarImageUrl}
              name={profile?.displayName ?? user?.username ?? ''}
              size={22}
            />
          ) : (
            <CircleUserRound {...ICON_PROPS} />
          )}
          {syncNeedsAttention && <span className="mobile-tab-bar-sync-dot" aria-hidden="true" />}
          {nav.spinner(...YOU_PREFIXES)}
        </span>
        <span className="mobile-tab-bar-label">You</span>
      </Link>
      <NavLink
        viewTransition
        to="/search"
        // Tapping Search means "I want to type". The page mounts after this tap
        // (a lazy route), too late for iOS to open the keyboard, so open it here.
        onClick={() => {
          if (!isSearchPath) primeKeyboard();
        }}
        replace={nav.replace('/search')}
        className={() => tabClass('mobile-tab-bar-search', nav.selected('/search'))}
        aria-label="Search"
      >
        <Search {...ICON_PROPS} />
        {nav.spinner('/search')}
      </NavLink>
    </nav>
  );
}
