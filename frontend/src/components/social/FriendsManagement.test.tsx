// @vitest-environment happy-dom
/**
 * FriendsManagement — guest gate, search-add, request actions, inbox, the
 * `?tab=` deep-link contract (plus its legacy `?friendsTab=` alias), and the
 * Activity tab (new-from-friends aggregated feed).
 *
 * The Activity-tab block covers the lazy-fetch-once contract (fetch on first
 * selection, never on mount, never again on re-selection), both row-type
 * renders, the empty state, and the error+retry path.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { pending } from '@/test/pending';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// vi.mock is hoisted above the file's own top-level code, so a variable
// referenced inside a factory must come from vi.hoisted (see
// ConfirmDialog.test.tsx's hapticsMock) or it TDZ-crashes. auth/inbox are
// mutable hoisted objects (not fixed factories) so the guest-gate and
// inbox tests below can flip them per test; beforeEach resets both.
const { authState, inboxState } = vi.hoisted(() => ({
  authState: { status: 'authed' as 'authed' | 'guest' },
  inboxState: {
    count: 0,
    items: [] as Array<{
      token: string;
      kind: string;
      label: string;
      fromUsername: string;
      fromDisplayName: string | null;
      createdAt: number;
    }>,
  },
}));

vi.mock('@/store/auth', () => ({
  useAuth: (selector: (s: { status: string }) => unknown) => selector(authState),
}));

const { mockMarkInboxSeen } = vi.hoisted(() => ({ mockMarkInboxSeen: vi.fn() }));
vi.mock('@/lib/social/use-inbox', async (importOriginal) => {
  // Keep the real countUnseen/useInboxSeenAt (the requests-tab unseen pill,
  // T117, is built on them) — only useInbox/markInboxSeen are stubbed.
  const actual = await importOriginal<typeof import('@/lib/social/use-inbox')>();
  return {
    ...actual,
    useInbox: () => inboxState,
    markInboxSeen: mockMarkInboxSeen,
  };
});

// Stub payloads for the two calls whose resolved value isn't void — neither
// is ever read by FriendsManagement (both call sites discard it and instead
// patch local state directly), so the shape only needs to satisfy the type.
const STUB_SEND_REQUEST_RESULT = {
  friendStatus: 'request_sent' as const,
  addressee: { id: 'stub', username: 'stub', displayName: null },
};
const STUB_FRIEND = {
  id: 'stub',
  username: 'stub',
  displayName: null,
  friendedAt: 0,
  cardCount: 0,
};

const { mockGetFriendsActivity } = vi.hoisted(() => ({ mockGetFriendsActivity: vi.fn() }));
vi.mock('@/lib/social/friends-client', () => ({
  searchUsers: vi.fn(() => Promise.resolve([])),
  sendFriendRequest: vi.fn(),
  acceptRequest: vi.fn(),
  declineRequest: vi.fn(() => Promise.resolve()),
  cancelRequest: vi.fn(() => Promise.resolve()),
  removeFriend: vi.fn(() => Promise.resolve()),
  listFriends: vi.fn(() => Promise.resolve([])),
  listRequests: vi.fn(() => Promise.resolve({ incoming: [], outgoing: [] })),
  getFriendsActivity: mockGetFriendsActivity,
}));

// The Following tab, the brewer-directory half of the search and the suggested
// strip all read lib/social/brewers-client; stubbed so no test reaches the network.
vi.mock('@/lib/social/brewers-client', () => ({
  fetchFollowing: vi.fn(() => Promise.resolve([])),
  fetchBrewerRails: vi.fn(() =>
    Promise.resolve({
      newest: [],
      mostLiked: [],
      mostFollowed: [],
      sharedCommanders: [],
      spotlight: null,
    })
  ),
  searchBrewers: vi.fn(() => Promise.resolve([])),
  followUser: vi.fn(() => Promise.resolve({ following: true, followerCount: 1 })),
  unfollowUser: vi.fn(() => Promise.resolve({ following: false, followerCount: 0 })),
}));

import { FriendsManagement } from './FriendsManagement';
import { fetchFollowing, fetchBrewerRails } from '@/lib/social/brewers-client';
import {
  searchUsers,
  sendFriendRequest,
  acceptRequest,
  declineRequest,
  cancelRequest,
  removeFriend,
  listFriends,
  listRequests,
} from '@/lib/social/friends-client';

const NO_RAILS = {
  newest: [],
  mostLiked: [],
  mostFollowed: [],
  sharedCommanders: [],
  spotlight: null,
};

function brewer(username: string) {
  return {
    username,
    displayName: null,
    avatarImageUrl: null,
    bannerImage: null,
    deckCount: 2,
    followerCount: 0,
    topColors: ['G'],
    topCommander: null,
    joinedAt: 1,
  };
}

function friendRow(id: string) {
  return { id, username: id, displayName: null, friendedAt: Date.now(), cardCount: 1 };
}

async function renderPage(initialPath = '/') {
  const utils = render(
    <MemoryRouter initialEntries={[initialPath]}>
      {/* Stand-in for the heading FriendsPage renders around this component —
          the tab deep-link effect scrolls/focuses it by id. */}
      <h2 id="friends-page-heading-title">Friends</h2>
      <FriendsManagement />
    </MemoryRouter>
  );
  await screen.findByRole('tablist');
  return utils;
}

