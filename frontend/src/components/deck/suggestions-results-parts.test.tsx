// @vitest-environment happy-dom
// Guard (E1174): the Suggestions tab says why there is nothing to suggest when
// the analysis has no EDHREC page. Before, every reason read "Couldn't reach
// EDHREC for suggestions." with a Retry, including a commander EDHREC simply
// has no page for, where Retry can never succeed.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SuggestionsUnavailable } from './suggestions-results-parts';

function renderReason(reason: 'no-page' | 'unreachable' | 'offline', pair = false) {
  const handlers = {
    onRetry: vi.fn(),
    onSearchCollection: vi.fn(),
    onSearchScryfall: vi.fn(),
  };
  render(<SuggestionsUnavailable reason={reason} pair={pair} {...handlers} />);
  return handlers;
}

describe('SuggestionsUnavailable', () => {
  it('no page: an honest note, the searches that still work, and no Retry', () => {
    const h = renderReason('no-page');
    expect(
      screen.getByText(
        'EDHREC has no page for this commander yet, so there are no staples to suggest.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Search all of Scryfall' }));
    expect(h.onSearchScryfall).toHaveBeenCalledTimes(1);
  });

  it('unreachable: the shared failed load with Retry', () => {
    const h = renderReason('unreachable');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't reach EDHREC for suggestions.");
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(h.onRetry).toHaveBeenCalledTimes(1);
  });

  it('offline: the offline words, keeping Retry, never the staples line', () => {
    renderReason('offline');
    expect(screen.getByRole('alert').textContent).toBe(
      "You're offline. Suggestions load once you're back online."
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/already runs the staples/)).toBeNull();
  });

  it('no page for a partner pair says "these commanders"', () => {
    renderReason('no-page', true);
    expect(
      screen.getByText(
        'EDHREC has no page for these commanders yet, so there are no staples to suggest.'
      )
    ).toBeTruthy();
  });
});
