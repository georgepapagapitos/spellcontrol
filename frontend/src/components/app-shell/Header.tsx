import { BookOpen, Globe, LogOut, Search, Settings, UserRound } from 'lucide-react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { useNavHighlight } from './use-nav-highlight';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore } from '@/store/decks';
import { usePlayStore } from '@/store/play';
import { HeaderSyncIndicator } from '@/components/account/SyncIndicator';
import { useAuth, useGuestView } from '@/store/auth';
import { useActivity } from '@/lib/social/use-activity';
import { formatCount } from '@/lib/util/format-count';
import { Count } from '@/components/shared/Count';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { UserAvatar } from '@/components/profile/UserAvatar';

/** A link's classes; `selected` includes a link whose page is still loading. */
function linkClass(base: string, selected: boolean): string {
  return selected ? `${base} active` : base;
}

export function Header() {
  const nav = useNavHighlight();
  // Nothing of the last account while it is held back (E1125, `guestViewOf`).
  const shown = useGuestView() === 'open';
  const cardCount = useCollectionStore((s) => (shown ? s.cards.length : 0));
  const deckCount = useDecksStore((s) => (shown ? s.decks.length : 0));
  const hasActiveGame = usePlayStore((s) => shown && (!!s.local || !!s.online));
  const authStatus = useAuth((s) => s.status);
  const isAuthed = authStatus === 'authed';
  const user = useAuth((s) => s.user);
  const profile = useAuth((s) => s.profile);
  const signOut = useAuth((s) => s.signOut);
  const signingOut = useAuth((s) => s.signOutState.phase !== 'idle');
  const navigate = useNavigate();
  const signInHref = useSignInPath();
  // One hook, one endpoint, two badges cut from the same bucket so they can
  // never disagree: Home carries the whole activity count (requests, trades,
  // unseen directed shares, feedback, likes); Social carries only the
  // action-required subset — friend requests + trade offers, the two asks
  // that are actually answered on a social page. Same split FriendsPage
  // already uses for its own Trades door.
  const { count: socialCount, actionRequired } = useActivity();
  return (
    <header className="site-header">
      <div className="site-header-inner">
        {/* The wordmark goes where the first nav item goes, Home. A plain Link:
            a NavLink here marked itself aria-current beside the real Home link.
            No logo beside it: the app ships without a brand mark for now. */}
        <Link viewTransition className="site-brand" to="/home">
          SpellControl
        </Link>
        <nav className="site-nav-links" aria-label="Primary">
          <NavLink
            viewTransition
            to="/home"
            replace={nav.replace('/home')}
            className={() => linkClass('site-nav-link', nav.selected('/home'))}
            aria-label={
              socialCount > 0
                ? `Home, ${socialCount} notification${socialCount === 1 ? '' : 's'}`
                : undefined
            }
          >
            <span>Home</span>
            <Count
              className="friends-nav-link-badge"
              tone="accent"
              value={socialCount}
              placement="inline"
            />
            {nav.spinner('/home')}
          </NavLink>
          <NavLink
            viewTransition
            to="/collection"
            replace={nav.replace('/collection')}
            className={() => linkClass('site-nav-link', nav.selected('/collection'))}
          >
            <span>Collection</span>
            {/* Hidden only while the collection hub's tab strip is on screen, whose
                Cards chip says the same figure (responsive-nav.css). A detail
                page under the hub (a binder, a set) has no strip, so the
                count stays: the active route alone is not a reason to drop it. */}
            {cardCount > 0 && (
              <span
                className="site-nav-count"
                data-hub-count="collection"
                aria-label={`${cardCount} cards`}
                role="img"
              >
                {formatCount(cardCount)}
              </span>
            )}
            {nav.spinner('/collection')}
          </NavLink>
          <NavLink
            viewTransition
            to="/decks"
            replace={nav.replace('/decks')}
            className={() => linkClass('site-nav-link', nav.selected('/decks'))}
          >
            <span>Decks</span>
            {/* Hidden only while the decks hub's tab strip is on screen, whose
                My decks chip says the same figure (responsive-nav.css). A detail
                page under the hub (a deck, a cube) has no strip, so the
                count stays: the active route alone is not a reason to drop it. */}
            {deckCount > 0 && (
              <span
                className="site-nav-count"
                data-hub-count="decks"
                aria-label={`${deckCount} decks`}
                role="img"
              >
                {formatCount(deckCount)}
              </span>
            )}
            {nav.spinner('/decks')}
          </NavLink>
          <NavLink
            viewTransition
            to="/play"
            replace={nav.replace('/play')}
            className={() => linkClass('site-nav-link', nav.selected('/play'))}
          >
            <span>Play</span>
            {hasActiveGame && (
              <span className="site-nav-game-dot" aria-label="game in progress" role="img" />
            )}
            {nav.spinner('/play')}
          </NavLink>
          {/* The Daily card puzzle (E558). Desktop only, like Social: the phone
              tab bar is full, so the phone door is Home's hero menu. */}
          <NavLink
            viewTransition
            to="/daily"
            replace={nav.replace('/daily')}
            className={() => linkClass('site-nav-link', nav.selected('/daily'))}
          >
            <span>Daily</span>
            {nav.spinner('/daily')}
          </NavLink>
          {/* The social cluster's front door. /friends, /trades, /pods and
              /friends/:id were a four-page cluster with no top-level entry —
              nav v2 dropped the Friends link on the premise that friends
              lived inside /you, and #1474 removed that premise without
              revisiting nav. Desktop has the room the phone bar doesn't
              (a 6th 44px tab-bar cell doesn't fit 320px), so the door lands
              here and, for the phone, on Home's Quick Actions — the tab the
              activity badge already points at. */}
          <NavLink
            viewTransition
            to="/friends"
            replace={nav.replace('/friends')}
            className={() => linkClass('site-nav-link', nav.selected('/friends'))}
            aria-label={
              actionRequired.length > 0
                ? `Social, ${actionRequired.length} waiting on you`
                : undefined
            }
          >
            <span>Social</span>
            <Count
              className="friends-nav-link-badge"
              tone="accent"
              value={actionRequired.length}
              placement="inline"
            />
            {nav.spinner('/friends')}
          </NavLink>
        </nav>
        <nav className="site-nav">
          {/* Non-happy sync states (offline / error / pending) surface here so
              users see them wherever they are; the full indicator (with "Synced
              Nm ago") lives in the Settings Account card. Silence = synced. */}
          <HeaderSyncIndicator />
          <NavLink
            viewTransition
            to="/search"
            replace={nav.replace('/search')}
            className={() => linkClass('site-nav-settings', nav.selected('/search'))}
            aria-label="Card search"
          >
            <Search width={18} height={18} strokeWidth={2} aria-hidden />
            <span className="site-nav-settings-label">Search</span>
            {nav.spinner('/search')}
          </NavLink>
          {/* Rules is a utility, not a hub — a lookup you reach for from any
              page — so it sits in the utility cluster beside Search rather
              than among the four primary links. The in-game menu and Play's
              hero keep their quick-look sheet; this is the door to the
              linkable /rules page (keywords, glossary, rules, Ask). */}
          <NavLink
            viewTransition
            to="/rules"
            replace={nav.replace('/rules')}
            className={() => linkClass('site-nav-settings', nav.selected('/rules'))}
            aria-label="Rules"
          >
            <BookOpen width={18} height={18} strokeWidth={2} aria-hidden />
            <span className="site-nav-settings-label">Rules</span>
            {nav.spinner('/rules')}
          </NavLink>
          {isAuthed ? (
            <OverflowMenu
              trigger={
                <UserAvatar
                  imageUrl={profile?.avatarImageUrl}
                  name={profile?.displayName ?? user?.username ?? ''}
                  size={28}
                />
              }
              triggerClassName="site-avatar-menu-trigger"
              ariaLabel="Account menu"
              align="right"
              items={[
                // Profile and Settings open their own You sections (T173):
                // Settings means the preferences, so it opens Appearance. Public
                // profile is the page everyone else sees; the Share links list
                // it replaced is gone (board T136), since visibility is set on
                // each thing itself.
                {
                  label: 'Profile',
                  icon: UserRound,
                  onClick: () => navigate('/you/profile'),
                },
                {
                  label: 'Settings',
                  icon: Settings,
                  onClick: () => navigate('/you/appearance'),
                },
                ...(user?.username
                  ? [
                      {
                        label: 'Public profile',
                        icon: Globe,
                        onClick: () => navigate(`/u/${user.username}`),
                      },
                    ]
                  : []),
                {
                  label: signingOut ? 'Signing out…' : 'Sign out',
                  icon: LogOut,
                  onClick: () => void signOut(),
                  disabled: signingOut,
                },
              ]}
            />
          ) : (
            <>
              {/* A guest has no avatar menu, so this gear is the desktop's
                  only door to /you — the same Settings item the menu has,
                  opening Appearance (every preference and data tool works
                  without an account). Without it a signed-out desktop user
                  could reach those only by URL. */}
              <NavLink
                viewTransition
                to="/you/appearance"
                replace={nav.replace('/you/appearance')}
                className={() => linkClass('site-nav-settings', nav.selected('/you/appearance'))}
                aria-label="Settings"
              >
                <Settings width={18} height={18} strokeWidth={2} aria-hidden />
                <span className="site-nav-settings-label">Settings</span>
                {nav.spinner('/you/appearance')}
              </NavLink>
              <Link
                viewTransition
                to={signInHref}
                className="site-nav-settings"
                aria-label="Sign in"
              >
                Sign in
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
