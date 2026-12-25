// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    expect(await screen.findByText('One card away (1)')).toBeTruthy();
    expect(screen.getByText('A creature you can sacrifice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^add/i })).toBeNull();
  });

  it('does not call a combo two cards short "one card away"', async () => {
    panel(false, [], [twoShort]);
    expect(await screen.findByRole('tab', { name: 'One card away, 0 combos' })).toBeTruthy();
  });
});

describe('a long combo list', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    ...waiting,
    combo: { ...waiting.combo, id: `n${i}`, templates: undefined, templateQueries: undefined },
  })) as ComboMatch[];

  it('shows three rows until asked for the rest', async () => {
    panel(false, many);
    await screen.findByRole('button', { name: 'Show all 12 combos' });
    const list = document.querySelector('.deck-combos-lines')!;
    expect(list.querySelectorAll(':scope > li')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12 combos' }));
    expect(list.querySelectorAll(':scope > li')).toHaveLength(12);
    expect(screen.queryByRole('button', { name: /show all/i })).toBeNull();
  });
});

describe('a combo row', () => {
  const inDeck = {
    ...waiting,
    combo: { ...waiting.combo, id: 'plain', templates: undefined, templateQueries: undefined },
  } as ComboMatch;

  it('is one line of names, with the result and pictures behind a tap', async () => {
    panel(false, [inDeck]);
    const head = await screen.findByRole('button', { name: /Altar \+ Mikaeus/ });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /^Preview Altar/ })).toBeNull();
    // The section is already called Combos: a lone in-deck list takes no name.
    expect(screen.queryByText(/In the deck \(/)).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole('button', { name: /^Preview Altar/ })).toBeTruthy();
  });
});
