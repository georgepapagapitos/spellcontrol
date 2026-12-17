// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DeckPickerDialog } from './DeckPickerDialog';
import type { Deck } from '../../store/decks';
import type { ProductSummary } from '../../types';

const searchProducts = vi.fn();
const fetchProductCommanderSummary = vi.fn();

vi.mock('@/lib/api', () => ({
  searchProducts: (...args: unknown[]) => searchProducts(...args),
  fetchProductCommanderSummary: (...args: unknown[]) => fetchProductCommanderSummary(...args),
}));

// The rows enrich themselves when they near the viewport; happy-dom has no
// layout, so the hook's no-IntersectionObserver path is what runs here.
const NO_IO = undefined;

const fetchFriendDecks = vi.fn();
vi.mock('@/lib/social/friend-decks-client', () => ({
  fetchFriendDecks: (...args: unknown[]) => fetchFriendDecks(...args),
}));

// The commander-summary cache is module-level on purpose (it spans surfaces),
// so every test gets its own file names — a name another test already looked
// up would answer from the cache instead of from this test's mock.
let nth = 0;
function product(name: string, fileName = `${name}-${++nth}.json`): ProductSummary {
  return { fileName, code: 'xyz', name, type: 'Commander Deck', releaseDate: '2026-01-01' };
}

function deck(over: Partial<Deck> = {}): Deck {
  return {
    id: 'deck-1',
    name: 'Atraxa',
    cards: [],
    updatedAt: 0,
    commander: { name: 'Atraxa, Praetors’ Voice', color_identity: ['W', 'U', 'B', 'G'] },
    ...over,
  } as unknown as Deck;
}

function open(props: Partial<React.ComponentProps<typeof DeckPickerDialog>> = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <DeckPickerDialog decks={[deck()]} value={null} onPick={onPick} onClose={onClose} {...props} />
  );
  return { onPick, onClose };
}

