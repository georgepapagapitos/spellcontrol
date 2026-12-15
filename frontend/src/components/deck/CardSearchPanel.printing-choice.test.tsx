// @vitest-environment happy-dom
/**
 * The add panel's printing choice. "+" stays the one-tap add; the row's
 * "Printing" disclosure opens the printings under the row and a pick adds
 * exactly that one:
 *   - Collection: the printings you OWN, each with its free count and where
 *     the rest are. A tile adds that printing and binds a free copy of it; a
 *     printing whose copies are all in other decks reads but does not add.
 *   - Scryfall: every printing (the shared PrintingPicker), and the add binds
 *     an owned copy only when it is that exact printing and finish.
 * The "+" on the Collection tab adds the printing the row shows when a real
 * copy of it is free; only when none is does it take the printing the deck
 * already runs (a 23rd Mountain joins the 22 already sleeved), and it says
 * which printing it added. A proxy never stands in for a free real card.
 */
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CardSearchPanel, type AddCardChoice } from './CardSearchPanel';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore, type Deck } from '../../store/decks';
import type { EnrichedCard } from '../../types';
import type { ScryfallCard } from '@/deck-builder/types';
import { useToastsStore } from '../../store/toasts';

vi.mock('@/lib/cards/card-thumbs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-thumbs')>()),
  useCardThumb: () => undefined,
}));

const sf = (id: string, set: string, cn: string, finishes = ['nonfoil']): ScryfallCard =>
  ({
    id,
    name: 'Mountain',
    set,
    set_name: set.toUpperCase(),
    collector_number: cn,
    finishes,
    type_line: 'Basic Land — Mountain',
    color_identity: [],
    legalities: { commander: 'legal' },
    prices: { usd: '0.10' },
  }) as unknown as ScryfallCard;

const PRINTINGS = [sf('m-fdn', 'fdn', '279'), sf('m-dmu', 'dmu', '269'), sf('m-sld', 'sld', '63')];

vi.mock('@/lib/api', () => ({
  useSetMap: () => ({}),
  getCardById: (id: string) => Promise.resolve(PRINTINGS.find((p) => p.id === id) ?? null),
  fetchPrintings: () => Promise.resolve(PRINTINGS),
}));
vi.mock('@/lib/discover/aggregates-client', () => ({
  getCommanderStats: () => Promise.resolve(null),
}));
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  searchCards: () => Promise.resolve({ data: [PRINTINGS[0]] }),
  getCardByNameResilient: () => Promise.resolve(PRINTINGS[0]),
  getCardsByRefs: () => Promise.resolve({ cards: [] }),
}));

const copy = (
  copyId: string,
  scryfallId: string,
  setCode: string,
  cn: string,
  finish = 'nonfoil',
  proxy = false
) =>
  ({
    proxy,
    id: copyId,
    copyId,
    scryfallId,
    name: 'Mountain',
    setCode,
    setName: setCode,
    collectorNumber: cn,
    finish,
    foil: finish !== 'nonfoil',
    quantity: 1,
    colorIdentity: [],
    typeLine: 'Basic Land — Mountain',
    legalities: { commander: 'legal' },
  }) as unknown as EnrichedCard;

function deck(id: string, name: string, cards: Array<[string, string, string | null]>): Deck {
  return {
    id,
    name,
    color: '#000',
    cards: cards.map(([slotId, printingId, copyId]) => ({
      slotId,
      card: PRINTINGS.find((p) => p.id === printingId)!,
      allocatedCopyId: copyId,
    })),
    sideboard: [],
    considering: [],
  } as unknown as Deck;
}

function renderPanel(
  onAdd: (c: AddCardChoice) => void,
  tab: 'Collection' | 'Scryfall',
  atCopyLimit: (name: string) => boolean = () => false
) {
  render(
    <CardSearchPanel
      deckId="d1"
      commanderColorIdentity={['R']}
      existingCardCounts={new Map([['Mountain', 1]])}
      atCopyLimit={atCopyLimit}
      onAdd={onAdd}
      onClose={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(tab) }));
}

