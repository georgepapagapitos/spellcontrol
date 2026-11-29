// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useAuth } from '@/store/auth';
import { SignOutPanel } from './SignOutPanel';

const realAnswer = useAuth.getState().answerSignOut;
const realClear = useAuth.getState().clearExpiredSession;

afterEach(() => {
  useAuth.setState({
    signOutState: { phase: 'idle' },
    answerSignOut: realAnswer,
    expiredSession: null,
    clearExpiredSession: realClear,
    status: 'unknown',
  });
});

describe('SignOutPanel', () => {
  it('renders nothing while no sign-out is running', () => {
    render(<SignOutPanel />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('holds the screen with a dialog that Escape cannot close while it works', () => {
    useAuth.setState({ signOutState: { phase: 'working' } });
    render(<SignOutPanel />);
    const dialog = screen.getByRole('dialog', { name: 'Signing out…' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Signing out…' })).toBe(dialog);
  });

  it('asks with the count, and Stay signed in answers false', () => {
    const answer = vi.fn();
    useAuth.setState({
      signOutState: { phase: 'asking', unsynced: 2, games: 0 },
      answerSignOut: answer,
    });
    render(<SignOutPanel />);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog').textContent).toContain(
      "2 changes on this device haven't been saved to your account. Signing out deletes them."
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(answer).toHaveBeenCalledWith(false);
  });

  it('Sign out anyway answers true', () => {
    const answer = vi.fn();
    useAuth.setState({
      signOutState: { phase: 'asking', unsynced: 1, games: 0 },
      answerSignOut: answer,
    });
    render(<SignOutPanel />);
    expect(screen.getByRole('dialog').textContent).toContain(
      "1 change on this device hasn't been saved to your account. Signing out deletes it."
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    expect(answer).toHaveBeenCalledWith(true);
  });

  it('with an unknown count, asks without claiming a loss it cannot know', () => {
    useAuth.setState({ signOutState: { phase: 'asking', unsynced: null, games: 0 } });
    render(<SignOutPanel />);
    const dialog = screen.getByRole('dialog', { name: 'Sign out before every change is saved?' });
    expect(dialog.textContent).toContain(
      "This device couldn't confirm that all its changes reached your account. Any that didn't are deleted when you sign out."
    );
    expect(dialog.textContent).not.toMatch(/lose changes/);
  });

  it('Stay signed in hands focus back to the control that started the sign-out', async () => {
    const answer = vi.fn(() => useAuth.setState({ signOutState: { phase: 'idle' } }));
    useAuth.setState({ answerSignOut: answer });
    render(
      <>
        <button type="button">Sign out</button>
        <SignOutPanel />
      </>
    );
    const opener = screen.getByRole('button', { name: 'Sign out' });
    opener.focus();
    act(() => useAuth.setState({ signOutState: { phase: 'working' } }));
    act(() => useAuth.setState({ signOutState: { phase: 'asking', unsynced: 2, games: 0 } }));
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });
});

describe('SignOutPanel, asking about games played offline (E1125)', () => {
  it('says a game is what would be lost', () => {
    useAuth.setState({ signOutState: { phase: 'asking', unsynced: 1, games: 1 } });
    render(<SignOutPanel />);
    expect(screen.getByRole('dialog').textContent).toContain(
      "1 game played offline on this device hasn't been saved to your account. Signing out deletes it."
    );
  });
});

describe('SignOutPanel, after the session ended with unsaved changes (E1125)', () => {
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <SignOutPanel />
      </MemoryRouter>
    );

  it('holds the screen, names the count, and Escape cannot close it', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 3, games: 0, clearing: false, clearFailed: false },
    });
    renderAt('/decks');
    const dialog = screen.getByRole('dialog', { name: 'Your session ended' });
    expect(dialog.textContent).toContain(
      "3 changes on this device haven't reached your account. Sign in again to save them. Clearing this device, or signing in to a different account, deletes them."
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Your session ended' })).toBe(dialog);
  });

  it('Sign in returns to the page it was on, and has focus', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 1, games: 0, clearing: false, clearFailed: false },
    });
    renderAt('/decks');
    const signIn = screen.getByRole('link', { name: 'Sign in' });
    expect(signIn.getAttribute('href')).toBe('/auth?returnTo=%2Fdecks');
    expect(document.activeElement).toBe(signIn);
    expect(screen.getByRole('dialog').textContent).toContain(
      "1 change on this device hasn't reached your account. Sign in again to save it."
    );
  });

  it('with an unknown count, claims no number', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: null, games: 0, clearing: false, clearFailed: false },
    });
    renderAt('/');
    expect(screen.getByRole('dialog').textContent).toContain(
      "This device couldn't confirm that all its changes reached your account. Sign in again to save any that didn't."
    );
  });

  it('Clear this device clears, and reads as busy while it does', () => {
    const clear = vi.fn(async () => {});
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 2, games: 0, clearing: false, clearFailed: false },
      clearExpiredSession: clear,
    });
    renderAt('/');
    fireEvent.click(screen.getByRole('button', { name: 'Clear this device' }));
    expect(clear).toHaveBeenCalledTimes(1);
    act(() =>
      useAuth.setState({
        expiredSession: { unsynced: 2, games: 0, clearing: true, clearFailed: false },
      })
    );
    expect(screen.getByRole('button', { name: 'Clearing…' })).toHaveProperty('disabled', true);
  });

  it('with nothing unsaved, only says to sign in, and still offers to clear', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 0, games: 0, clearing: false, clearFailed: false },
    });
    renderAt('/collection');
    const dialog = screen.getByRole('dialog', { name: 'Your session ended' });
    expect(dialog.textContent).toContain(
      "Sign in again to see your collection on this device, or clear this device to remove your account's data from it."
    );
    expect(dialog.textContent).not.toMatch(/change/);
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear this device' })).toBeTruthy();
  });

  it('after a clear that did not finish, offers Reload (focused), Sign in and Clear, and no save', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 2, games: 0, clearing: false, clearFailed: true },
    });
    renderAt('/collection');
    const dialog = screen.getByRole('dialog', { name: "This device wasn't cleared" });
    expect(dialog.textContent).toContain(
      "Some of the last account's data is still on this device. Reload or sign in to finish clearing it, or clear it now."
    );
    expect(dialog.textContent).not.toMatch(/Sign in again to save/);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reload' }));
    // The header's Sign in is under this dialog: the way into the account
    // when the store never clears (E1127).
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
      '/auth?returnTo=%2Fcollection'
    );
    expect(screen.getByRole('button', { name: 'Clear this device' })).toBeTruthy();
  });

  it('names games played offline in plain words', () => {
    useAuth.setState({
      status: 'guest',
      expiredSession: { unsynced: 3, games: 1, clearing: false, clearFailed: false },
    });
    renderAt('/');
    expect(screen.getByRole('dialog').textContent).toContain(
      "2 changes and 1 game played offline on this device haven't reached your account. Sign in again to save them."
    );
  });

  it('shows nothing once someone is signed in', () => {
    useAuth.setState({
      status: 'authed',
      expiredSession: { unsynced: 2, games: 0, clearing: false, clearFailed: false },
    });
    renderAt('/');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