/** Remove lives in the row's ⋮ menu: open it, pick Remove friend. */
async function removeViaMenu() {
  fireEvent.click(await screen.findByRole('button', { name: /more actions for erin/i }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /remove friend/i }));
}

function openActivityTab() {
  fireEvent.click(screen.getByRole('tab', { name: /activity/i }));
}

beforeAll(() => {
  // happy-dom doesn't implement scrollIntoView; the tab deep-link effect
  // calls it whenever a non-default tab is selected.
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  authState.status = 'authed';
  inboxState.count = 0;
  inboxState.items = [];
  vi.mocked(searchUsers).mockReset().mockResolvedValue([]);
  vi.mocked(sendFriendRequest).mockReset().mockResolvedValue(STUB_SEND_REQUEST_RESULT);
  vi.mocked(acceptRequest).mockReset().mockResolvedValue(STUB_FRIEND);
  vi.mocked(declineRequest).mockReset().mockResolvedValue(undefined);
  vi.mocked(cancelRequest).mockReset().mockResolvedValue(undefined);
  vi.mocked(removeFriend).mockReset().mockResolvedValue(undefined);
  vi.mocked(listFriends).mockReset().mockResolvedValue([]);
  vi.mocked(listRequests).mockReset().mockResolvedValue({ incoming: [], outgoing: [] });
  mockMarkInboxSeen.mockReset();
  vi.mocked(fetchFollowing).mockReset().mockResolvedValue([]);
  vi.mocked(fetchBrewerRails).mockReset().mockResolvedValue(NO_RAILS);
});

describe('FriendsManagement — Activity tab', () => {
  beforeEach(() => {
    mockGetFriendsActivity.mockReset();
  });

  it('fetches activity on first selection only — not on mount, not on re-selection', async () => {
    mockGetFriendsActivity.mockResolvedValue([]);
    await renderPage();
    expect(mockGetFriendsActivity).not.toHaveBeenCalled();

    openActivityTab();
    await waitFor(() => expect(mockGetFriendsActivity).toHaveBeenCalledTimes(1));

    // Switch away and back — a successful load must not refetch.
    fireEvent.click(screen.getByRole('tab', { name: /^friends$/i }));
    openActivityTab();
    expect(mockGetFriendsActivity).toHaveBeenCalledTimes(1);
  });

  it('renders both row types with correct links and text', async () => {
    mockGetFriendsActivity.mockResolvedValue([
      {
        type: 'published_deck',
        friendUsername: 'alice',
        deckName: 'Boros Aggro',
        slug: 'boros-aggro-ab12',
        format: 'commander',
        occurredAt: Date.now() - 60_000,
      },
      {
        type: 'shared_content',
        friendUsername: 'bob',
        kind: 'deck',
        token: 'tok123',
        label: 'Golgari Midrange',
        occurredAt: Date.now() - 120_000,
      },
    ]);
    await renderPage();
    openActivityTab();

    const deckLink = await screen.findByRole('link', { name: /alice published Boros Aggro/i });
    expect(deckLink.getAttribute('href')).toBe('/d/boros-aggro-ab12');

    const shareLink = screen.getByRole('link', { name: /bob shared Golgari Midrange/i });
    expect(shareLink.getAttribute('href')).toBe('/s/tok123');
  });

  it('shows the empty state for a zero-item response', async () => {
    mockGetFriendsActivity.mockResolvedValue([]);
    await renderPage();
    openActivityTab();

    expect(await screen.findByText(/nothing new from friends yet/i)).toBeTruthy();
  });

  it('gives each tab empty state a hint sentence after its tagline', async () => {
    mockGetFriendsActivity.mockResolvedValue([]);
    await renderPage();
    openActivityTab();
    await screen.findByText(/nothing new from friends yet/i);
    for (const tagline of [
      /no pending requests/i,
      /nothing shared yet/i,
      /nothing new from friends/i,
    ]) {
      const hint = screen.getByText(tagline).nextElementSibling;
      expect(hint?.className).toContain('empty-state-hint');
      expect(hint?.textContent?.length).toBeGreaterThan(10);
    }
  });

  it('shows an error row with Retry, and a successful retry loads the list', async () => {
    mockGetFriendsActivity.mockRejectedValueOnce(new Error('Failed to load activity.'));
    await renderPage();
    openActivityTab();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Failed to load activity.');

    mockGetFriendsActivity.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    expect(await screen.findByText(/nothing new from friends yet/i)).toBeTruthy();
    expect(mockGetFriendsActivity).toHaveBeenCalledTimes(2);
  });
});