beforeEach(() => {
  localStorage.clear();
  useToastsStore.setState({ toasts: [] });
  useCollectionStore.setState({
    cards: [
      copy('c-fdn-1', 'm-fdn', 'FDN', '279'),
      copy('c-fdn-2', 'm-fdn', 'FDN', '279'),
      copy('c-dmu-1', 'm-dmu', 'DMU', '269'),
      copy('c-dmu-2', 'm-dmu', 'DMU', '269'),
      copy('c-sld-1', 'm-sld', 'SLD', '63', 'foil'),
    ],
  });
  useDecksStore.setState({
    decks: [
      // This deck already runs a DMU Mountain bound to c-dmu-1.
      deck('d1', 'Burn', [['s1', 'm-dmu', 'c-dmu-1']]),
      // Another deck holds the only Secret Lair foil.
      deck('d2', 'Big Red', [['s9', 'm-sld', 'c-sld-1']]),
    ],
  });
});
afterEach(cleanup);

describe('Collection tab', () => {
  const plus = async () => {
    const onAdd: Mock<(c: AddCardChoice) => void> = vi.fn();
    renderPanel(onAdd, 'Collection');
    fireEvent.click(await screen.findByRole('button', { name: 'Add another Mountain' }));
    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    return onAdd.mock.calls[0][0] as AddCardChoice;
  };

  it('"+" adds the printing the row shows when a real copy of it is free', async () => {
    // The row shows the first copy's printing: FDN, which has free copies.
    const choice = await plus();
    expect(choice.card.id).toBe('m-fdn');
    expect(['c-fdn-1', 'c-fdn-2']).toContain(choice.allocatedCopyId);
  });

  it('"+" on a row showing a special printing adds that printing, not the deck\'s', async () => {
    // A set filter (or the collection order) puts the Secret Lair foil on the
    // row; the deck runs DMU. The row's art is what gets added.
    useCollectionStore.setState({
      cards: [
        copy('c-sld-2', 'm-sld', 'SLD', '63', 'foil'),
        ...useCollectionStore.getState().cards,
      ],
    });
    const choice = await plus();
    expect(choice.card.id).toBe('m-sld');
    expect(choice.allocatedCopyId).toBe('c-sld-2');
  });

  it('"+" falls back to the deck\'s printing only when the row\'s has no free copy, and says so', async () => {
    useDecksStore.setState({
      decks: [
        deck('d1', 'Burn', [['s1', 'm-dmu', 'c-dmu-1']]),
        deck('d2', 'Big Red', [
          ['s8', 'm-fdn', 'c-fdn-1'],
          ['s7', 'm-fdn', 'c-fdn-2'],
          ['s9', 'm-sld', 'c-sld-1'],
        ]),
      ],
    });
    const choice = await plus();
    expect(choice.card.id).toBe('m-dmu');
    expect(choice.allocatedCopyId).toBe('c-dmu-2');
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toContain(
      'Added Mountain as DMU #269, the printing you have a free copy of.'
    );
  });

  it('"+" never binds a free proxy over a free real copy', async () => {
    // FDN (the row) has nothing free; the deck's DMU has only a proxy free;
    // a real SLD copy is free. The real card wins.
    useCollectionStore.setState({
      cards: [
        copy('c-fdn-1', 'm-fdn', 'FDN', '279'),
        copy('c-dmu-1', 'm-dmu', 'DMU', '269'),
        copy('c-dmu-2', 'm-dmu', 'DMU', '269', 'nonfoil', true),
        copy('c-sld-2', 'm-sld', 'SLD', '63'),
      ],
    });
    useDecksStore.setState({
      decks: [
        deck('d1', 'Burn', [['s1', 'm-dmu', 'c-dmu-1']]),
        deck('d2', 'Big Red', [['s8', 'm-fdn', 'c-fdn-1']]),
      ],
    });
    const choice = await plus();
    expect(choice.allocatedCopyId).toBe('c-sld-2');
    expect(choice.card.id).toBe('m-sld');
  });

  it('counts a free proxy apart from the free real copies', async () => {
    useCollectionStore.setState({
      cards: [
        copy('c-fdn-1', 'm-fdn', 'FDN', '279'),
        copy('c-fdn-2', 'm-fdn', 'FDN', '279', 'nonfoil', true),
        copy('c-dmu-1', 'm-dmu', 'DMU', '269'),
      ],
    });
    renderPanel(vi.fn(), 'Collection');
    fireEvent.click(await screen.findByRole('button', { name: 'Printing for Mountain' }));
    expect(
      screen.getByRole('button', { name: /^Add Mountain, FDN #279/ }).getAttribute('aria-label')
    ).toBe('Add Mountain, FDN #279. 1 free · 1 free proxy');
  });

  it('lists the owned printings with free counts and where the rest are', async () => {
    renderPanel(vi.fn(), 'Collection');
    const toggle = await screen.findByRole('button', { name: 'Printing for Mountain' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: 'Add from your printings' });
    const tiles = within(list).getAllByRole('button');
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual([
      'Add Mountain, DMU #269. 1 free · 1 in this deck',
      'Add Mountain, FDN #279. 2 free',
      'Add Mountain, SLD #63, Foil. 1 in Big Red',
    ]);
    // Every copy of the foil is in another deck: listed, not addable here,
    // and still focusable so its reason can be read.
    expect(tiles[2].getAttribute('aria-disabled')).toBe('true');
    expect((tiles[2] as HTMLButtonElement).disabled).toBe(false);
    expect(tiles[1].getAttribute('aria-disabled')).toBeNull();
  });

  it('a printing with no free copy reads but does not add', async () => {
    const onAdd = vi.fn();
    renderPanel(onAdd, 'Collection');
    fireEvent.click(await screen.findByRole('button', { name: 'Printing for Mountain' }));
    const sld = screen.getByRole('button', { name: /^Add Mountain, SLD #63/ });
    sld.focus();
    expect(document.activeElement).toBe(sld);
    fireEvent.click(sld);
    await new Promise((r) => setTimeout(r, 20));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('a pick that reaches the copy limit keeps the choice open, every tile unavailable', async () => {
    let atLimit = false;
    const onAdd = vi.fn(() => {
      atLimit = true;
    });
    renderPanel(onAdd, 'Collection', () => atLimit);
    const toggle = await screen.findByRole('button', { name: 'Printing for Mountain' });
    fireEvent.click(toggle);
    const fdn = screen.getByRole('button', { name: /^Add Mountain, FDN #279/ });
    fdn.focus();
    fireEvent.click(fdn);
    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    await screen.findByText('Mountain is at its copy limit for this deck.');
    // The way out stays put, and focus is not dropped to the page.
    expect(screen.getByRole('button', { name: 'Printing for Mountain' }).isConnected).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /^Add Mountain, FDN #279/ })
    );
    for (const tile of within(screen.getByRole('list', { name: /copy limit/ })).getAllByRole(
      'button'
    ))
      expect(tile.getAttribute('aria-disabled')).toBe('true');
  });

  it('a picked printing adds that printing with a free copy of it bound', async () => {
    const onAdd = vi.fn();
    renderPanel(onAdd, 'Collection');
    fireEvent.click(await screen.findByRole('button', { name: 'Printing for Mountain' }));
    fireEvent.click(screen.getByRole('button', { name: /^Add Mountain, FDN #279/ }));
    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    const choice = onAdd.mock.calls[0][0] as AddCardChoice;
    expect(choice.card.id).toBe('m-fdn');
    expect(['c-fdn-1', 'c-fdn-2']).toContain(choice.allocatedCopyId);
  });

  it('hides the toggle when only one printing is owned', async () => {
    useCollectionStore.setState({ cards: [copy('c-fdn-1', 'm-fdn', 'FDN', '279')] });
    renderPanel(vi.fn(), 'Collection');
    await screen.findByRole('button', { name: 'Add another Mountain' });
    expect(screen.queryByRole('button', { name: 'Printing for Mountain' })).toBeNull();
  });
});

describe('Scryfall tab', () => {
  it('a picked printing is added as that printing, bound only to an exact owned copy', async () => {
    const onAdd = vi.fn();
    renderPanel(onAdd, 'Scryfall');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search Scryfall' }), {
      target: { value: 'mountain' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Printing for Mountain' }));
    // The Secret Lair copy is in another deck: the add lists it, unbound.
    fireEvent.click(await screen.findByRole('option', { name: /SLD #63/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Add SLD #63/ }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0].card.id).toBe('m-sld');
    expect(onAdd.mock.calls[0][0].allocatedCopyId).toBeNull();
    // A free FDN copy exists: picking FDN binds it.
    fireEvent.click(screen.getByRole('option', { name: /FDN #279/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Add FDN #279/ }));
    expect(onAdd.mock.calls[1][0].card.id).toBe('m-fdn');
    expect(['c-fdn-1', 'c-fdn-2']).toContain(onAdd.mock.calls[1][0].allocatedCopyId);
  });
});
