// @vitest-environment happy-dom
/**
 * TradeOfferList's settled note.
 *
 * "Settled — your collection is up to date" was true and useless: this app is
 * about PHYSICAL binders, and the thing left to do after a trade is put the
 * cards away. The note names the binder and page each incoming card routed to,
 * and falls back to the plain confirmation whenever routing has no answer.
 *
 * No `@testing-library/jest-dom` in this repo — plain vitest matchers.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard } from '../../types';
import type { TradeOffer } from '@/lib/trade/trades-client';

vi.mock('@/lib/cards/card-thumbs', () => ({
  useCardThumb: () => undefined,
  usePrintingThumb: () => ({ src: undefined, id: undefined }),
}));
// The value line fetches floor prices; mocked so a test can price a side (the
// net tests) and everything else sees "unknown".
let floors = new Map<string, number>();
vi.mock('@/lib/trade/trade-value', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/trade/trade-value')>('@/lib/trade/trade-value');
  return { ...actual, useFloorPrices: () => ({ prices: floors, pending: false }) };
});
// The device-local price cache a pinned printing is priced from.
let pinned: Record<string, number> = {};
vi.mock('@/lib/collection/card-prices', async () => {
  const actual = await vi.importActual<typeof import('@/lib/collection/card-prices')>(
    '@/lib/collection/card-prices'
  );
  return {
    ...actual,
    getPrice: (id: string) => (id in pinned ? { usd: pinned[id], eur: pinned[id] } : undefined),
  };
});
let refusal: string | undefined;
vi.mock('@/lib/trade/use-trade-settlement', () => ({
  settleTrade: vi.fn(),
  settlementRefusal: () => refusal,
}));
const removeTrade = vi.fn();
const declineTrade = vi.fn();
const withdrawTrade = vi.fn();
vi.mock('@/lib/trade/trades-client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/trade/trades-client')>(
    '@/lib/trade/trades-client'
  );
  return {
    ...actual,
    removeTrade: (id: string) => removeTrade(id),
    declineTrade: (id: string) => declineTrade(id),
    withdrawTrade: (id: string) => withdrawTrade(id),
  };
});

let storeState: { cards: EnrichedCard[]; binders: BinderDef[] } = { cards: [], binders: [] };
vi.mock('../../store/collection', () => ({
  useCollectionStore: (sel: (s: unknown) => unknown) => sel(storeState),
}));
vi.mock('../../store/decks', () => ({
  useDecksStore: (sel: (s: unknown) => unknown) => sel({ decks: [] }),
}));
vi.mock('../../store/cube', () => ({
  useCubeStore: (sel: (s: unknown) => unknown) => sel({ saved: [] }),
}));

// The carousel itself is covered by CardPreview.test; here we only care that
// the chip opens it, with the whole offer and on the right slide.
const previewProps = vi.fn();
vi.mock('@/components/card/CardPreview', () => ({
  CardPreview: (props: {
    cards: { name: string }[];
    index: number;
    renderPanelExtra?: unknown;
  }) => {
    previewProps(props);
    return <div data-testid="preview">{props.cards[props.index]?.name}</div>;
  },
}));

const resolveTradePreview = vi.fn();
vi.mock('@/lib/trade/trade-preview', () => ({
  resolveTradePreview: (cards: unknown[]) => resolveTradePreview(cards),
}));

import { TradeOfferList } from './TradeOfferList';

function card(over: Partial<EnrichedCard> & { copyId: string }): EnrichedCard {
  return {
    name: 'Rhystic Study',
    oracleId: 'o-rhystic',
    setCode: 'cmr',
    setName: 'Commander Legends',
    collectorNumber: '1',
    rarity: 'rare',
    scryfallId: 'scry-1',
    purchasePrice: 30,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Enchantment',
    ...over,
  } as EnrichedCard;
}

function binder(over: Partial<BinderDef> = {}): BinderDef {
  return {
    id: 'b1',
    name: 'Blue Staples',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [{ field: 'name', dir: 'asc' }],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#48f',
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

const settled: TradeOffer = {
  id: 't1',
  mine: true,
  counterpartyId: 'f1',
  counterpartyUsername: 'tradepal',
  counterpartyDisplayName: 'Trade Pal',
  status: 'accepted',
  note: '',
  give: [],
  receive: [{ oracleId: 'o-rhystic', name: 'Rhystic Study', quantity: 1, copies: [] }],
  settled: true,
  createdAt: 1,
  updatedAt: 2,
  resolvedAt: 2,
};

function mount(offer: TradeOffer = settled) {
  return render(
    <MemoryRouter>
      <TradeOfferList offers={[offer]} onChanged={() => {}} />
    </MemoryRouter>
  );
}

describe('settled note', () => {
  it('names the binder and page each incoming card was filed into', () => {
    storeState = { cards: [card({ copyId: 'c1' })], binders: [binder()] };
    mount();
    // Scoped to the note — the card name also appears in the offer's own chip.
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('Rhystic Study');
    expect(note.textContent).toContain('Blue Staples');
    expect(note.textContent).toContain('Blue Staples · p. 1');
    // The card name is the part you scan for while holding the pile.
    expect(note.querySelector('.trade-offer-filed-card')?.textContent).toBe('Rhystic Study');
  });

  it('falls back to the plain confirmation when no binders are defined', () => {
    storeState = { cards: [card({ copyId: 'c1' })], binders: [] };
    mount();
    expect(screen.getByRole('status').textContent).toContain('your collection is up to date');
  });

  it('falls back when the received card routed nowhere', () => {
    // A binder that matches nothing → the card lands uncategorized, so there is
    // no page to send anyone to.
    storeState = {
      cards: [card({ copyId: 'c1', purchasePrice: 0.1 })],
      binders: [binder({ filterGroups: [{ filter: { priceMin: 500 } }] })],
    };
    mount();
    expect(screen.getByRole('status').textContent).toContain('your collection is up to date');
  });

  it('caps the named cards and counts the rest', () => {
    const names = ['Rhystic Study', 'Smothering Tithe', 'Jeweled Lotus', 'Sol Ring'];
    storeState = {
      cards: names.map((name, i) =>
        card({ copyId: `c${i}`, name, oracleId: `o-${i}`, scryfallId: `s-${i}` })
      ),
      binders: [binder()],
    };
    mount({
      ...settled,
      receive: names.map((name, i) => ({ oracleId: `o-${i}`, name, quantity: 1, copies: [] })),
    });
    // Three named, the tail counted — 40 lines a side is legal on the wire.
    expect(screen.getByRole('status').textContent).toContain('and 1 more');
  });

  it('says why a trade the server refuses is not in the collection (E1238)', () => {
    refusal = 'This account has reached its 200 MB storage limit.';
    storeState = { cards: [card({ copyId: 'c1' })], binders: [binder()] };
    mount({ ...settled, settled: false });
    expect(screen.getByRole('status').textContent).toBe(
      'Not in your collection yet. This account has reached its 200 MB storage limit.'
    );
    refusal = undefined;
  });

  it('says nothing about filing while the trade is still settling', () => {
    storeState = { cards: [card({ copyId: 'c1' })], binders: [binder()] };
    mount({ ...settled, settled: false });
    expect(screen.getByRole('status').textContent).toContain('Adding to your collection');
  });
});

describe('card preview', () => {
  const twoSided: TradeOffer = {
    ...settled,
    status: 'proposed',
    settled: false,
    give: [{ oracleId: 'o-sol', name: 'Sol Ring', quantity: 1, copies: [] }],
    receive: [{ oracleId: 'o-rhystic', name: 'Rhystic Study', quantity: 1, copies: [] }],
  };

  beforeEach(() => {
    previewProps.mockReset();
    resolveTradePreview.mockReset();
    storeState = { cards: [], binders: [] };
    resolveTradePreview.mockResolvedValue({
      cards: [{ name: 'Sol Ring' }, { name: 'Rhystic Study' }],
      indexOf: (c: { name: string }) => (c.name === 'Sol Ring' ? 0 : 1),
    });
  });

  it('opens the carousel on the card you tapped', async () => {
    mount(twoSided);
    fireEvent.click(screen.getByLabelText(/^Preview Rhystic Study/));
    expect((await screen.findByTestId('preview')).textContent).toBe('Rhystic Study');
  });

  it('spans the WHOLE offer, give side then get side', async () => {
    // A trade is one decision about a set of cards — you should be able to
    // swipe from what you're giving straight into what you're getting.
    mount(twoSided);
    fireEvent.click(screen.getByLabelText(/^Preview Sol Ring/));
    await screen.findByTestId('preview');
    expect(resolveTradePreview).toHaveBeenCalledWith([...twoSided.give, ...twoSided.receive]);
    expect(previewProps.mock.calls[0][0].cards.map((c: { name: string }) => c.name)).toEqual([
      'Sol Ring',
      'Rhystic Study',
    ]);
  });

  it('notes in the carousel that an "any printing" slide is only an example', async () => {
    resolveTradePreview.mockResolvedValue({
      cards: [{ name: 'Sol Ring' }, { name: 'Rhystic Study' }],
      indexOf: (c: { name: string }) => (c.name === 'Sol Ring' ? 0 : 1),
      slideNotes: new Map([[1, 'Any printing. This one is an example.']]),
    });
    mount(twoSided);
    fireEvent.click(screen.getByLabelText(/^Preview Rhystic Study/));
    await screen.findByTestId('preview');
    const extra = previewProps.mock.calls[0][0].renderPanelExtra as (i: number) => unknown;
    expect(extra(0)).toBeNull();
    expect(JSON.stringify(extra(1))).toContain('Any printing. This one is an example.');
  });

  it('opens at the first slide when the tapped card itself could not resolve', async () => {
    // One dead lookup must not block looking at the rest of the deal.
    resolveTradePreview.mockResolvedValue({
      cards: [{ name: 'Sol Ring' }],
      indexOf: () => -1,
    });
    mount(twoSided);
    fireEvent.click(screen.getByLabelText(/^Preview Rhystic Study/));
    expect((await screen.findByTestId('preview')).textContent).toBe('Sol Ring');
  });

  it('stays closed and warns when nothing resolves at all', async () => {
    resolveTradePreview.mockResolvedValue({ cards: [], indexOf: () => -1 });
    mount(twoSided);
    fireEvent.click(screen.getByLabelText(/^Preview Sol Ring/));
    await Promise.resolve();
    expect(screen.queryByTestId('preview')).toBeNull();
  });
});

describe('whose move, the net, and finished rows', () => {
  const open: TradeOffer = {
    ...settled,
    status: 'proposed',
    settled: false,
    note: 'Bring these Thursday?',
    give: [
      {
        oracleId: 'o-sol',
        name: 'Sol Ring',
        quantity: 1,
        copies: [{ scryfallId: 'scry-sol', finish: 'nonfoil' }],
      },
    ],
    receive: [{ oracleId: 'o-rhystic', name: 'Rhystic Study', quantity: 1, copies: [] }],
  };

  beforeEach(() => {
    floors = new Map();
    pinned = {};
    removeTrade.mockReset();
    storeState = { cards: [], binders: [] };
  });

  it('the pill says whose move it is, not a bare "Waiting"', () => {
    mount({ ...open, id: 'in', mine: false });
    expect(screen.getByTestId('trade-status-in').textContent).toBe('Your call');
    mount({ ...open, id: 'out', mine: true });
    expect(screen.getByTestId('trade-status-out').textContent).toBe('Waiting on them');
  });

  it('states the net once both sides are priced, as an estimate when a side is a floor', () => {
    pinned = { 'scry-sol': 2 };
    floors = new Map([['Rhystic Study', 42]]);
    mount(open);
    expect(screen.getByText('You come out about $40.00 ahead')).toBeTruthy();
  });

  it('prices every line beside its card, and totals each side at the foot of its column', async () => {
    pinned = { 'scry-sol': 2, 'scry-mox': 3.1 };
    floors = new Map([['Rhystic Study', 42]]);
    mount({
      ...open,
      give: [
        ...open.give,
        {
          oracleId: 'o-mox',
          name: 'Mox Amber',
          quantity: 2,
          copies: [
            { scryfallId: 'scry-mox', finish: 'nonfoil' },
            { scryfallId: 'scry-mox', finish: 'nonfoil' },
          ],
        },
        {
          oracleId: 'o-x',
          name: 'Unpriced Thing',
          quantity: 1,
          copies: [{ scryfallId: 'scry-x', finish: 'nonfoil' }],
        },
      ],
    });
    // The unpriced line is looked up by printing (and fails here), so wait it out.
    const give = screen.getByRole('list', { name: 'You give' });
    await waitFor(() =>
      expect(
        [...give.querySelectorAll('.trade-offer-line-price')].map((n) => n.textContent)
      ).toEqual(['$2.00', '$6.20', 'No price'])
    );
    const get = screen.getByRole('list', { name: 'You get' });
    expect(get.querySelector('.trade-offer-line-price')?.textContent).toBe('from $42.00');
    const totals = [...document.querySelectorAll('.trade-offer-side-total')].map(
      (n) => n.textContent
    );
    expect(totals).toEqual(['Total$8.20 +?', 'Totalfrom $42.00']);
  });

  it('a line with one unpriced copy admits the gap like the total does, and a cached zero is not free', async () => {
    pinned = { 'scry-mox': 3.1, 'scry-zero': 0 };
    mount({
      ...open,
      give: [
        {
          oracleId: 'o-mox',
          name: 'Mox Amber',
          quantity: 2,
          copies: [
            { scryfallId: 'scry-mox', finish: 'nonfoil' },
            { scryfallId: 'scry-gone', finish: 'nonfoil' },
          ],
        },
        {
          oracleId: 'o-zero',
          name: 'Zero Card',
          quantity: 1,
          copies: [{ scryfallId: 'scry-zero', finish: 'nonfoil' }],
        },
      ],
    });
    const give = screen.getByRole('list', { name: 'You give' });
    await waitFor(() =>
      expect(
        [...give.querySelectorAll('.trade-offer-line-price')].map((n) => n.textContent)
      ).toEqual(['$3.10 +?', 'No price'])
    );
    expect(document.querySelector('.trade-offer-side-total')?.textContent).toBe('Total$3.10 +?');
  });

  it('a side nothing could price says "No price", never "from $0.00 +?"', () => {
    mount(open);
    const totals = [...document.querySelectorAll('.trade-offer-side-total')].map(
      (n) => n.textContent
    );
    expect(totals[1]).toBe('TotalNo price');
    expect(screen.queryByText(/\$0\.00/)).toBeNull();
  });

  it('a finished trade keeps one value per side and no line prices', () => {
    pinned = { 'scry-sol': 2 };
    floors = new Map([['Rhystic Study', 42]]);
    mount({ ...open, status: 'declined' });
    expect(document.querySelector('.trade-offer-line-price')).toBeNull();
    expect(document.querySelector('.trade-offer-side-total')).toBeNull();
    expect(screen.getByText('$2.00')).toBeTruthy();
  });

  it('says so when the deal favors them', () => {
    pinned = { 'scry-sol': 50 };
    floors = new Map([['Rhystic Study', 42]]);
    mount(open);
    expect(screen.getByText('They come out about $8.00 ahead')).toBeTruthy();
  });

  it('prices an asked printing at THAT printing, not the cheapest one', async () => {
    // Llanowar Elves pinned to a printing this device has never owned: it
    // read "from $0.30" (the cheapest printing) while its own preview said
    // $2.26. The floor is set here only to prove it is not what gets used.
    const { __resetFloorCache } =
      await vi.importActual<typeof import('@/lib/trade/trade-value')>('@/lib/trade/trade-value');
    __resetFloorCache();
    pinned = { 'scry-sol': 2.57 };
    floors = new Map([['Llanowar Elves', 0.3]]);
    const fetchMock = vi.fn(async (url: string) => ({
      ok: url.includes('/api/cards/by-id/scry-elves'),
      json: async () => ({ card: { prices: { usd: '2.26', usd_foil: '20.00' } } }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      mount({
        ...open,
        mine: true,
        receive: [
          {
            oracleId: 'o-elves',
            name: 'Llanowar Elves',
            quantity: 1,
            copies: [{ scryfallId: 'scry-elves', finish: 'nonfoil' }],
          },
        ],
      });
      // Once on the line, once as the side's total.
      expect(await screen.findAllByText('$2.26')).toHaveLength(2);
      expect(screen.queryByText(/from \$0\.30/)).toBeNull();
      // Both sides exact now, so the net is stated without "about".
      expect(screen.getByText('Even')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('states no net at all while a side cannot be priced', () => {
    pinned = { 'scry-sol': 2 };
    // No floor for Rhystic Study → the get side reads "+?" and the net stays
    // out: a subtraction with a missing term is a lie with a dollar sign.
    mount(open);
    expect(screen.queryByText(/come out|even/i)).toBeNull();
  });

  it('a finished trade is compact: no note, no net, and Remove takes it off your list', async () => {
    pinned = { 'scry-sol': 2 };
    floors = new Map([['Rhystic Study', 42]]);
    removeTrade.mockResolvedValue(undefined);
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <TradeOfferList
          offers={[{ ...open, id: 'gone', status: 'declined', resolvedAt: 3 }]}
          onChanged={onChanged}
        />
      </MemoryRouter>
    );

    expect(screen.queryByText(/Bring these Thursday/)).toBeNull();
    expect(screen.queryByText(/come out/)).toBeNull();
    // The record of what changed hands stays, and stays tappable.
    expect(screen.getByRole('button', { name: /^Preview Sol Ring/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Remove this trade with Trade Pal/ }));
    await waitFor(() => expect(removeTrade).toHaveBeenCalledWith('gone'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('an offer still in motion keeps its note and offers no Remove', () => {
    mount(open);
    expect(screen.getByText(/Bring these Thursday/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Remove this trade/ })).toBeNull();

    // Accepted but not yet settled here: the settlement sweep still needs it.
    mount({ ...open, id: 'mid', status: 'accepted', settled: false });
    expect(screen.queryByRole('button', { name: /Remove this trade/ })).toBeNull();
  });
});

// E501: declining or withdrawing is final on the server (there is no restore
// endpoint), so each asks first, and says so, per the verb contract. Before
// this both were one tap with neither a confirm nor an Undo.
describe('declining and withdrawing ask first', () => {
  const open: TradeOffer = { ...settled, status: 'proposed', settled: false, resolvedAt: null };

  beforeEach(() => {
    declineTrade.mockReset().mockResolvedValue(undefined);
    withdrawTrade.mockReset().mockResolvedValue(undefined);
    storeState = { cards: [], binders: [] };
  });

  it('Decline from the review does nothing until confirmed, and Cancel backs out', async () => {
    mount({ ...open, id: 'in', mine: false });
    fireEvent.click(screen.getByRole('button', { name: 'Review offer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Decline the trade from Trade Pal?',
    });
    expect(dialog.textContent).toContain(
      "Trade Pal will see it as declined. This can't be undone."
    );
    expect(declineTrade).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Decline the trade/ })).toBeNull()
    );
    expect(declineTrade).not.toHaveBeenCalled();

    // The review is still open behind it: backing out of the confirm is not
    // backing out of the offer.
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    const again = await screen.findByRole('dialog', { name: /Decline the trade/ });
    fireEvent.click(within(again).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(declineTrade).toHaveBeenCalledWith('in'));
    expect(declineTrade).toHaveBeenCalledTimes(1);
  });

  it('Withdraw does nothing until confirmed', async () => {
    mount({ ...open, id: 'out', mine: true });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Withdraw your offer to Trade Pal?',
    });
    expect(dialog.textContent).toContain(
      "Trade Pal can no longer accept it. This can't be undone."
    );
    expect(withdrawTrade).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(withdrawTrade).toHaveBeenCalledWith('out'));
  });
});
