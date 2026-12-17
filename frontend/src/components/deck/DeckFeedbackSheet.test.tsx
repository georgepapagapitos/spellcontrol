// @vitest-environment happy-dom
/**
 * The feedback sheet's responses load on their own, after the link. A failed
 * load is the LoadError strip, and its Retry asks once more (E1164).
 */
import 'fake-indexeddb/auto';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckFeedbackSheet } from './DeckFeedbackSheet';
import { useAuth } from '../../store/auth';
import { useDecksStore, type Deck } from '../../store/decks';

const listDeckFeedback = vi.fn();
vi.mock('@/lib/social/feedback-client', () => ({
  listDeckFeedback: (...args: unknown[]) => listDeckFeedback(...args),
  deleteFeedback: vi.fn(),
  setSuggestionStatus: vi.fn(),
}));
vi.mock('@/lib/social/share-client', () => ({
  createShare: () => Promise.resolve({ token: 'tok' }),
  shareUrl: (token: string) => `https://example.test/f/${token}`,
}));

const deck = { id: 'deck-1', name: 'Krenko', cards: [], updatedAt: 0 } as unknown as Deck;

beforeEach(() => {
  listDeckFeedback.mockReset();
  useAuth.setState({ status: 'authed' } as never);
  // The sheet reads the deck's cards from the store, as the deck page has it.
  useDecksStore.setState({ decks: [deck], hydrated: true } as never);
});

describe('DeckFeedbackSheet responses', () => {
  it('Retry asks for the responses once more and shows them', async () => {
    listDeckFeedback.mockRejectedValueOnce(new Error('Failed to fetch'));
    listDeckFeedback.mockResolvedValue([
      {
        id: 'r1',
        authorName: 'Mira',
        authorUserId: null,
        comment: 'More goblins.',
        bracketSuggestion: null,
        suggestions: [],
        createdAt: Date.now(),
      },
    ]);
    render(
      <MemoryRouter>
        <DeckFeedbackSheet deck={deck} onClose={() => {}} />
      </MemoryRouter>
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't load the feedback on this deck."
    );
    listDeckFeedback.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('More goblins.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listDeckFeedback).toHaveBeenCalledTimes(1);
    expect(listDeckFeedback).toHaveBeenCalledWith('deck-1');
  });
});
