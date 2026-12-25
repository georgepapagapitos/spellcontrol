// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getCurrentCardsByName = vi.fn();
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCurrentCardsByName: (names: string[]) => getCurrentCardsByName(names),
}));
vi.mock('../store/decks', () => ({
  useDecksStore: vi.fn(),
}));
vi.mock('@/lib/deck/deck-diff', () => ({
  diffDecks: vi.fn(),
}));
vi.mock('@/lib/cards/use-tagger-ready', () => ({ useTaggerReady: () => false }));
vi.mock('@/lib/deck-analysis/build-mana-data', () => ({
  buildManaData: vi.fn(() => ({
    manaCurve: {},
    averageCmc: 0,
    colorDist: { counts: {}, total: 0 },
    manaProduction: { counts: {}, total: 0, sourcesByColor: {} },
    typeBreakdown: {},
    cardsByCmc: {},
    cardsByType: {},
    cardsByColor: {},
  })),
}));

import { DeckComparePage } from './DeckComparePage';
import { useDecksStore } from '../store/decks';
import { diffDecks } from '@/lib/deck/deck-diff';
import { TAKE_EXHAUSTED_HINT } from '@/lib/deck/another-take';
import { setPrices } from '@/lib/collection/card-prices';

const mockUseDecksStore = useDecksStore as unknown as ReturnType<typeof vi.fn>;
const mockDiffDecks = diffDecks as unknown as ReturnType<typeof vi.fn>;

const deckA = {
  id: 'a',
  name: 'Deck A',
  commander: null,
  partnerCommander: null,
  cards: [],
  sideboard: [],
  format: 'commander',
  source: 'manual',
  color: '#fff',
  createdAt: 0,
  updatedAt: 0,
  commanderAllocatedCopyId: null,
  partnerCommanderAllocatedCopyId: null,
  generationContext: null,
};
const deckB = { ...deckA, id: 'b', name: 'Deck B' };

const emptyDiff = {
  cards: { added: [], removed: [], changed: [], unchangedCount: 5 },
  stats: {
    size: { a: 10, b: 10, delta: 0 },
    curve: { averageCmc: { a: 2.5, b: 2.5, delta: 0 }, buckets: [] },
    types: {
      creatures: { a: 0, b: 0, delta: 0 },
      instants: { a: 0, b: 0, delta: 0 },
      sorceries: { a: 0, b: 0, delta: 0 },
      artifacts: { a: 0, b: 0, delta: 0 },
      enchantments: { a: 0, b: 0, delta: 0 },
      planeswalkers: { a: 0, b: 0, delta: 0 },
      battles: { a: 0, b: 0, delta: 0 },
      lands: { a: 0, b: 0, delta: 0 },
      other: { a: 0, b: 0, delta: 0 },
    },
    roles: [],
    colors: {
      W: { a: 0, b: 0, delta: 0 },
      U: { a: 0, b: 0, delta: 0 },
      B: { a: 0, b: 0, delta: 0 },
      R: { a: 0, b: 0, delta: 0 },
      G: { a: 0, b: 0, delta: 0 },
      C: { a: 0, b: 0, delta: 0 },
    },
    taggerReady: false,
  },
  price: { aTotal: 10, bTotal: 12, delta: 2 },
  bracket: {
    a: { bracket: undefined, gradeLetter: undefined },
    b: { bracket: undefined, gradeLetter: undefined },
  },
};

const cardDelta = (i: number) => ({
  card: {
    id: `c${i}`,
    oracle_id: `o${i}`,
    name: `Card ${i}`,
    cmc: 1,
    type_line: 'Creature',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    legalities: { commander: 'legal' },
    prices: {},
  },
  isCommander: false,
  fromQty: 0,
  toQty: 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockUseDecksStore.mockImplementation(
    (sel: (s: { decks: (typeof deckA)[]; hydrated: boolean }) => unknown) =>
      sel({ decks: [deckA, deckB], hydrated: true })
  );
  mockDiffDecks.mockReturnValue(emptyDiff);
});

