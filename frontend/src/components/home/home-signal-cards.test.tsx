// @vitest-environment happy-dom
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { pending } from '@/test/pending';
import type { Deck } from '../../store/decks';
import type { EnrichedCard, BinderDef } from '../../types';
import type { ArrivalCandidateCard } from '@/lib/coach/new-arrivals';

vi.mock('@/lib/collection/value-history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/collection/value-history')>();
  return { ...actual, getLatestMovers: vi.fn() };
});
vi.mock('../../store/decks', () => ({ useDecksStore: vi.fn() }));
vi.mock('../../store/collection', () => ({ useCollectionStore: vi.fn() }));
vi.mock('@/lib/collection/allocations', () => ({ useAllocations: vi.fn() }));
vi.mock('@/lib/api', () => ({ useSetMap: vi.fn() }));
vi.mock('@/lib/binder/materialize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/binder/materialize')>();
  return { materializeBinders: vi.fn(actual.materializeBinders) };
});
const mockUseCardThumb = vi.hoisted(() => vi.fn(() => undefined as string | undefined));
vi.mock('@/lib/cards/card-thumbs', () => ({
  useCardThumb: mockUseCardThumb,
  cachedCardThumb: () => 'cached-thumb.png',
}));
// The preview itself is CardPreview's own suite; here only what it was handed.
vi.mock('@/components/card/CardPreview', () => ({
  CardPreview: (p: {
    cards: EnrichedCard[];
    index: number;
    sectionLabels: string[];
    source: string;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="Card preview" data-source={p.source}>
      <span data-testid="preview-card">{p.cards[p.index].scryfallId}</span>
      <span data-testid="preview-copy">{p.cards[p.index].copyId}</span>
      <span data-testid="preview-image">{p.cards[p.index].imageNormal}</span>
      <span data-testid="preview-label">{p.sectionLabels[p.index]}</span>
      <span data-testid="preview-count">{p.cards.length}</span>
      <button type="button" onClick={p.onClose}>
        Close
      </button>
    </div>
  ),
}));

import { PriceMoversCard } from './PriceMoversCard';
import { RecentlyAddedCard } from './RecentlyAddedCard';
import { rememberArrivalWatchlist } from '@/lib/coach/arrival-watchlist';
import { useBinderReviewCount } from './use-binder-review-count';
import { getLatestMovers, dayKey } from '@/lib/collection/value-history';
import { useDecksStore } from '../../store/decks';
import { useCollectionStore } from '../../store/collection';
import { useAllocations } from '@/lib/collection/allocations';
import { useSetMap } from '@/lib/api';
import { materializeBinders } from '@/lib/binder/materialize';
import { printingFinishKey } from '@/lib/collection/collection-mutations';

const mockGetLatestMovers = getLatestMovers as unknown as ReturnType<typeof vi.fn>;
const mockUseDecksStore = useDecksStore as unknown as ReturnType<typeof vi.fn>;
const mockUseCollectionStore = useCollectionStore as unknown as ReturnType<typeof vi.fn>;
const mockUseAllocations = useAllocations as unknown as ReturnType<typeof vi.fn>;
const mockUseSetMap = useSetMap as unknown as ReturnType<typeof vi.fn>;
const mockMaterializeBinders = materializeBinders as unknown as ReturnType<typeof vi.fn>;

function renderIn(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

function makeDeck(overrides: Partial<Deck> = {}): Deck {
  return {
    id: 'deck-1',
    name: 'Deck',
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: [],
    sideboard: [],
    generationContext: null,
    color: '#888888',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as Deck;
}

function candidate(
  overrides: Partial<ArrivalCandidateCard> & { name: string }
): ArrivalCandidateCard {
  return {
    typeLine: 'Creature — Human',
    cmc: 2,
    colorIdentity: [],
    ...overrides,
  };
}

function makeCard(overrides: Partial<EnrichedCard> = {}): EnrichedCard {
  return {
    copyId: crypto.randomUUID(),
    name: 'Test Card',
    setCode: 'TST',
    setName: 'Test Set',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: `id-${Math.random()}`,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    cmc: 2,
    typeLine: 'Instant',
    colorIdentity: ['R'],
    ...overrides,
  } as EnrichedCard;
}

function makeBinder(overrides: Partial<BinderDef> = {}): BinderDef {
  return {
    id: `binder-${Math.random()}`,
    name: 'Test Binder',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [{ field: 'name', dir: 'asc' }],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#fff',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  } as BinderDef;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem('sc-home-shape');
  mockUseCardThumb.mockReturnValue(undefined);
  // Every card that resolves owned-printing art reads the collection; default
  // it to empty so a case that doesn't care needn't stub the store.
  mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
    sel({ cards: [], importHistory: [], binders: [], lists: [] })
  );
});

const riser = {
  scryfallId: 'a',
  finish: 'nonfoil',
  name: 'Riser',
  setCode: 'tst',
  before: 1,
  after: 3,
  copies: 1,
};

function freshMovers(movers = [riser]) {
  return { day: dayKey(Date.now()), at: Date.now(), movers };
}

describe('PriceMoversCard', () => {
  it('shows the loading skeleton while the IndexedDB read is in flight', () => {
    mockGetLatestMovers.mockReturnValue(pending(null));
    renderIn(<PriceMoversCard />);
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy();
  });

  // Nothing to show renders nothing (style-guide/app-shell.md § Home): it used to be a
  // "Price history builds after your next refresh." row holding a grid cell.
  it('renders nothing when there is no movers record yet', async () => {
    mockGetLatestMovers.mockResolvedValue(null);
    const { container } = renderIn(<PriceMoversCard />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('renders nothing when the latest movers record is stale', async () => {
    mockGetLatestMovers.mockResolvedValue({
      day: '2020-01-01',
      at: new Date('2020-01-01').getTime(),
      movers: [{ ...riser, name: 'Old Card' }],
    });
    const { container } = renderIn(<PriceMoversCard />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('renders fresh movers with a signed, formatted delta and a "today" meta', async () => {
    mockGetLatestMovers.mockResolvedValue(
      freshMovers([riser, { ...riser, scryfallId: 'b', name: 'Faller', before: 5, after: 2 }])
    );
    renderIn(<PriceMoversCard />);
    expect(await screen.findByText('Riser')).toBeTruthy();
    expect(screen.getByText('+$2.00')).toBeTruthy();
    expect(screen.getByText('Faller')).toBeTruthy();
    expect(screen.getByText('−$3.00')).toBeTruthy();
    expect(screen.getByText('today')).toBeTruthy();
    // The trend chart lives in the Breakdown drawer; bare /collection opened
    // the card list instead.
    expect(screen.getByRole('link', { name: 'View trend' }).getAttribute('href')).toBe(
      '/collection?stats'
    );
  });

  it('caps the list at 4 movers', async () => {
    mockGetLatestMovers.mockResolvedValue(
      freshMovers(
        Array.from({ length: 6 }, (_, i) => ({ ...riser, scryfallId: `s${i}`, name: `Card ${i}` }))
      )
    );
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Card 0');
    expect(container.querySelectorAll('.home-movers-row')).toHaveLength(4);
  });

  // One fact, one place: the collection total and its sparkline live in the
  // hero now. This card is only the cards that moved.
  it('never restates the collection total or draws the sparkline', async () => {
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    expect(container.querySelector('.home-value-sparkline')).toBeNull();
    expect(container.querySelector('.home-hero-value-amount')).toBeNull();
  });

  it('renders a mover thumbnail via useCardThumb, given the card name', async () => {
    mockUseCardThumb.mockReturnValue('riser-thumb.png');
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    expect(mockUseCardThumb).toHaveBeenCalledWith('Riser', 'normal');
    const img = container.querySelector('.home-thumb img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('riser-thumb.png');
    expect(img?.getAttribute('alt')).toBe('');
  });

  it('prefers the owned printing art over the name lookup, keyed on scryfallId', async () => {
    mockUseCardThumb.mockReturnValue('wrong-printing.png');
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({
        cards: [
          makeCard({ name: 'Riser', scryfallId: 'other-printing', imageNormal: 'not-mine.png' }),
          makeCard({ name: 'Riser', scryfallId: 'a', imageNormal: 'my-printing.png' }),
        ],
        importHistory: [],
      })
    );
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    const img = container.querySelector('.home-thumb img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('my-printing.png');
    expect(mockUseCardThumb).toHaveBeenCalledWith(undefined, 'normal');
  });

  // A 1x screen draws the 488px `normal` image soft at tile size; Scryfall's
  // pre-scaled `small` is offered beside it so the browser can pick it.
  it('offers the small Scryfall image in a srcset', async () => {
    const normal = 'https://cards.scryfall.io/normal/front/a/a/a.jpg?1';
    mockUseCardThumb.mockReturnValue(normal);
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    const img = container.querySelector('.home-thumb img') as HTMLImageElement;
    expect(img.getAttribute('srcset')).toBe(
      'https://cards.scryfall.io/thumb/front/a/a/a.webp?1 146w, ' +
        'https://cards.scryfall.io/grid/front/a/a/a.webp?1 488w'
    );
  });

  it('opens the card preview on the tapped mover, with every mover swipeable', async () => {
    const owned = makeCard({ name: 'Riser', scryfallId: 'a', imageNormal: 'my-printing.png' });
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ cards: [owned], importHistory: [] })
    );
    mockGetLatestMovers.mockResolvedValue(
      freshMovers([riser, { ...riser, scryfallId: 'b', name: 'Faller', before: 5, after: 2 }])
    );
    renderIn(<PriceMoversCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Faller/ }));
    expect(await screen.findByRole('dialog', { name: 'Card preview' })).toBeTruthy();
    // Faller left the collection: a stand-in on its own printing, with the
    // art the thumbnail already resolved.
    expect(screen.getByTestId('preview-card').textContent).toBe('b');
    expect(screen.getByTestId('preview-image').textContent).toBe('cached-thumb.png');
    expect(screen.getByTestId('preview-label').textContent).toBe('Down $3.00 (60%) today');
    expect(screen.getByTestId('preview-count').textContent).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('previews the copy you hold, in the finish that moved', async () => {
    const nonfoil = makeCard({ name: 'Riser', scryfallId: 'a', finish: 'nonfoil' });
    const foil = makeCard({ name: 'Riser', scryfallId: 'a', finish: 'foil', copyId: 'foil-copy' });
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ cards: [nonfoil, foil], importHistory: [] })
    );
    mockGetLatestMovers.mockResolvedValue(freshMovers([{ ...riser, finish: 'foil' }]));
    renderIn(<PriceMoversCard />);
    fireEvent.click(await screen.findByRole('button', { name: /Riser/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Card preview' });
    expect(dialog.getAttribute('data-source')).toBe('collection');
    expect(screen.getByTestId('preview-copy').textContent).toBe('foil-copy');
    expect(screen.getByTestId('preview-label').textContent).toBe('Up $2.00 (200%) today');
  });

  it('carries polarity via glyph + sign + SR text, not color alone', async () => {
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    const delta = container.querySelector('.home-movers-delta--up')!;
    expect(delta.textContent).toContain('▲');
    expect(delta.querySelector('.sr-only')?.textContent).toBe('up');
    expect(screen.getByText('(+200%)')).toBeTruthy();
  });

  // A move that drops to its own line (narrow card, large text) starts at the
  // facts' edge because the two share one wrapping box and the thumb is
  // outside it (styles/home-movers-reflow.test.ts pins the CSS half).
  it('keeps the move in the facts box, beside the thumb, so a dropped move lines up with the facts', async () => {
    mockGetLatestMovers.mockResolvedValue(freshMovers());
    const { container } = renderIn(<PriceMoversCard />);
    await screen.findByText('Riser');
    const row = container.querySelector('.home-movers-row')!;
    const body = row.querySelector(':scope > .home-movers-body')!;
    expect(body).toBeTruthy();
    expect(body.querySelector(':scope > .home-movers-info')).toBeTruthy();
    expect(body.querySelector(':scope > .home-movers-delta')).toBeTruthy();
    expect(row.querySelector(':scope > .home-mover-thumb')).toBeTruthy();
    // The arrow travels with the amount; only the percent may drop.
    const move = body.querySelector('.home-movers-delta > .home-movers-delta-move')!;
    expect(move.textContent).toContain('▲');
    expect(move.querySelector('.home-movers-delta-amount')).toBeTruthy();
  });
});

describe('RecentlyAddedCard', () => {
  function stores(opts: {
    decks?: Deck[];
    cards?: unknown[];
    importHistory?: unknown[];
    hydrating?: boolean;
    decksHydrated?: boolean;
  }) {
    mockUseDecksStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ decks: opts.decks ?? [], hydrated: opts.decksHydrated ?? true })
    );
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({
        cards: opts.cards ?? [],
        importHistory: opts.importHistory ?? [],
        hydrating: opts.hydrating ?? false,
      })
    );
  }

  const importEntry = (id: string, count: number, addedAt: number) => ({
    id,
    name: 'pasted-list',
    count,
    format: 'plain',
    addedAt,
  });
  /** Cards from an earlier import, so the latest one is an addition to the
   *  collection rather than the whole of it (isRecentPartialImport). */
  const earlier = (n: number) =>
    Array.from({ length: n }, (_, i) => makeCard({ name: `Earlier ${i}`, importId: 'earlier' }));

  // The import timestamps below are small epoch values; pin "now" just after
  // them so they read as this month's imports.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the skeleton while the stores are still hydrating (E277)', () => {
    stores({ hydrating: true, decksHydrated: false });
    renderIn(<RecentlyAddedCard />);
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy();
  });

  it('renders nothing before any import', () => {
    stores({});
    const { container } = renderIn(<RecentlyAddedCard />);
    expect(container.innerHTML).toBe('');
  });

  // The old card summed per-deck counts ("326 new"), counting a card once per
  // deck it fit. The figure here is the import's own card count.
  it("headlines the LATEST import's own card count, not a sum across decks", () => {
    stores({
      importHistory: [importEntry('old', 900, 1000), importEntry('new', 118, 5000)],
      cards: earlier(900),
    });
    const { container } = renderIn(<RecentlyAddedCard />);
    expect(container.querySelector('.home-added-count')?.textContent).toBe('118');
    expect(screen.getByText(/^Imported /)).toBeTruthy();
  });

  it("fans that import's own cards, deduped by name, owned art first", () => {
    mockUseCardThumb.mockReturnValue('looked-up.png');
    stores({
      importHistory: [importEntry('imp', 3, 5000)],
      cards: [
        makeCard({ name: 'Sol Ring', importId: 'imp', imageNormal: 'my-sol-ring.png' }),
        makeCard({ name: 'Sol Ring', importId: 'imp', imageNormal: 'my-sol-ring.png' }),
        makeCard({ name: 'Arcane Signet', importId: 'imp' }),
        makeCard({ name: 'Elsewhere', importId: 'other', imageNormal: 'no.png' }),
      ],
    });
    const { container } = renderIn(<RecentlyAddedCard />);
    const imgs = [...container.querySelectorAll('.home-added-fan img')].map((i) =>
      i.getAttribute('src')
    );
    expect(imgs).toEqual(['my-sol-ring.png', 'looked-up.png']);
  });

  // Only cards the deck's coach wants count, the same cards the deck page's
  // new-arrivals sheet lists; the link opens that sheet.
  it("lists the decks whose coach wants a new card, linking to the deck's sheet", () => {
    rememberArrivalWatchlist('atraxa', new Set(['sol ring']), ['atraxa']);
    const deck = makeDeck({ id: 'atraxa', name: 'Atraxa Superfriends', updatedAt: 1000 });
    stores({
      decks: [deck],
      importHistory: [importEntry('imp', 2, 5000)],
      cards: [
        candidate({ name: 'Sol Ring', updatedAt: 2000 }),
        candidate({ name: 'Arcane Signet', updatedAt: 2000 }),
        ...earlier(20),
      ],
    });
    renderIn(<RecentlyAddedCard />);
    const link = screen.getByRole('link', { name: 'Review 1 new card for Atraxa Superfriends' });
    expect(link.getAttribute('href')).toBe('/decks/atraxa?arrivals=1');
    expect(screen.getByText('1 fit')).toBeTruthy();
  });

  it('lists no deck that was never opened on this browser', () => {
    const deck = makeDeck({ id: 'atraxa', name: 'Atraxa Superfriends', updatedAt: 1000 });
    stores({
      decks: [deck],
      importHistory: [importEntry('imp', 2, 5000)],
      cards: [candidate({ name: 'Sol Ring', updatedAt: 2000 }), ...earlier(20)],
    });
    renderIn(<RecentlyAddedCard />);
    expect(screen.queryByText(/fit$/)).toBeNull();
  });
});

