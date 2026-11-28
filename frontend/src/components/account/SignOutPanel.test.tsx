// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '@/store/auth';
import { SignOutPanel } from './SignOutPanel';

const realAnswer = useAuth.getState().answerSignOut;

afterEach(() => {
  useAuth.setState({ signOutState: { phase: 'idle' }, answerSignOut: realAnswer });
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
    useAuth.setState({ signOutState: { phase: 'asking', unsynced: 2 }, answerSignOut: answer });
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
    useAuth.setState({ signOutState: { phase: 'asking', unsynced: 1 }, answerSignOut: answer });
    render(<SignOutPanel />);
    expect(screen.getByRole('dialog').textContent).toContain(
      "1 change on this device hasn't been saved to your account. Signing out deletes it."
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    expect(answer).toHaveBeenCalledWith(true);
  });

  it('says plainly when the count is unknown', () => {
    useAuth.setState({ signOutState: { phase: 'asking', unsynced: null } });
    render(<SignOutPanel />);
    expect(screen.getByRole('dialog').textContent).toContain(
      'Some changes on this device may not have reached your account yet.'
    );
  });
});