beforeEach(() => {
  searchProducts.mockReset();
  fetchProductCommanderSummary.mockReset();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  searchProducts.mockResolvedValue([product('Squirreled Away'), product('Grave Danger')]);
  fetchProductCommanderSummary.mockResolvedValue({
    name: 'Hazel of the Rootbloom',
    colorIdentity: ['G', 'W'],
    image: null,
  });
  vi.stubGlobal('IntersectionObserver', NO_IO);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('which tab opens', () => {
  it('opens on your decks when you have some', () => {
    open();
    expect(screen.getByRole('tab', { name: /My decks/ }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  // The whole point of the starter catalog: the account with no decks is the
  // one that most needs something to play, so it lands there.
  it('opens on the starters when you have no decks', () => {
    open({ decks: [] });
    expect(screen.getByRole('tab', { name: 'Starter decks' }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('offers no tabs at all in starters-only mode', () => {
    open({ startersOnly: true });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Pick a starter deck' })).toBeTruthy();
  });
});

describe('your own decks', () => {
  it('picks a deck and closes, carrying what a seat needs', () => {
    const { onPick, onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: /Atraxa/ }));
    expect(onPick).toHaveBeenCalledWith({
      id: 'deck-1',
      name: 'Atraxa',
      commander: 'Atraxa, Praetors’ Voice',
      partner: null,
      colorIdentity: ['W', 'U', 'B', 'G'],
      bracket: null,
      // The list as it stands: <cards>:<hash>, so a finished game can say which list played.
      version: expect.stringMatching(/^\d+:[0-9a-f]{8}$/),
      // No estimate yet, so no facts to publish; the win turn is timed on demand.
      facts: null,
      resolveWinTurn: expect.any(Function),
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('carries Game Changers and combos from the deck’s estimate for the pod sheet', () => {
    const { onPick } = open({
      decks: [
        deck({
          bracketEstimation: {
            bracket: 3,
            breakdown: { gameChangerCount: 2, twoCardComboCount: 1 },
          } as Deck['bracketEstimation'],
        }),
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /Atraxa/ }));
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ facts: { gameChangers: 2, combos: 1, winTurn: null } })
    );
  });

  it("carries the deck's known bracket (board E370)", () => {
    const { onPick } = open({
      // E1153: stamped with today's scheme, so the stated 4 reads as 4.
      decks: [deck({ bracketOverride: 4, bracketScheme: '2026-12' })],
    });
    fireEvent.click(screen.getByRole('button', { name: /Atraxa/ }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ bracket: 4 }));
  });

  it('filters by name and by commander', () => {
    open({ decks: [deck(), deck({ id: 'd2', name: 'Goblins', commander: undefined })] });
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by deck name' }), {
      target: { value: 'praetors' },
    });
    expect(screen.getByRole('button', { name: /Atraxa/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Goblins/ })).toBeNull();
  });

  it('says so when nothing matches, rather than showing an empty list', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by deck name' }), {
      target: { value: 'zzz' },
    });
    expect(screen.getByText('No deck of yours matches that.')).toBeTruthy();
  });

  it('offers a way back to no deck once one is picked', () => {
    const { onPick } = open({ value: 'deck-1' });
    fireEvent.click(screen.getByRole('button', { name: 'No deck' }));
    expect(onPick).toHaveBeenCalledWith(null);
  });

  it('needs two decks before a randomizer means anything', () => {
    open();
    expect(
      screen.getByRole('button', { name: 'Pick a random deck' }).hasAttribute('disabled')
    ).toBe(true);
  });

  it('shows the estimate alongside a stated bracket that differs (2026-09-24 ruling)', () => {
    open({
      decks: [
        deck({
          id: 'd2',
          name: 'Sandbagged',
          // E1153: stamped with today's scheme, so the estimate reads as 4.
          bracketOverride: 2,
          bracketScheme: '2026-12',
          bracketEstimation: { bracket: 4, scheme: '2026-12' } as Deck['bracketEstimation'],
        }),
      ],
    });
    expect(screen.getByText('Bracket 2 · est. 4')).toBeTruthy();
  });

  it('shows only the stated bracket when it matches the estimate', () => {
    open({
      decks: [
        deck({
          id: 'd2',
          name: 'Matched',
          bracketOverride: 3,
          bracketEstimation: { bracket: 3 } as Deck['bracketEstimation'],
        }),
      ],
    });
    expect(screen.getByText('Bracket 3')).toBeTruthy();
    expect(screen.queryByText(/est\./)).toBeNull();
  });
});

describe('the starter catalog', () => {
  const openStarters = (props: Partial<React.ComponentProps<typeof DeckPickerDialog>> = {}) =>
    open({ startersOnly: true, ...props });

  it('lists the newest precons before anything is typed', async () => {
    openStarters();
    await vi.advanceTimersByTimeAsync(400);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Squirreled Away/ })).toBeTruthy()
    );
    expect(searchProducts).toHaveBeenCalledWith('', 'Commander Deck');
  });

  it('searches the catalog on the server, debounced', async () => {
    openStarters();
    await vi.advanceTimersByTimeAsync(400);
    searchProducts.mockClear();
    const box = screen.getByRole('textbox', { name: 'Search by deck name' });
    fireEvent.change(box, { target: { value: 'sq' } });
    fireEvent.change(box, { target: { value: 'squirrel' } });
    expect(searchProducts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(searchProducts).toHaveBeenCalledTimes(1);
    expect(searchProducts).toHaveBeenCalledWith('squirrel', 'Commander Deck');
  });

  // A starter's commander is what the rest of the table sees on the roster,
  // so it is resolved before the pick lands — never dispatched as null.
  it('resolves the commander before handing the pick back', async () => {
    searchProducts.mockResolvedValue([product('Squirreled Away', 'squirreled.json')]);
    const { onPick } = openStarters();
    await vi.advanceTimersByTimeAsync(400);
    fireEvent.click(await screen.findByRole('button', { name: /Squirreled Away/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(onPick).toHaveBeenCalledWith({
      id: 'starter:squirreled.json',
      name: 'Squirreled Away',
      commander: 'Hazel of the Rootbloom',
      partner: null,
      colorIdentity: ['G', 'W'],
      bracket: null,
      version: null,
    });
  });

  it('still picks when the commander lookup fails', async () => {
    // A distinct file name: the summary cache is module-level on purpose, so a
    // name another test already enriched would answer from it.
    searchProducts.mockResolvedValue([product('Unlooked-up', 'no-commander.json')]);
    fetchProductCommanderSummary.mockRejectedValue(new Error('Failed to fetch'));
    const { onPick } = openStarters();
    await vi.advanceTimersByTimeAsync(400);
    fireEvent.click(await screen.findByRole('button', { name: /Unlooked-up/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(onPick.mock.calls[0][0]).toMatchObject({ commander: null, colorIdentity: [] });
  });

  it('says the catalog is unreachable instead of showing an empty one', async () => {
    searchProducts.mockRejectedValue(new Error('Failed to fetch'));
    openStarters();
    await vi.advanceTimersByTimeAsync(400);
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load the starter decks"
    );
  });

  it('Retry asks the catalog once more and shows the decks it gets', async () => {
    searchProducts.mockRejectedValueOnce(new Error('Failed to fetch'));
    openStarters();
    await vi.advanceTimersByTimeAsync(400);
    await screen.findByRole('alert');
    searchProducts.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await vi.advanceTimersByTimeAsync(400);
    expect(await screen.findByRole('button', { name: /Squirreled Away/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(searchProducts).toHaveBeenCalledTimes(1);
  });

  it('says so when a search matches nothing', async () => {
    searchProducts.mockResolvedValue([]);
    openStarters();
    await vi.advanceTimersByTimeAsync(400);
    expect(await screen.findByText('No starter deck matches that.')).toBeTruthy();
  });

  it('rolls a random starter', async () => {
    const { onPick } = openStarters();
    await vi.advanceTimersByTimeAsync(400);
    await screen.findByRole('button', { name: /Squirreled Away/ });
    fireEvent.click(screen.getByRole('button', { name: 'Pick a random deck' }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(onPick.mock.calls[0][0].id).toMatch(/^starter:/);
  });
});

// A local game is played with physical decks: a friend in the seat plays one
// of their own, and nobody brought a precon picked from a catalog.
describe('a local seat', () => {
  const owner = { id: 'friend-1', name: 'jeminsen' };
  const shelf = {
    ownerUsername: 'jeminsen',
    ownerDisplayName: null,
    decks: [
      {
        deckId: 'their-deck',
        href: '/d/x',
        name: 'Squirrels',
        format: 'commander',
        commanderName: 'Chatterfang, Squirrel General',
        commanderImage: null,
        colorIdentity: ['B', 'G'],
        cardCount: 100,
        bracket: null,
        estimatedBracket: 3,
        visibility: 'friends',
        updatedAt: 0,
      },
    ],
  };

  beforeEach(() => {
    fetchFriendDecks.mockReset();
  });

  it('hides the starter catalog', () => {
    open({ showStarters: false, decks: [] });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByText('You have no decks yet.')).toBeTruthy();
  });

  it("opens on the friend's own decks and picks one of theirs", async () => {
    fetchFriendDecks.mockResolvedValue(shelf);
    const { onPick } = open({ showStarters: false, owner });
    expect(
      screen.getByRole('tab', { name: "jeminsen's decks" }).getAttribute('aria-selected')
    ).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Starter decks' })).toBeNull();
    fireEvent.click(await screen.findByText('Squirrels'));
    expect(fetchFriendDecks).toHaveBeenCalledWith('friend-1');
    expect(onPick).toHaveBeenCalledWith({
      id: 'their-deck',
      name: 'Squirrels',
      commander: 'Chatterfang, Squirrel General',
      partner: null,
      colorIdentity: ['B', 'G'],
      bracket: 3,
      version: null,
    });
  });

  it("Retry asks for the friend's decks once more and shows them", async () => {
    fetchFriendDecks.mockRejectedValueOnce(new Error('Failed to fetch'));
    fetchFriendDecks.mockResolvedValue(shelf);
    open({ showStarters: false, owner });
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load jeminsen's decks.");
    fetchFriendDecks.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Squirrels')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchFriendDecks).toHaveBeenCalledTimes(1);
  });

  it('still offers your decks to a friend who borrows one', async () => {
    fetchFriendDecks.mockResolvedValue(shelf);
    open({ showStarters: false, owner });
    fireEvent.click(screen.getByRole('tab', { name: /My decks/ }));
    expect(screen.getByText('Atraxa')).toBeTruthy();
  });

  it('says why a friend with nothing shared has an empty shelf', async () => {
    fetchFriendDecks.mockResolvedValue({ ...shelf, decks: [] });
    open({ showStarters: false, owner });
    expect(await screen.findByText(/jeminsen has no decks shared with friends/)).toBeTruthy();
  });

  it("says the shelf couldn't load instead of showing an empty one", async () => {
    fetchFriendDecks.mockRejectedValue(new Error('Failed to fetch'));
    open({ showStarters: false, owner });
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load jeminsen's decks"
    );
  });
});