describe('RecentlyAddedCard gives way when it has nothing new', () => {
  const stores = (importHistory: unknown[], cards: unknown[]) => {
    mockUseDecksStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ decks: [], hydrated: true })
    );
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ cards, importHistory, hydrating: false })
    );
  };
  const DAY = 86_400_000;
  const cards = (n: number, importId: string) =>
    Array.from({ length: n }, (_, i) => makeCard({ name: `C${i}`, importId }));

  // The screenshot that started T164: "Recently added · 13,557 cards", the
  // whole collection restated beside the hero's own card count.
  it('renders nothing when the latest import is the whole collection', () => {
    const now = Date.now();
    stores(
      [{ id: 'all', name: 'x', count: 100, format: 'plain', addedAt: now - DAY }],
      cards(100, 'all')
    );
    const { container } = renderIn(<RecentlyAddedCard />);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing once the latest import is over a month old', () => {
    const now = Date.now();
    stores(
      [{ id: 'add', name: 'x', count: 10, format: 'plain', addedAt: now - 31 * DAY }],
      [...cards(10, 'add'), ...cards(100, 'earlier')]
    );
    const { container } = renderIn(<RecentlyAddedCard />);
    expect(container.innerHTML).toBe('');
  });
});

describe('useBinderReviewCount', () => {
  const allocations = new Map();
  beforeEach(() => {
    mockUseAllocations.mockReturnValue(allocations);
    mockUseSetMap.mockReturnValue(undefined);
  });

  it('is null (still computing) while the collection is hydrating, and never computes', () => {
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ cards: [], binders: [], importHistory: [], hydrating: true })
    );
    const { result } = renderHook(() => useBinderReviewCount());
    expect(result.current).toBeNull();
    expect(mockMaterializeBinders).not.toHaveBeenCalled();
  });

  it('is a zero count with no binders, without computing anything', () => {
    mockUseCollectionStore.mockImplementation((sel: (s: Record<string, unknown>) => unknown) =>
      sel({ cards: [], binders: [], importHistory: [] })
    );
    const { result } = renderHook(() => useBinderReviewCount());
    expect(result.current).toEqual({ count: 0, binderCount: 0 });
    expect(mockMaterializeBinders).not.toHaveBeenCalled();
  });

  it('defers materializeBinders past first render, then resolves the real count', async () => {
    const cheap = makeCard({ scryfallId: 'cheap', name: 'Cheap', purchasePrice: 8 });
    const reviewedBinder = makeBinder({
      filterGroups: [{ filter: { priceMin: 5 } }],
      lastReviewedSnapshot: {
        at: Date.now() - 86_400_000,
        keys: [],
        // Observed at $2 (under the $5 threshold) before, now $8 — just
        // qualified into the binder, so this is 1 pending "added" review.
        cardSnapshots: { [printingFinishKey(cheap)]: { price: 2 } },
      },
    });
    // Stable references, as the real store hands out: fresh arrays per render
    // would re-run the deferred effect on every state change.
    const state = { cards: [cheap], binders: [reviewedBinder], importHistory: [] };
    mockUseCollectionStore.mockImplementation((sel: (s: typeof state) => unknown) => sel(state));

    const { result } = renderHook(() => useBinderReviewCount());
    // The O(cards × binders) pass must not have run during render.
    expect(result.current).toBeNull();
    expect(mockMaterializeBinders).not.toHaveBeenCalled();

    // happy-dom has no requestIdleCallback, so the hook falls back to setTimeout(0).
    await waitFor(() => expect(result.current).toEqual({ count: 1, binderCount: 1 }));
    expect(mockMaterializeBinders).toHaveBeenCalledTimes(1);
  });

  it('is zero once every binder is caught up', async () => {
    const binder = makeBinder({ filterGroups: [{ filter: { priceMin: 5 } }] });
    mockUseCollectionStore.mockImplementation(
      (sel: (s: { cards: EnrichedCard[]; binders: BinderDef[]; importHistory: [] }) => unknown) =>
        sel({ cards: [makeCard()], binders: [binder], importHistory: [] })
    );
    const { result } = renderHook(() => useBinderReviewCount());
    await waitFor(() => expect(result.current).toEqual({ count: 0, binderCount: 1 }));
  });
});
