// @vitest-environment happy-dom
/**
 * The suggestions load from EDHREC. A failed load is the LoadError strip, and
 * its Retry asks once more (E1164).
 */
import 'fake-indexeddb/auto';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckAnalysisPanel } from './DeckAnalysisPanel';
import { useDecksStore } from '../../store/decks';
import type { ScryfallCard } from '@/deck-builder/types';

const fetchCommanderData = vi.fn();
vi.mock('@/deck-builder/services/edhrec/client', () => ({
  fetchCommanderData: (...args: unknown[]) => fetchCommanderData(...args),
  fetchCommanderThemeData: vi.fn(),
  fetchPartnerCommanderData: vi.fn(),
  fetchPartnerThemeData: vi.fn(),
}));
const getCardsByNames = vi.fn();
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCardByName: vi.fn(() => Promise.resolve(null)),
  getCardsByNames: (...args: unknown[]) => getCardsByNames(...args),
}));

const commander = {
  id: 'c1',
  name: 'Krenko, Mob Boss',
  type_line: 'Legendary Creature — Goblin Warrior',
  color_identity: ['R'],
} as unknown as ScryfallCard;

const page = {
  cardlists: {
    allNonLand: [
      {
        name: 'Goblin Chieftain',
        sanitized: 'goblin-chieftain',
        primary_type: 'Creature',
        inclusion: 60,
        num_decks: 600,
      },
    ],
  },
  themes: [],
};

beforeEach(() => {
  fetchCommanderData.mockReset();
  useDecksStore.setState({ decks: [], hydrated: true } as never);
});

describe('DeckAnalysisPanel suggestions', () => {
  it('Retry asks EDHREC once more and lists the suggestions', async () => {
    fetchCommanderData.mockRejectedValueOnce(new Error('Failed to fetch'));
    fetchCommanderData.mockResolvedValue(page);
    render(
      <DeckAnalysisPanel
        deckId="d1"
        format="commander"
        commander={commander}
        partnerCommander={null}
        mainboard={[]}
        onAdd={() => {}}
      />
    );
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load suggestions.");
    fetchCommanderData.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(await screen.findByText('Goblin Chieftain')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchCommanderData).toHaveBeenCalledTimes(1);
    expect(fetchCommanderData).toHaveBeenCalledWith('Krenko, Mob Boss');
  });

  it('lists the page at once, and adds the high-lift cards when their lookup answers', async () => {
    let answer: (cards: Map<string, unknown>) => void = () => {};
    getCardsByNames.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    fetchCommanderData.mockResolvedValue({
      ...page,
      cardlists: { ...page.cardlists, lands: [] },
      analysisOnly: [
        {
          name: 'Siege-Gang Commander',
          sanitized: 'siege-gang-commander',
          primary_type: 'Unknown',
          inclusion: 75,
          num_decks: 750,
        },
      ],
    });
    render(
      <DeckAnalysisPanel
        deckId="d1"
        format="commander"
        commander={commander}
        partnerCommander={null}
        mainboard={[]}
        onAdd={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    // The lookup hasn't answered: the typed list is already there.
    expect(await screen.findByText('Goblin Chieftain')).toBeTruthy();
    expect(screen.queryByText('Siege-Gang Commander')).toBeNull();
    answer(new Map([['Siege-Gang Commander', { type_line: 'Creature — Goblin' }]]));
    expect(await screen.findByText('Siege-Gang Commander')).toBeTruthy();
  });
});
