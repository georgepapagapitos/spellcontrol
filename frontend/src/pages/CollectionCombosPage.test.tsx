// @vitest-environment happy-dom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ComboMatch, ComboMatchResponse } from '../types/combos';

const useDeckCombos = vi.fn();

vi.mock('@/lib/deck-analysis/use-deck-combos', () => ({
  useDeckCombos: (args: unknown) => useDeckCombos(args),
}));
// E216: dataset-wide search. Resolving to null is the "local dataset
// unavailable" path, which must degrade to the old bucket filtering — that's
// the default so every pre-existing test keeps exercising the fallback.
const searchCombos = vi.fn(async (_args: unknown): Promise<unknown> => null);
vi.mock('../lib/api/combos', () => ({
  searchCombos: (args: unknown) => searchCombos(args),
}));
vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
vi.mock('@/lib/sync', () => ({
  hasPullError: () => false,
  hasPulledOnce: () => true,
  getSyncState: () => 'ready',
  onSyncedChange: () => () => {},
}));
vi.mock('@/components/card/CardPreview', () => ({ CardPreview: () => null }));

// One commander-eligible legend (UB) so the host-commander line has something
// to find, plus a plain creature that must not qualify.
const cards = [
  {
    oracleId: 'o1',
    name: 'Kess, Dissident Mage',
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText: '',
    legalities: { commander: 'legal' },
    colorIdentity: ['U', 'B'],
    purchasePrice: 0,
  },
  {
    oracleId: 'o2',
    name: 'Llanowar Elves',
    typeLine: 'Creature — Elf Druid',
    colorIdentity: ['G'],
    purchasePrice: 0,
  },
];
vi.mock('../store/collection', () => ({
  useCollectionStore: (sel: (s: unknown) => unknown) =>
    sel({ cards, binders: [], lists: [], hydrating: false }),
}));
vi.mock('../store/auth', () => ({
  useAuth: (sel: (s: unknown) => unknown) => sel({ status: 'guest' }),
}));

import { CollectionCombosPage } from './CollectionCombosPage';

/** The host-commander asides link and navigate, so a Router is required. */
function renderPage() {
  return render(
    <MemoryRouter>
      <CollectionCombosPage />
    </MemoryRouter>
  );
}

function combo(id: string, name: string, missing: string[] = []): ComboMatch {
  return {
    combo: {
      id,
      identity: 'ub',
      produces: ['Infinite mana'],
      prerequisites: null,
      description: null,
      manaNeeded: null,
      popularity: 0,
      cardCount: 2,
      bracket: null,
      bracketTag: null,
      cards: [
        { oracleId: 'o1', cardName: name, quantity: 1 },
        { oracleId: 'ox', cardName: 'Partner Piece', quantity: 1 },
      ],
    },
    presentOracleIds: ['o1'],
    missingOracleIds: missing,
  };
}

const refetch = vi.fn();

function setResult(over: Partial<ComboMatchResponse>) {
  const almostInCollection = over.almostInCollection ?? [];
  useDeckCombos.mockReturnValue({
    data: {
      inDeck: [],
      oneAway: [],
      almostInCollection,
      source: 'local' as const,
      almostInCollectionTotal: almostInCollection.length,
      ...over,
    },
    loading: false,
    error: null,
    refetch,
  });
}