describe('FriendsManagement — window focus', () => {
  it('refetches friends and requests on focus, like /trades (playtest batch 9)', async () => {
    // A request that lands while the page sits open: the nav badge (which
    // refetches on focus) said 1 over a Requests tab still saying "No pending
    // requests", and a friendship accepted on another device never reached
    // the Friends tab. Coming back to the tab must refresh both lists.
    await renderPage();
    expect(await screen.findByText(/no friends yet/i)).toBeTruthy();

    vi.mocked(listFriends).mockResolvedValue([
      { ...STUB_FRIEND, id: 'rae', username: 'rae', displayName: 'Rival Rae' },
    ]);
    vi.mocked(listRequests).mockResolvedValue({
      incoming: [
        {
          requesterId: 'pal',
          requesterUsername: 'pal',
          requesterDisplayName: null,
          addresseeId: 'me',
          addresseeUsername: 'viewer',
          addresseeDisplayName: null,
          createdAt: Date.now(),
        },
      ],
      outgoing: [],
    });
    fireEvent(window, new Event('focus'));

    expect(await screen.findByText('Rival Rae')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /requests/i }));
    expect(
      await screen.findByRole('button', { name: /accept friend request from pal/i })
    ).toBeTruthy();
  });
});

describe('FriendsManagement — guest gate', () => {
  it('renders the sign-in prompt instead of the tabs, unchanged from FriendsPage', () => {
    authState.status = 'guest';
    render(
      <MemoryRouter initialEntries={['/friends']}>
        <h2 id="friends-page-heading-title">Friends</h2>
        <FriendsManagement />
      </MemoryRouter>
    );

    expect(screen.getByText(/sign in to connect with friends/i)).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    // The gate carries the page it was tapped from, so a finished sign-in
    // lands back on Friends instead of the default post-auth landing.
    const signIn = screen.getByRole('link', { name: /^sign in$/i });
    expect(signIn.getAttribute('href')).toBe('/auth?returnTo=%2Ffriends');
  });
});

describe('FriendsManagement — search and add', () => {
  it('searches by username and sends a friend request', async () => {
    vi.mocked(searchUsers).mockResolvedValue([
      { id: 'u2', username: 'bob', displayName: null, friendStatus: 'none' },
    ]);
    await renderPage();

    const box = screen.getByRole('textbox', { name: /find people by name or username/i });
    fireEvent.change(box, { target: { value: 'bob' } });
    // Enter searches at once; typing alone waits out the debounce.
    fireEvent.submit(box.closest('form')!);

    const addBtn = await screen.findByRole('button', { name: /^add bob as a friend$/i });
    fireEvent.click(addBtn);

    await waitFor(() => expect(sendFriendRequest).toHaveBeenCalledWith('bob'));
    expect(await screen.findByText('Request sent')).toBeTruthy();
  });
});

