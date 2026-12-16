// @vitest-environment happy-dom
/**
 * E1164 (P3-18): the play leaderboard's failed load was a sentence with an
 * inline text-link Retry, one of four failed-load designs, and a Retry left
 * the error on screen until the answer came back. It is now the shared
 * LoadError strip, and a Retry shows the skeleton while it runs.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchLeaderboard = vi.hoisted(() => vi.fn());
vi.mock('@/lib/play/game-results-client', () => ({
  fetchLeaderboard,
  fetchH2H: vi.fn(),
}));

import { FriendsLeaderboard } from './FriendsLeaderboard';

const renderBoard = () =>
  render(
    <MemoryRouter>
      <FriendsLeaderboard />
    </MemoryRouter>
  );

beforeEach(() => fetchLeaderboard.mockReset());

describe('FriendsLeaderboard failed load', () => {
  it('is the shared strip with a Retry button', async () => {
    fetchLeaderboard.mockRejectedValueOnce(new Error('offline'));
    renderBoard();
    const alert = await screen.findByRole('alert');
    expect(alert.parentElement?.className).toContain('load-error');
    expect(alert.textContent).toContain("Couldn't load friend records.");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows the skeleton while a Retry runs, then the result', async () => {
    fetchLeaderboard.mockRejectedValueOnce(new Error('offline'));
    renderBoard();
    await screen.findByRole('alert');

    let answer!: (rows: unknown[]) => void;
    fetchLeaderboard.mockReturnValueOnce(new Promise((r) => (answer = r)));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy();

    answer([]);
    await waitFor(() => expect(screen.getByText(/to see head-to-head records/)).toBeTruthy());
  });
});