describe('CollectionCombosPage', () => {
  beforeEach(() => {
    useDeckCombos.mockReset();
    refetch.mockReset();
    searchCombos.mockReset();
    searchCombos.mockResolvedValue(null);
    setResult({});
  });

  it('renders one page of rows at a time and grows on "Show more"', () => {
    setResult({ inDeck: Array.from({ length: 95 }, (_, i) => combo(`c${i}`, `Combo ${i}`)) });
    renderPage();

    // 40 per page, so the 41st row is absent until the button is pressed, and
    // the tab count still reports the whole bucket.
    expect(screen.getByText(/Combo 39/)).toBeTruthy();
    expect(screen.queryByText(/Combo 40/)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Complete, 95 combos' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Show 40 more · 55 not shown/ }));
    expect(screen.getByText(/Combo 79/)).toBeTruthy();
    expect(screen.queryByText(/Combo 80/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Show 15 more · 15 not shown/ }));
    expect(screen.getByText(/Combo 94/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /not shown/ })).toBeNull();
  });

  it('windows each tab separately, and a filter change resets the window', () => {
    setResult({
      inDeck: Array.from({ length: 50 }, (_, i) => combo(`c${i}`, `Combo ${i}`)),
      almostInCollection: [combo('a1', 'Away Combo', ['ox'])],
    });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Show 10 more/ }));
    expect(screen.getByText(/Combo 49/)).toBeTruthy();

    // The other tab starts at page one — it's a different list…
    fireEvent.click(screen.getByRole('tab', { name: /One card away/ }));
    expect(screen.getByText(/Away Combo/)).toBeTruthy();
    // …and coming back keeps where you were, rather than yanking you to the top.
    fireEvent.click(screen.getByRole('tab', { name: /Complete/ }));
    expect(screen.getByText(/Combo 49/)).toBeTruthy();

    // Narrowing produces a different list, so the window starts over.
    fireEvent.change(screen.getByLabelText('Search combos by card name or result'), {
      target: { value: 'Combo' },
    });
    return waitFor(() => expect(screen.queryByText(/Combo 49/)).toBeNull());
  });

  it('E216: searching queries the whole dataset and replaces the tabs with one closest-first list', async () => {
    // Two pieces missing — a shape the bucketed matcher can NEVER return, so
    // this row existing at all is the point of the feature.
    const twoAway = combo('far', 'Far Combo', ['ox', 'oy']);
    searchCombos.mockResolvedValue({
      matches: [combo('near', 'Near Combo', ['ox']), twoAway],
      total: 2,
    });
    // The search pill only renders once there's something to search.
    setResult({ inDeck: [combo('seed', 'Seed Combo')] });
    renderPage();
    fireEvent.change(screen.getByLabelText('Search combos by card name or result'), {
      target: { value: 'combo' },
    });

    await waitFor(() => expect(screen.getByText(/closest first/)).toBeTruthy());
    expect(searchCombos).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'combo', format: 'commander' })
    );
    // Tabs step aside — the bucket model doesn't apply to a card-scoped answer.
    expect(screen.queryByRole('tab', { name: /Complete/ })).toBeNull();
    expect(screen.getByText(/Far Combo/)).toBeTruthy();
  });

  it('E216: falls back to filtering the fetched buckets when the local dataset is unavailable', async () => {
    searchCombos.mockResolvedValue(null);
    setResult({ inDeck: [combo('c1', 'Owned Combo')] });
    renderPage();
    fireEvent.change(screen.getByLabelText('Search combos by card name or result'), {
      target: { value: 'owned' },
    });

    // Tabs stay — this is the old behavior, which E212's banner explains.
    await waitFor(() => expect(screen.getByText(/Owned Combo/)).toBeTruthy());
    expect(screen.queryByText(/closest first/)).toBeNull();
  });

  it('sends no deck, so the matcher buckets against the collection', () => {
    renderPage();
    expect(useDeckCombos).toHaveBeenCalledWith(
      expect.objectContaining({ deckOracleIds: [], format: 'commander' })
    );
  });

  it('relabels the matcher\'s inDeck bucket as "Complete"', () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')] });
    renderPage();

    expect(screen.getByText('1 complete · 0 one away')).toBeTruthy();
    expect(screen.getByText(/Owned Combo/)).toBeTruthy();
    // Complete rows have no add CTA on this surface — there's no deck to add to.
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
  });

  it('shows almostInCollection under the one-away tab, counted in pieces owned', () => {
    setResult({ almostInCollection: [combo('c2', 'Near Miss', ['ox'])] });
    renderPage();

    expect(screen.getByText('0 complete · 1 one away')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /One card away/ }));

    expect(screen.getByText(/Near Miss/)).toBeTruthy();
    // Scope-specific copy: the deck panel says "in deck" here.
    expect(screen.getByLabelText('1 of 2 pieces in collection')).toBeTruthy();
  });

  it('discloses the server truncation on the one-away tab instead of a bare 200 (E213)', () => {
    setResult({
      almostInCollection: [combo('c2', 'Near Miss', ['ox'])],
      almostInCollectionTotal: 8294,
    });
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /One card away/ }));

    expect(screen.getByText(/Showing 1 of 8,294 combos one card away/)).toBeTruthy();
  });

  it('the hero counts the one-away TOTAL, not the display cap it contradicted', () => {
    // Playtest batch 4, P1. The hero read "1,005 complete · 200 one away" while
    // the panel twelve lines below read "Showing 200 of 8,409" — the page
    // understated its own answer by 40x in the line a reader hits first. 200 is
    // ALMOST_LIMIT, a display cap, and was never a count.
    setResult({
      almostInCollection: [combo('c2', 'Near Miss', ['ox'])],
      almostInCollectionTotal: 8409,
    });
    renderPage();

    expect(screen.getByText('0 complete · 8,409 one away')).toBeTruthy();
    // And the hero must agree with the note below it, which is the whole point.
    fireEvent.click(screen.getByRole('tab', { name: /One card away/ }));
    expect(screen.getByText(/Showing 1 of 8,409 combos one card away/)).toBeTruthy();
  });

  it('the hero counts the NARROWED list once a search is applied', async () => {
    // The total is only the honest answer to "how many am I one card from".
    // Once a search narrows the list, the narrowed count is what was asked.
    setResult({
      almostInCollection: [combo('c2', 'Near Miss', ['ox']), combo('c3', 'Other Miss', ['ox'])],
      almostInCollectionTotal: 8409,
    });
    renderPage();
    expect(screen.getByText('0 complete · 8,409 one away')).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: /Search combos/ }), {
      target: { value: 'Near' },
    });
    await waitFor(() => {
      expect(screen.queryByText('0 complete · 8,409 one away')).toBeNull();
    });
  });

  it('shows no truncation note when the true total fits the returned bucket', () => {
    setResult({
      almostInCollection: [combo('c2', 'Near Miss', ['ox'])],
      almostInCollectionTotal: 1,
    });
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /One card away/ }));

    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
  });

  it('names the commanders you own that could host a complete combo', () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')] });
    renderPage();

    // Kess is UB and the combo is 'ub' — Llanowar Elves (G, not legendary)
    // must not appear.
    expect(screen.getByText(/1 commander you own can run this/)).toBeTruthy();
    expect(screen.getByText(/Kess, Dissident Mage/)).toBeTruthy();
    expect(screen.queryByText(/Llanowar Elves/)).toBeNull();
  });

  it('filters the list by a card-name search', async () => {
    setResult({
      inDeck: [combo('c1', 'Owned Combo'), combo('c2', 'Other Combo')],
    });
    renderPage();
    expect(screen.getByText(/Owned Combo/)).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: /Search combos/ }), {
      target: { value: 'Other' },
    });

    // The search is debounced, so the drop takes a beat.
    await waitFor(() => expect(screen.queryByText(/Owned Combo/)).toBeNull());
    expect(screen.getByText(/Other Combo/)).toBeTruthy();
  });

  it('says the filters hid the rows rather than claiming there are none', async () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')] });
    renderPage();

    fireEvent.change(screen.getByRole('textbox', { name: /Search combos/ }), {
      target: { value: 'zzzz-no-such-card' },
    });

    await waitFor(() =>
      expect(screen.getByText('No combos match your search and filters.')).toBeTruthy()
    );
    // …and offers a way out.
    expect(screen.getByRole('button', { name: 'Clear search and filters' })).toBeTruthy();
  });

  it('hides the search row entirely when there is nothing to search', () => {
    setResult({});
    renderPage();
    expect(screen.queryByRole('textbox', { name: /Search combos/ })).toBeNull();
  });

  it('prompts for cards when the collection has no combo-matchable ids', () => {
    setResult({});
    renderPage();
    expect(screen.getByText('No combos you can build outright yet.')).toBeTruthy();
  });

  // E212: a `source: 'server'` result went through the capped server
  // fallback (2000-candidate cap), not the full local dataset — this asserts
  // it can never render as an unqualified final answer.
  it('shows a partial-results banner when the match came from the server fallback', () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')], source: 'server' });
    renderPage();

    expect(screen.getByText(/Some combos didn't load/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows no banner when the match came from the full local dataset', () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')], source: 'local' });
    renderPage();

    expect(screen.queryByText(/Some combos didn't load/)).toBeNull();
  });

  it('retrying the partial banner calls refetch', () => {
    setResult({ inDeck: [combo('c1', 'Owned Combo')], source: 'server' });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