describe('FriendsManagement — request and friend actions', () => {
  it('accepts an incoming request', async () => {
    vi.mocked(listRequests).mockResolvedValue({
      incoming: [
        {
          requesterId: 'r1',
          requesterUsername: 'carol',
          requesterDisplayName: null,
          addresseeId: 'me',
          addresseeUsername: 'me',
          addresseeDisplayName: null,
          createdAt: Date.now(),
        },
      ],
      outgoing: [],
    });
    await renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /^requests$/i }));

    const acceptBtn = await screen.findByRole('button', {
      name: /accept friend request from carol/i,
    });
    fireEvent.click(acceptBtn);

    await waitFor(() => expect(acceptRequest).toHaveBeenCalledWith('r1'));
  });

  it('declines an incoming request', async () => {
    vi.mocked(listRequests).mockResolvedValue({
      incoming: [
        {
          requesterId: 'r1',
          requesterUsername: 'carol',
          requesterDisplayName: null,
          addresseeId: 'me',
          addresseeUsername: 'me',
          addresseeDisplayName: null,
          createdAt: Date.now(),
        },
      ],
      outgoing: [],
    });
    await renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /^requests$/i }));

    const declineBtn = await screen.findByRole('button', {
      name: /decline friend request from carol/i,
    });
    fireEvent.click(declineBtn);

    await waitFor(() => expect(declineRequest).toHaveBeenCalledWith('r1'));
  });

  it('cancels an outgoing request', async () => {
    vi.mocked(listRequests).mockResolvedValue({
      incoming: [],
      outgoing: [
        {
          requesterId: 'me',
          requesterUsername: 'me',
          requesterDisplayName: null,
          addresseeId: 'r2',
          addresseeUsername: 'dave',
          addresseeDisplayName: null,
          createdAt: Date.now(),
        },
      ],
    });
    await renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /^requests$/i }));

    const cancelBtn = await screen.findByRole('button', {
      name: /cancel friend request to dave/i,
    });
    fireEvent.click(cancelBtn);

    await waitFor(() => expect(cancelRequest).toHaveBeenCalledWith('r2'));
  });

  it('removes a friend once the confirm is accepted', async () => {
    vi.mocked(listFriends).mockResolvedValue([
      { id: 'f1', username: 'erin', displayName: null, friendedAt: Date.now(), cardCount: 12 },
    ]);
    await renderPage();

    await removeViaMenu();

    fireEvent.click(await screen.findByRole('button', { name: 'Remove friend' }));
    await waitFor(() => expect(removeFriend).toHaveBeenCalledWith('f1'));
  });

  // Removing a friend is irreversible from the UI (both sides lose
  // friends-only shares and the H2H history stops), and it sits in a menu
  // beside a link-row — one stray tap must not commit it.
  it('does not remove a friend until the confirm is accepted', async () => {
    vi.mocked(listFriends).mockResolvedValue([
      { id: 'f1', username: 'erin', displayName: null, friendedAt: Date.now(), cardCount: 12 },
    ]);
    await renderPage();

    await removeViaMenu();

    // The dialog is up and nothing has been destroyed yet.
    expect(await screen.findByRole('button', { name: 'Remove friend' })).toBeTruthy();
    expect(removeFriend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove friend' })).toBeNull());
    expect(removeFriend).not.toHaveBeenCalled();
  });
});

describe('FriendsManagement — inbox', () => {
  it('renders a shared item and marks the inbox seen on arrival', async () => {
    inboxState.count = 1;
    inboxState.items = [
      {
        token: 'tok1',
        kind: 'deck',
        label: 'Boros Aggro',
        fromUsername: 'frank',
        fromDisplayName: null,
        createdAt: Date.now(),
      },
    ];
    await renderPage('/?friendsTab=inbox');

    const viewLink = await screen.findByRole('link', {
      name: /view boros aggro shared by frank/i,
    });
    expect(viewLink.getAttribute('href')).toBe('/s/tok1');
    await waitFor(() => expect(mockMarkInboxSeen).toHaveBeenCalled());
  });
});