function renderPage(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/decks/compare${search}`]}>
      <DeckComparePage />
    </MemoryRouter>
  );
}

/** The hint is shown, not hidden: the element itself, and every rule for its
 *  class in the stylesheet the page imports (happy-dom loads no CSS). */
function expectShown(hint: HTMLElement, css: string) {
  expect(hint.hidden).toBe(false);
  expect(hint.getAttribute('aria-hidden')).toBeNull();
  expect(getComputedStyle(hint).display).not.toBe('none');
  const sheet = readFileSync(resolve(import.meta.dirname, css), 'utf8');
  const rules = [...sheet.matchAll(new RegExp(`\\.${hint.className}[^{]*\\{([^}]*)\\}`, 'g'))];
  expect(rules.length, `${hint.className} in ${css}`).toBeGreaterThan(0);
  for (const [, body] of rules)
    expect(body).not.toMatch(/display:\s*none|visibility:\s*hidden|clip|opacity:\s*0[;\s]/);
}

describe('DeckComparePage', () => {
  it('shows empty state when no URL params', () => {
    renderPage();
    expect(screen.getByText(/pick two decks to compare/i)).toBeTruthy();
  });

  it('renders picker row', () => {
    renderPage();
    expect(screen.getByRole('button', { name: /deck a/i })).toBeTruthy();
  });

  it('does not render diff when only one deck selected', () => {
    renderPage('?a=a');
    expect(screen.queryByText(/in both decks/i)).toBeNull();
  });

  it('leads with how much of the two lists overlaps', () => {
    renderPage('?a=a&b=b');
    // 5 unchanged + 0 changed in both; nothing on either side alone.
    expect(screen.getByText(/run exactly the same cards/i)).toBeTruthy();
    expect(screen.getByText(/in both/i)).toBeTruthy();
  });

  it('names the deck each card-list group belongs to', () => {
    mockDiffDecks.mockReturnValue({
      ...emptyDiff,
      cards: { added: [cardDelta(0)], removed: [cardDelta(1)], changed: [], unchangedCount: 4 },
    });
    renderPage('?a=a&b=b');
    expect(screen.getByText(/only in Deck B \(1\)/i)).toBeTruthy();
    expect(screen.getByText(/only in Deck A \(1\)/i)).toBeTruthy();
  });

  it('heads every value column with the deck it belongs to', () => {
    renderPage('?a=a&b=b');
    // A number on this page is meaningless without the deck name above it.
    expect(screen.getAllByRole('columnheader', { name: 'Deck A' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('columnheader', { name: 'Deck B' }).length).toBeGreaterThan(0);
  });

  it('reads an unchanged stat as "same", never a signed zero', () => {
    renderPage('?a=a&b=b');
    // size 10 vs 10, avg 0 vs 0 — "−0.0" was the old rendering.
    expect(screen.queryByText(/−0(\.0)?$/)).toBeNull();
    expect(screen.getAllByText('same').length).toBeGreaterThan(0);
  });

  it('prefills pickers from URL params', () => {
    renderPage('?a=a&b=b');
    // Both deck names should appear in the picker triggers
    expect(screen.getAllByText('Deck A').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Deck B').length).toBeGreaterThan(0);
  });

  it('shows Show N more button when added list exceeds 8 and clicking expands', () => {
    const manyCards = Array.from({ length: 10 }, (_, i) => cardDelta(i));
    mockDiffDecks.mockReturnValue({
      ...emptyDiff,
      cards: { added: manyCards, removed: [], changed: [], unchangedCount: 0 },
    });
    renderPage('?a=a&b=b');
    const showMoreBtn = screen.getByRole('button', { name: /show 2 more/i });
    expect(showMoreBtn).toBeTruthy();
    fireEvent.click(showMoreBtn);
    expect(screen.getByRole('button', { name: /show fewer/i })).toBeTruthy();
  });

  it('offers Another take on the new deck, naming it in the visible text (E1116)', () => {
    const regenerated = {
      ...deckB,
      name: 'Krenko take two',
      source: 'generated',
      commander: { name: 'Krenko, Mob Boss' },
      cards: [{ slotId: 's', card: { name: 'Skullclamp', type_line: 'Artifact' } }],
      generationContext: {
        customization: {},
        generatedList: { cards: ['Skullclamp'], commanders: ['Krenko, Mob Boss'] },
      },
    };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [deckA, regenerated], hydrated: true })
    );
    renderPage('?a=a&b=b');
    const link = screen.getByRole('link', { name: 'Another take on Krenko take two' });
    expect(link.textContent).toBe('Another take on Krenko take two');
    expect(link.hasAttribute('aria-label')).toBe(false);
  });

  it('shows Another take disabled, with why, when the last take had next to nothing to change', () => {
    const spent = {
      ...deckB,
      name: 'Krenko take three',
      source: 'generated',
      commander: { name: 'Krenko, Mob Boss' },
      cards: [{ slotId: 's', card: { name: 'Skullclamp', type_line: 'Artifact' } }],
      generationContext: {
        customization: {},
        generatedList: {
          cards: ['Skullclamp'],
          commanders: ['Krenko, Mob Boss'],
          takes: { settings: 'k', takes: [['Goblin Lackey']], swapped: 3 },
        },
      },
    };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [deckA, spent], hydrated: true })
    );
    renderPage('?a=a&b=b');
    expect(screen.queryByRole('link', { name: /Another take/ })).toBeNull();
    const button = screen.getByRole('button', {
      name: 'Another take on Krenko take three',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const hint = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe(TAKE_EXHAUSTED_HINT);
    expect(hint?.textContent).toBe(
      'No new picks are left for this commander at these settings. Change a setting or remove a lock to get new picks.'
    );
    expectShown(hint!, './DeckComparePage.css');
  });

  // E1143: Another take goes through openRegenerate like every other
  // regenerate, so a switched deck has its stale cards checked first.
  it("checks a switched deck's cards before Another take opens the generator, once", async () => {
    let answer!: (byName: Map<string, unknown>) => void;
    getCurrentCardsByName.mockReturnValue(new Promise((r) => (answer = r)));
    const switched = {
      ...deckB,
      name: 'Krenko take two',
      format: 'brawl',
      source: 'generated',
      commander: { name: 'Krenko, Mob Boss' },
      cards: [
        {
          slotId: 's',
          card: {
            name: 'Skullclamp',
            type_line: 'Artifact',
            legalities: { brawl: 'not_legal' },
          },
        },
      ],
      generationContext: {
        customization: { mtgFormat: 'commander', lockedCards: ['Skullclamp'] },
        generatedList: { cards: ['Skullclamp'], commanders: ['Krenko, Mob Boss'] },
      },
    };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [deckA, switched], hydrated: true })
    );
    function Generator() {
      const { state } = useLocation();
      return <p data-testid="generator">{JSON.stringify(state.prefill)}</p>;
    }
    render(
      <MemoryRouter initialEntries={['/decks/compare?a=a&b=b']}>
        <Routes>
          <Route path="/decks/compare" element={<DeckComparePage />} />
          <Route path="/decks/new/generate" element={<Generator />} />
        </Routes>
      </MemoryRouter>
    );
    const link = screen.getByRole('link', { name: 'Another take on Krenko take two' });
    expect(link.getAttribute('href')).toBe('/decks/new/generate?format=brawl');
    fireEvent.click(link);
    const busy = screen.getByRole('link', { name: 'Checking cards…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(busy);
    await waitFor(() => expect(getCurrentCardsByName).toHaveBeenCalledWith(['Skullclamp']));
    expect(screen.queryByTestId('generator')).toBeNull();
    await act(async () => answer(new Map([['Skullclamp', { legalities: { brawl: 'legal' } }]])));
    const prefill = JSON.parse(screen.getByTestId('generator').textContent ?? '');
    expect(prefill.anotherTake).toBe(true);
    expect(prefill.customization.mtgFormat).toBe('brawl');
    expect(prefill.customization.lockedCards).toEqual(['Skullclamp']);
    expect(getCurrentCardsByName).toHaveBeenCalledOnce();
  });

  it('has no Another take for a deck with no last build', () => {
    renderPage('?a=a&b=b');
    expect(screen.queryByRole('link', { name: /Another take/ })).toBeNull();
  });

  // Price is each deck's own value (proxies count 0), the number its hero
  // shows, and the deck with proxies says what was left out.
  it('prices each deck without its proxies and says what was left out', () => {
    const crypt = { id: 'sf-crypt', name: 'Mana Crypt', prices: { usd: '400.00' } };
    const ring = { id: 'sf-ring', name: 'Sol Ring', prices: { usd: '2.00' } };
    const proxied = {
      ...deckB,
      cards: [
        { slotId: 'p', card: crypt, allocatedCopyId: null, proxy: true },
        { slotId: 'r', card: ring, allocatedCopyId: null },
      ],
    };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [deckA, proxied], hydrated: true })
    );
    renderPage('?a=a&b=b');
    const totalOf = mockDiffDecks.mock.calls.at(-1)?.[4] as (d: unknown) => number;
    expect(totalOf(proxied)).toBe(2);
    expect(screen.getByText('$400.00 in proxies not counted')).toBeTruthy();
    expect(screen.getAllByText(/in proxies not counted/)).toHaveLength(1);
  });

  // The totals recompute when the price cache lands; so must the note beside them.
  it('stops saying a card has no price once its price arrives', () => {
    const ring = { id: 'sf-late', name: 'Sol Ring', prices: {} };
    const late = { ...deckB, cards: [{ slotId: 'r', card: ring, allocatedCopyId: null }] };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: unknown[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [deckA, late], hydrated: true })
    );
    renderPage('?a=a&b=b');
    expect(screen.getByText('1 without a price').className).toBe('deck-compare-price-note');
    act(() => setPrices({ 'sf-late': { usd: 2, pricedAt: Date.now() } }));
    expect(screen.queryByText(/without a price/)).toBeNull();
  });
});

describe('DeckComparePage bracket', () => {
  it('states each bracket once, with the estimate only where the stated one differs', () => {
    const stated = {
      ...deckA,
      bracketOverride: 4,
      bracketScheme: '2026-12',
      bracketEstimation: { bracket: 2, scheme: '2026-12' },
    };
    mockUseDecksStore.mockImplementation(
      (sel: (s: { decks: (typeof deckA)[]; hydrated: boolean }) => unknown) =>
        sel({ decks: [stated, deckB], hydrated: true })
    );
    mockDiffDecks.mockReturnValue({
      ...emptyDiff,
      bracket: { a: { bracket: 4 }, b: { bracket: 3 } },
    });
    const { container } = renderPage('?a=a&b=b');
    const columns = [...container.querySelectorAll('.deck-compare-2up > .deck-compare-col')];
    const power = columns.filter((c) => c.querySelector('.deck-compare-bracket-num'));
    expect(power.map((c) => c.textContent?.replace(/\s+/g, ' '))).toEqual([
      'Deck ABracket 4 · High-PowerSet by its owner. The list plays Bracket 2 · Battlecruiser.',
      'Deck BBracket 3 · Clash',
    ]);
  });
});
