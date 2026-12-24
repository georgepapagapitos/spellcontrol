// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComboMatch } from '@/types/combos';
import { DeckCombosPanel } from './DeckCombosPanel';

afterEach(cleanup);

const waiting = {
  combo: {
    id: '3-4--7',
    cards: ['Altar', 'Mikaeus'].map((c) => ({ cardName: c, oracleId: c, quantity: 1 })),
    produces: ['Infinite damage'],
    identity: 'b',
    popularity: 1,
    templates: ['A creature you can sacrifice'],
    templateQueries: ['t:creature'],
  },
  presentOracleIds: ['Altar', 'Mikaeus'],
  missingOracleIds: [],
} as unknown as ComboMatch;

const twoShort = {
  ...waiting,
  combo: { ...waiting.combo, id: '5-6--7' },
  presentOracleIds: ['Altar'],
  missingOracleIds: ['Mikaeus'],
} as ComboMatch;

function panel(loading: boolean, inDeck: ComboMatch[] | null, oneAway: ComboMatch[] = []) {
  const data = inDeck && {
    inDeck,
    oneAway,
    almostInCollection: [],
    almostInCollectionTotal: 0,
    source: 'local',
    truncated: false,
  };
  return render(
    <MemoryRouter>
      <DeckCombosPanel
        deckId="d"
        deckOracleIds={['Altar', 'Mikaeus']}
        format="commander"
        combos={{ data: data as never, loading, error: null, refetch: () => {} }}
      />
    </MemoryRouter>
  );
}

describe('Combos panel counts', () => {
  it('shows no count while the match is still loading', () => {
    panel(true, null);
    expect(screen.getByRole('tab', { name: 'In deck' }).textContent).toBe('In deck');
    expect(screen.getByRole('tab', { name: 'One card away' }).textContent).toBe('One card away');
  });

  it('lists a combo waiting for an unnamed card as one card away, not in the deck', async () => {
    panel(false, [waiting]);
    expect(await screen.findByRole('tab', { name: 'In deck, 0 combos' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'One card away, 1 combos' })).toBeTruthy();
    expect(screen.getByText('A creature you can sacrifice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^add/i })).toBeNull();
  });

  it('does not call a combo two cards short "one card away"', async () => {
    panel(false, [], [twoShort]);
    expect(await screen.findByRole('tab', { name: 'One card away, 0 combos' })).toBeTruthy();
  });
});