describe('FriendsManagement — tab deep link', () => {
  it('defaults to the Friends tab and does not steal focus when there is no tab param', async () => {
    await renderPage('/');
    expect(screen.getByRole('tab', { name: /^friends$/i }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(document.activeElement?.id).not.toBe('friends-page-heading-title');
  });

  it.each([
    ['requests', /^requests$/i],
    ['inbox', /^inbox$/i],
  ])(
    'selects the %s tab and scrolls/focuses the Friends heading',
    async (tabId, tabNamePattern) => {
      await renderPage(`/?tab=${tabId}`);

      expect(screen.getByRole('tab', { name: tabNamePattern }).getAttribute('aria-selected')).toBe(
        'true'
      );
      await waitFor(() => expect(document.activeElement?.id).toBe('friends-page-heading-title'));
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    }
  );
});

describe('FriendsManagement — tab param aliasing (?tab= over legacy ?friendsTab=)', () => {
  it('still honors the legacy ?friendsTab= param for old links/bookmarks', async () => {
    await renderPage('/?friendsTab=requests');
    expect(screen.getByRole('tab', { name: /^requests$/i }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('prefers ?tab= when both the new and legacy params are present', async () => {
    await renderPage('/?tab=inbox&friendsTab=requests');
    expect(screen.getByRole('tab', { name: /^inbox$/i }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('writes ?tab= (never ?friendsTab=) when switching tabs by click', async () => {
    let currentSearch = '';
    function LocationProbe() {
      currentSearch = useLocation().search;
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <LocationProbe />
        <FriendsManagement />
      </MemoryRouter>
    );
    await screen.findByRole('tablist');

    fireEvent.click(screen.getByRole('tab', { name: /^requests$/i }));

    await waitFor(() => expect(currentSearch).toContain('tab=requests'));
    expect(currentSearch).not.toContain('friendsTab');
  });
});

describe('FriendsManagement — people, following and suggestions', () => {
  it('shows friends as profile links, with no "View shared" button', async () => {
    vi.mocked(listFriends).mockResolvedValue([friendRow('erin')]);
    await renderPage();
    const link = await screen.findByRole('link', { name: /erin/ });
    expect(link.getAttribute('href')).toBe('/u/erin');
    expect(screen.queryByText('View shared')).toBeNull();
  });

  it('lists who you follow on the Following tab, with a count on the tab', async () => {
    vi.mocked(fetchFollowing).mockResolvedValue([brewer('ada')]);
    await renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /^following/i }));
    expect(await screen.findByRole('list', { name: 'Brewers you follow' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Follow ada' })).toBeTruthy();
  });

  it('invites you to Discover from an empty Following tab', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /^following/i }));
    expect(await screen.findByText("You aren't following anyone yet.")).toBeTruthy();
  });

  it('offers suggested brewers when friends and follows together are under three', async () => {
    vi.mocked(listFriends).mockResolvedValue([friendRow('erin')]);
    vi.mocked(fetchFollowing).mockResolvedValue([brewer('ada')]);
    vi.mocked(fetchBrewerRails).mockResolvedValue({ ...NO_RAILS, newest: [brewer('newbie')] });
    await renderPage();
    expect(await screen.findByRole('heading', { name: 'Brewers to meet' })).toBeTruthy();
  });

  it('leaves a friend out of the suggestions even when they share your commanders', async () => {
    vi.mocked(listFriends).mockResolvedValue([friendRow('erin')]);
    vi.mocked(fetchFollowing).mockResolvedValue([]);
    vi.mocked(fetchBrewerRails).mockResolvedValue({
      ...NO_RAILS,
      sharedCommanders: [brewer('erin'), brewer('stranger')],
    });
    await renderPage();
    const strip = (await screen.findByRole('heading', { name: 'Brewers to meet' })).closest(
      'section'
    )!;
    expect(within(strip).getByRole('link', { name: /stranger/ })).toBeTruthy();
    expect(within(strip).queryByRole('link', { name: /erin/ })).toBeNull();
  });

  it('hides the suggestions at three or more combined, and when there are none to give', async () => {
    vi.mocked(listFriends).mockResolvedValue([friendRow('a'), friendRow('b')]);
    vi.mocked(fetchFollowing).mockResolvedValue([brewer('ada')]);
    vi.mocked(fetchBrewerRails).mockResolvedValue({ ...NO_RAILS, newest: [brewer('newbie')] });
    const first = await renderPage();
    await screen.findByRole('link', { name: /^a/ });
    await waitFor(() => expect(fetchFollowing).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Brewers to meet' })).toBeNull();
    expect(fetchBrewerRails).not.toHaveBeenCalled();
    first.unmount();

    vi.mocked(listFriends).mockResolvedValue([]);
    vi.mocked(fetchFollowing).mockResolvedValue([]);
    vi.mocked(fetchBrewerRails).mockResolvedValue(NO_RAILS);
    await renderPage();
    await waitFor(() => expect(fetchBrewerRails).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Brewers to meet' })).toBeNull();
  });
});

// Audit 2026-12-15 (P2-7): with the friends request failing, the Friends tab
// showed the load error and "No friends yet." together, telling the player
// they have no friends when the list simply did not load.
describe('FriendsManagement — failed load', () => {
  it('shows the error and never an empty state, on Friends or Requests', async () => {
    vi.mocked(listFriends).mockRejectedValue(new Error('Server error'));
    await renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/no friends yet/i)).toBeNull();
    expect(screen.queryByText(/no pending requests/i)).toBeNull();
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy();
  });

  it('keeps a loaded list on screen when a background refetch fails', async () => {
    vi.mocked(listFriends).mockResolvedValue([friendRow('erin')]);
    await renderPage();
    expect(await screen.findByText('erin')).toBeTruthy();

    vi.mocked(listFriends).mockRejectedValue(new Error('Server error'));
    fireEvent(window, new Event('focus'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('erin')).toBeTruthy();
  });

  it('shows the skeleton, never "No friends yet.", while Retry is in flight', async () => {
    vi.mocked(listFriends).mockRejectedValue(new Error('Server error'));
    await renderPage();
    await screen.findByRole('alert');

    vi.mocked(listFriends).mockReturnValue(pending([]));
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/no friends yet/i)).toBeNull();
    expect(screen.queryByText(/no pending requests/i)).toBeNull();
  });
});
