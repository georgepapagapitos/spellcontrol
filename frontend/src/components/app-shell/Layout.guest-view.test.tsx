// @vitest-environment happy-dom
/**
 * Layout holds the last account back in the very frame a tab becomes a guest
 * (E1125, `guestViewOf`). The guest hydrate that sets the expired-session
 * lock is async; before this, the page rendered in between, with whatever
 * the stores still held (a mid-session re-check leaves them full) and the
 * play store's persisted history. A guest's own device (no markers) renders
 * at once, as before. The rest of the shell is stubbed: only the page slot is
 * under test, against the real auth store and device markers.
 */
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./Header', () => ({ Header: () => null }));
vi.mock('./MobileTabBar', () => ({ MobileTabBar: () => null }));
vi.mock('@/components/scanner/ScanFab', () => ({ ScanFab: () => null }));
vi.mock('./Footer', () => ({ Footer: () => null }));
vi.mock('@/components/overlays/ToastViewport', () => ({ ToastViewport: () => null }));
vi.mock('@/components/account/ConflictPanel', () => ({ ConflictPanel: () => null }));
vi.mock('@/components/account/SignOutPanel', () => ({ SignOutPanel: () => null }));
vi.mock('@/components/rules/RulesReferenceSheet', () => ({ RulesReferenceSheet: () => null }));
vi.mock('./ActivityLiveRegion', () => ({ ActivityLiveRegion: () => null }));

import { Layout } from './Layout';
import { useAuth } from '@/store/auth';
import { setSettledOwner } from '@/lib/sync/settled-owner';

const OWNER_KEY = 'spellcontrol-sync-owner';
const LOCK_KEY = 'spellcontrol-session-locked';
const ALICE = { id: 'u1', username: 'alice', role: 'user' as const };
const BOB = { id: 'u2', username: 'bob', role: 'user' as const };

/** A page that would show the account's data. */
function AccountPage() {
  return <p>ACCOUNT DATA</p>;
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/play']}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/play" element={<AccountPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

const pageShown = () => screen.queryByText('ACCOUNT DATA') !== null;

beforeEach(() => {
  localStorage.clear();
  setSettledOwner(null);
  useAuth.setState({ status: 'authed', user: ALICE, expiredSession: null });
});

afterEach(() => {
  setSettledOwner(null);
  useAuth.setState({ status: 'unknown', user: null, expiredSession: null });
});

describe('the page slot while a tab becomes a guest', () => {
  it('a guest boot on a device with an owner never renders the page, before or after the hydrate', () => {
    localStorage.setItem(OWNER_KEY, 'u1');
    useAuth.setState({ status: 'guest', user: null });
    renderApp();
    expect(pageShown()).toBe(false);
    expect(screen.getByRole('status')).toBeTruthy();
    // The hydrate resolved with no lock while the owner key is still there
    // (an unfinished wipe): a dialog state, never the page.
    act(() => useAuth.getState().setSessionLock(null));
    expect(pageShown()).toBe(false);
    expect(useAuth.getState().expiredSession).toMatchObject({ clearFailed: true });
  });

  it('a mid-session 401 hides the page in the same render that makes the tab a guest', () => {
    localStorage.setItem(OWNER_KEY, 'u1');
    renderApp();
    expect(pageShown()).toBe(true);
    // What recheckSession sets on a confirmed 401.
    act(() => useAuth.setState({ status: 'guest', user: null }));
    expect(pageShown()).toBe(false);
  });

  it('the lock marker alone holds the account back too', () => {
    localStorage.setItem(LOCK_KEY, '1');
    useAuth.setState({ status: 'guest', user: null });
    renderApp();
    expect(pageShown()).toBe(false);
  });

  it("a guest's own device renders the page at once, without waiting on the hydrate", () => {
    useAuth.setState({ status: 'guest', user: null });
    renderApp();
    expect(pageShown()).toBe(true);
  });

  it('signed in, the page renders at once', () => {
    localStorage.setItem(OWNER_KEY, 'u1');
    renderApp();
    expect(pageShown()).toBe(true);
  });

  it("signed in on a device still holding another account's rows, nothing shows until sync settles it", () => {
    localStorage.setItem(OWNER_KEY, 'u1');
    useAuth.setState({ status: 'authed', user: BOB });
    renderApp();
    expect(pageShown()).toBe(false);
    // startSync's mismatch wipe ran and the device is Bob's now.
    act(() => {
      localStorage.setItem(OWNER_KEY, 'u2');
      setSettledOwner('u2');
    });
    expect(pageShown()).toBe(true);
  });
});
