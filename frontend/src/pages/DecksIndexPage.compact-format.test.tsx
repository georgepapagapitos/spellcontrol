// @vitest-environment happy-dom
/**
 * Compact view drops the format badge only when it carries nothing: every
 * listed deck shares one format. A mixed-format list keeps it on every row,
 * at every width (PR #3347 review: a width query took the format off every
 * phone). The CSS half is in src/styles/phone-text-breaks.test.ts.
 */
import 'fake-indexeddb/auto';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mockDecks: unknown[] = [];
vi.mock('../store/decks', () => ({
  useDecksStore: (
    sel: (s: { decks: unknown[]; deleteDeck: () => void; deleteAllDecks: () => void }) => unknown
  ) => sel({ decks: mockDecks, deleteDeck: vi.fn(), deleteAllDecks: vi.fn() }),
}));
vi.mock('../store/auth', () => ({
  useAuth: <T,>(selector: (s: { status: string }) => T): T => selector({ status: 'guest' }),
}));
vi.mock('@/lib/social/publications-client', () => ({ listMyPublications: async () => [] }));
vi.mock('../components/deck/ImportDeckDialog', () => ({ ImportDeckDialog: () => null }));
vi.mock('@/components/import/ProductSearchDialog', () => ({ ProductSearchDialog: () => null }));
vi.mock('@/components/share/ShareDialog', () => ({ ShareDialog: () => null }));
vi.mock('@/components/overlays/ConfirmDialog', () => ({ ConfirmDialog: () => null }));
vi.mock('@/components/decks/DeckFiltersPopover', () => ({ DeckFiltersPopover: () => null }));
vi.mock('@/lib/deck/deck-validation', () => ({
  effectiveDeckColors: () => [],
  deckDisplayColors: () => [],
  validateDeckZones: () => ({ deck: [], sideboardOnly: [] }),
  countFlaggedCards: () => 0,
}));
vi.mock('../deck-builder/services/scryfall/client', () => ({ getCardPrice: () => null }));

import { DecksIndexPage } from './DecksIndexPage';

function makeDeck(id: string, format: string) {
  return {
    id,
    name: `Deck ${id}`,
    cards: [],
    sideboard: [],
    color: '#888',
    format,
    source: 'manual',
    updatedAt: 0,
  };
}

function listClass() {
  const { container } = render(
    <MemoryRouter>
      <DecksIndexPage />
    </MemoryRouter>
  );
  return container.querySelector('.decks-index-list')?.className ?? '';
}

describe('DecksIndexPage: the Compact format badge', () => {
  beforeEach(() => localStorage.setItem('mtg-decks-view-mode', 'compact'));
  afterEach(() => localStorage.clear());

  it('marks a one-format list, so Compact can drop the repeated badge', () => {
    mockDecks = [makeDeck('a', 'commander'), makeDeck('b', 'commander')];
    const cls = listClass();
    expect(cls).toContain('is-compact');
    expect(cls).toContain('is-one-format');
  });

  it('keeps the badge on a mixed-format list', () => {
    mockDecks = [makeDeck('a', 'commander'), makeDeck('b', 'brawl')];
    const cls = listClass();
    expect(cls).toContain('is-compact');
    expect(cls).not.toContain('is-one-format');
  });
});
