// @vitest-environment happy-dom
/**
 * E1164 (P3-9): a deck search that matched nothing left the main board blank
 * while the empty piles still said "No sideboard cards yet" and "Nothing
 * parked here yet…", lines about an empty zone, not a filtered one. Now the
 * deck says once what is filtered, with Clear filters, and the zones' "yet"
 * copy stays out of a search.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import { DeckDisplay, type DeckDisplayCard } from './DeckDisplay';

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));

function card(name: string): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    mana_cost: '{1}',
    cmc: 1,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'lea',
    collector_number: '1',
    set_name: 'Test Set',
    prices: { usd: '1.00' },
    legalities: {},
  } as unknown as ScryfallCard;
}

const slots = (names: string[]): DeckDisplayCard[] =>
  names.map((name, i) => ({ slotId: `slot-${name}-${i}`, card: card(name) }));

function renderDeck(onAddFromSearch?: (q: string) => void) {
  return render(
    <MemoryRouter>
      <DeckDisplay
        title="Test deck"
        commander={null}
        format="commander"
        cards={slots(['Sol Ring', 'Arcane Signet'])}
        sideboard={[]}
        considering={[]}
        onMoveToConsidering={() => {}}
        onAddFromSearch={onAddFromSearch}
      />
    </MemoryRouter>
  );
}

const search = (value: string) =>
  fireEvent.change(screen.getAllByPlaceholderText('Search…')[0], { target: { value } });

describe('DeckDisplay search with no match', () => {
  beforeEach(() => localStorage.setItem('mtg-decks-view-mode', 'list'));

  it('says what is filtered and offers Clear filters', () => {
    renderDeck();
    search('zzqxqzzq');
    expect(
      screen.getByText('No cards in this deck match “zzqxqzzq”.', { selector: '.empty-state *' })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByText(/No cards in this deck match/)).toBeNull();
    expect(screen.getAllByText('Sol Ring').length).toBeGreaterThan(0);
  });

  it('keeps the empty zones\' "yet" copy out of a search', () => {
    renderDeck();
    // Unfiltered, an empty Considering says so.
    expect(screen.queryByText(/Nothing parked here yet/)).toBeTruthy();
    search('zzqxqzzq');
    expect(screen.queryByText(/No sideboard cards yet/)).toBeNull();
    expect(screen.queryByText(/Nothing parked here yet/)).toBeNull();
  });

  it('still offers Scryfall beside it when the host can add', () => {
    const onAddFromSearch = vi.fn();
    renderDeck(onAddFromSearch);
    search('zzqxqzzq');
    fireEvent.click(screen.getByRole('button', { name: /Search Scryfall for zzqxqzzq/ }));
    expect(onAddFromSearch).toHaveBeenCalledWith('zzqxqzzq');
  });

  // A live region that mounts already holding text is often skipped by a
  // screen reader: it mounts empty, and the text arrives once typing pauses.
  it('mounts its status region empty, then fills it after a pause', () => {
    vi.useFakeTimers();
    try {
      renderDeck();
      search('zzqxqzzq');
      const status = document.querySelector('p.visually-hidden[role="status"]');
      expect(status?.textContent).toBe('');
      search('zzqxqzzqq');
      act(() => vi.advanceTimersByTime(300));
      expect(status?.textContent).toBe('');
      act(() => vi.advanceTimersByTime(800));
      expect(status?.textContent).toBe('No cards in this deck match “zzqxqzzqq”.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing while a card matches', () => {
    renderDeck();
    search('sol');
    expect(screen.queryByText(/No cards in this deck match/)).toBeNull();
  });
});
