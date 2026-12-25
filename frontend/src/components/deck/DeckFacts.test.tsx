// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import fixture from '@/lib/deck-analysis/__fixtures__/deck-facts.fixture.json';
import { DeckFacts } from './DeckFacts';

const byName = new Map(
  (fixture.cards as unknown as ScryfallCard[]).map((c) => [c.name, c] as const)
);
const card = (name: string): ScryfallCard => byName.get(name)!;
const deck = (commander: string, list: Record<string, number>): ScryfallCard[] => {
  const named = Object.entries(list).flatMap(([name, n]) =>
    Array.from({ length: n }, () => card(name))
  );
  return [card(commander), ...named, ...Array(99 - named.length).fill(card('Murder'))];
};

const show = (commander: string, list: Record<string, number>, owner = true) =>
  render(
    <DeckFacts cards={deck(commander, list)} commandCount={1} format="commander" owner={owner} />
  );

const LANDS = { Island: 35, 'Selesnya Guildgate': 2 };

beforeEach(() => {
  // Run the deferred read at once: the panel's own idle callback.
  vi.stubGlobal('requestIdleCallback', (run: () => void) => window.setTimeout(run, 0));
  vi.stubGlobal('cancelIdleCallback', (id: number) => window.clearTimeout(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DeckFacts', () => {
  it('shows the three facts in the owner voice, with one note on what they assume', async () => {
    show('Talrand, Sky Summoner', LANDS);
    expect(
      await screen.findByText(
        /^Your commander can be cast by turn 4 in about \d games in 10, keeping your first seven cards\.$/,
        {},
        { timeout: 10000 }
      )
    ).toBeTruthy();
    expect(
      screen.getByText(
        /^You make your first three land drops in about \d games in 10, before mulligans\.$/
      )
    ).toBeTruthy();
    expect(screen.getByText(/2 of your 37 lands can enter tapped\./)).toBeTruthy();
    expect(screen.getByText('No opponents, drawing a card from turn 1.')).toBeTruthy();
  });

  it('speaks of this deck on the shared page', async () => {
    show('Talrand, Sky Summoner', LANDS, false);
    expect(
      await screen.findByText(/^This deck's commander can be cast/, {}, { timeout: 10000 })
    ).toBeTruthy();
    expect(screen.getByText(/^This deck makes its first three land drops/)).toBeTruthy();
    expect(screen.getByText(/2 of this deck's 37 lands can enter tapped\./)).toBeTruthy();
    expect(screen.queryByText(/\b[Yy]our?\b/)).toBeNull();
  });

  it('leaves the commander line out for a commander that can not be judged', async () => {
    show('Kozilek, Butcher of Truth', LANDS);
    await screen.findByText(/first three land drops/, {}, { timeout: 10000 });
    expect(screen.queryByText(/can be cast/)).toBeNull();
  });

  it('opens the lands that can enter tapped', async () => {
    show('Kozilek, Butcher of Truth', LANDS);
    fireEvent.click(
      await screen.findByRole('button', { name: 'See the lands' }, { timeout: 10000 })
    );
    expect(screen.getByRole('dialog', { name: /Tapped lands/ })).toBeTruthy();
    expect(screen.getAllByText(/Selesnya Guildgate/).length).toBeGreaterThan(0);
  });

  it('drops the old figures on an edit and shows the new list', async () => {
    const view = show('Kozilek, Butcher of Truth', LANDS);
    expect(
      await screen.findByText(/2 of your 37 lands can enter tapped\./, {}, { timeout: 10000 })
    ).toBeTruthy();
    view.rerender(
      <DeckFacts
        cards={deck('Kozilek, Butcher of Truth', { Island: 35, 'Selesnya Guildgate': 5 })}
        commandCount={1}
        format="commander"
        owner
      />
    );
    // Never the previous list's numbers beside the new one.
    expect(screen.queryByText(/of your 37 lands/)).toBeNull();
    expect(
      await screen.findByText(/5 of your 40 lands can enter tapped\./, {}, { timeout: 10000 })
    ).toBeTruthy();
  });

  it('is nothing at all for an empty list', () => {
    const { container } = render(
      <DeckFacts cards={[]} commandCount={0} format="commander" owner />
    );
    expect(container.firstChild).toBeNull();
  });
});
