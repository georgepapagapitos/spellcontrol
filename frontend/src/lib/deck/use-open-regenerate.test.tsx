// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

const answers: Array<(byName: Map<string, unknown>) => void> = [];
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCurrentCardsByName: () => new Promise((r) => answers.push(r)),
}));

import type { Deck } from '@/store/decks';
import type { PendingAction } from '@/lib/util/pending-action';
import { useOpenRegenerate } from './use-open-regenerate';

// Built as Commander, now Brawl, with a lock whose stored copy reads
// not_legal: a Regenerate looks it up before it opens the generator.
const switched = {
  id: 'deck-1',
  format: 'brawl',
  source: 'generated',
  commander: { name: 'Krenko, Mob Boss' },
  partnerCommander: null,
  cards: [{ slotId: 's', card: { name: 'Skullclamp', legalities: { brawl: 'not_legal' } } }],
  sideboard: [],
  generationContext: { customization: { mtgFormat: 'commander', lockedCards: ['Skullclamp'] } },
} as unknown as Deck;

let started: PendingAction | undefined;

function DeckPage() {
  const open = useOpenRegenerate();
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => (started = open(switched))}>
        Regenerate
      </button>
      <button type="button" onClick={() => navigate('/decks/deck-1?tab=stats')}>
        Stats
      </button>
    </>
  );
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/decks/deck-1']}>
      <Routes>
        <Route path="/decks/deck-1" element={<DeckPage />} />
        <Route path="/decks/new/generate" element={<p>Generator</p>} />
        <Route path="/decks" element={<p>Decks</p>} />
      </Routes>
    </MemoryRouter>
  );
}

async function settle() {
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  await act(async () => answers[0](new Map()));
}

describe('useOpenRegenerate', () => {
  beforeEach(() => {
    answers.length = 0;
    started = undefined;
  });

  it('opens the generator when the lookup ends where the player clicked', async () => {
    renderApp();
    act(() => screen.getByRole('button', { name: 'Regenerate' }).click());
    await settle();
    expect(await started?.done).toBe(true);
    expect(screen.getByText('Generator')).toBeTruthy();
  });

  it('opens nothing when the player navigated away during the lookup', async () => {
    renderApp();
    act(() => screen.getByRole('button', { name: 'Regenerate' }).click());
    act(() => screen.getByRole('button', { name: 'Stats' }).click());
    await settle();
    expect(await started?.done).toBe(false);
    expect(screen.queryByText('Generator')).toBeNull();
  });

  it('opens nothing when the component unmounted during the lookup', async () => {
    const view = renderApp();
    act(() => screen.getByRole('button', { name: 'Regenerate' }).click());
    view.unmount();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0](new Map());
    expect(await started?.done).toBe(false);
  });
});
