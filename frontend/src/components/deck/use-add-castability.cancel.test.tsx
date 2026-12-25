// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { useDecksStore } from '@/store/decks';
import { useAddCastability } from './use-add-castability';

const card = (name: string) =>
  ({
    name,
    type_line: 'Creature — Bat',
    mana_cost: '{B}',
    cmc: 1,
    colors: ['B'],
    color_identity: ['B'],
    keywords: [],
    oracle_text: '',
    produced_mana: [],
  }) as unknown as ScryfallCard;

const cancelled: Array<() => boolean> = [];

vi.mock('@/lib/deck-analysis/castability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/deck-analysis/castability')>()),
  candidateShortfalls: (...args: [unknown, unknown, unknown, () => boolean]) => {
    cancelled.push(args[3]);
    return Promise.resolve(null);
  },
}));
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCardsByNames: async (names: string[]) => new Map(names.map((n) => [n, card(n)])),
}));

const deck = (cards: string[]) =>
  ({
    id: 'd1',
    commander: card('Chief'),
    partnerCommander: null,
    cards: cards.map((n) => ({ card: card(n) })),
  }) as never;

afterEach(() => {
  cancelled.length = 0;
  useDecksStore.setState({ decks: [] });
});

describe('the add-cards castability run', () => {
  it('is cancelled once the deck it measures has changed, and on unmount', async () => {
    useDecksStore.setState({ decks: [deck(['Bat'])] });
    const names = ['New Bat'];
    const { unmount } = renderHook(() => useAddCastability('d1', names));
    await waitFor(() => expect(cancelled).toHaveLength(1));
    expect(cancelled[0]()).toBe(false);

    useDecksStore.setState({ decks: [deck(['Bat', 'Rat'])] });
    await waitFor(() => expect(cancelled).toHaveLength(2));
    expect(cancelled[0]()).toBe(true);
    expect(cancelled[1]()).toBe(false);

    unmount();
    expect(cancelled[1]()).toBe(true);
  });
});
