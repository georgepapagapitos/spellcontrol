// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
/**
 * "Add to deck" from the collection, end to end through the real decks
 * store: the row menu offers it, the add claims the exact copy the row
 * holds, a copy another deck holds moves only through the prompt, a
 * singleton deck that runs the card already says so, and a bulk add reports
 * what it left out and why.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import { useCollectionStore } from '@/store/collection';
import { useToastsStore } from '@/store/toasts';

vi.mock('@/lib/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sync')>()),
  persistDecksState: vi.fn().mockResolvedValue(undefined),
}));

// Printings resolve from the fixtures' ids (`sf-<name>`), never the network.
const sf = (name: string, extra: Partial<ScryfallCard> = {}) =>
  ({ id: `sf-${name}`, name, ...extra }) as ScryfallCard;
// `scry.down` makes every card lookup fail, for the Retry path.
const scry = vi.hoisted(() => ({ down: false }));
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCardsByIds: async (ids: string[]) => {
    if (scry.down) throw new Error('offline');
    return new Map(ids.map((id) => [id, { id, name: id.slice(3) } as ScryfallCard]));
  },
  getOwnedPrinting: async (id: string, name: string) => {
    if (scry.down) throw new Error('offline');
    return { id, name } as ScryfallCard;
  },
}));

import { AddToDeckSheet } from './AddToDeckSheet';
import { CardRowMenu } from './CardRowMenu';

function copy(o: Partial<EnrichedCard> & { copyId: string; name: string }): EnrichedCard {
  return {
    setCode: 'm21',
    setName: 'Core Set 2021',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: `sf-${o.name}`,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    ...o,
  } as EnrichedCard;
}

function deck(
  id: string,
  name: string,
  o: Partial<Deck> & { main?: Array<[string, string | null]> } = {}
): Deck {
  const { main = [], ...rest } = o;
  return {
    id,
    name,
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: main.map(([n, copyId], i) => ({
      slotId: `${id}-${i}`,
      card: sf(n),
      allocatedCopyId: copyId,
    })),
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
    ...rest,
  } as Deck;
}

const deckById = (id: string) => useDecksStore.getState().decks.find((d) => d.id === id)!;
const toast = () => useToastsStore.getState().toasts.at(-1);
const row = (deckName: string, cardName = 'Lightning Bolt') =>
  screen.getByRole('button', { name: `Add ${cardName} to ${deckName}` });

function seed(decks: Deck[], cards: EnrichedCard[]) {
  useDecksStore.setState({ decks, hydrated: true });
  useCollectionStore.setState({ cards });
}

function renderSingle(cards: EnrichedCard[], preferredCopyId = cards[0].copyId) {
  return render(
    <MemoryRouter>
      <AddToDeckSheet
        mode="single"
        copies={cards}
        preferredCopyId={preferredCopyId}
        showQuantity
        onClose={() => {}}
      />
    </MemoryRouter>
  );
}

afterEach(cleanup);

beforeEach(() => {
  scry.down = false;
  useDecksStore.setState({ decks: [], hydrated: true });
  useCubeStore.setState({ saved: [] });
  useCollectionStore.setState({ cards: [] });
  useToastsStore.getState().clear();
});

describe('CardRowMenu', () => {
  it('offers "Add to deck…" and opens the deck picker on this printing', () => {
    const bolt = copy({ copyId: 'a', name: 'Lightning Bolt' });
    seed([deck('g', 'Grixis')], [bolt]);
    render(
      <MemoryRouter>
        <CardRowMenu card={bolt} onEditCard={() => {}} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Card actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to deck…' }));
    const sheet = screen.getByRole('dialog', { name: 'Add to deck' });
    expect(within(sheet).getByText('Core Set 2021')).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Add Lightning Bolt to Grixis' })
    ).toBeTruthy();
  });
});

describe('CardRowMenu, a grouped row', () => {
  it('binds the real copy when the stack it shows is represented by a proxy', async () => {
    const proxy = copy({ copyId: 'proxy', name: 'Lightning Bolt', proxy: true, purchasePrice: 0 });
    const real = copy({ copyId: 'real', name: 'Lightning Bolt', purchasePrice: 3 });
    seed([deck('g', 'Grixis')], [proxy, real]);
    render(
      <MemoryRouter>
        <CardRowMenu card={proxy} groupedRow onEditCard={() => {}} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Card actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to deck…' }));
    fireEvent.click(row('Grixis'));
    await waitFor(() => expect(deckById('g').cards).toHaveLength(1));
    expect(deckById('g').cards[0].allocatedCopyId).toBe('real');
  });
});

describe('AddToDeckSheet, one row', () => {
  it('adds the exact copy to the mainboard, with an Undo that takes it back', async () => {
    const a = copy({ copyId: 'a', name: 'Lightning Bolt', purchasePrice: 1 });
    const b = copy({ copyId: 'b', name: 'Lightning Bolt', purchasePrice: 9 });
    seed([deck('g', 'Grixis')], [a, b]);
    // The row the player opened holds copy b; the cheaper a must not win.
    renderSingle([a, b], 'b');
    fireEvent.click(row('Grixis'));
    await waitFor(() => expect(deckById('g').cards).toHaveLength(1));
    expect(deckById('g').cards[0]).toMatchObject({
      allocatedCopyId: 'b',
      card: { id: 'sf-Lightning Bolt' },
    });
    expect(toast()).toMatchObject({
      message: 'Added Lightning Bolt to Grixis',
      tone: 'success',
      actionLabel: 'Undo',
    });
    act(() => toast()!.onAction!());
    expect(deckById('g').cards).toEqual([]);
  });

  it('adds to the zone picked above the list, and the copies count', async () => {
    const cs = [1, 2, 3].map((i) => copy({ copyId: `c${i}`, name: 'Lightning Bolt' }));
    // A 60-card format: a Commander sideboard keeps the singleton limit.
    seed([deck('g', 'Grixis', { format: 'modern' })], cs);
    renderSingle(cs);
    fireEvent.click(screen.getByRole('radio', { name: 'Sideboard' }));
    const stepper = screen.getByRole('group', { name: 'Copies' });
    const fewer = within(stepper).getByRole('button', { name: 'Fewer copies' });
    expect((fewer as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(stepper).getByRole('button', { name: 'More copies' }));
    fireEvent.click(within(stepper).getByRole('button', { name: 'More copies' }));
    expect(
      (within(stepper).getByRole('button', { name: 'More copies' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(fewer);
    expect(screen.getByText('2 of 3')).toBeTruthy();
    fireEvent.click(row('Grixis'));
    await waitFor(() => expect(deckById('g').sideboard).toHaveLength(2));
    expect(deckById('g').cards).toEqual([]);
    expect(toast()!.message).toBe("Added 2 copies of Lightning Bolt to Grixis's sideboard");
  });

  it('asks before moving a copy another deck holds, and Cancel moves nothing', async () => {
    const held = copy({ copyId: 'held', name: 'Lightning Bolt' });
    seed(
      [deck('g', 'Grixis'), deck('r', 'Mono Red', { main: [['Lightning Bolt', 'held']] })],
      [held]
    );
    renderSingle([held]);
    fireEvent.click(row('Grixis'));
    const prompt = screen.getByRole('dialog', { name: 'Move your Lightning Bolt to Grixis?' });
    expect(
      within(prompt).getByText(
        'Your Core Set 2021 copy is in Mono Red, which will be left short a copy.'
      )
    ).toBeTruthy();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));
    expect(deckById('g').cards).toEqual([]);
    expect(deckById('r').cards[0].allocatedCopyId).toBe('held');
  });

  it('moves the held copy on "Move it", leaving the donor listed without it', async () => {
    const held = copy({ copyId: 'held', name: 'Lightning Bolt' });
    seed(
      [deck('g', 'Grixis'), deck('r', 'Mono Red', { main: [['Lightning Bolt', 'held']] })],
      [held]
    );
    renderSingle([held]);
    fireEvent.click(row('Grixis'));
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    await waitFor(() => expect(deckById('g').cards).toHaveLength(1));
    expect(deckById('g').cards[0].allocatedCopyId).toBe('held');
    expect(deckById('r').cards).toHaveLength(1);
    expect(deckById('r').cards[0].allocatedCopyId).toBeNull();
    expect(toast()!.message).toBe('Moved Lightning Bolt to Grixis');
    // One Undo restores both decks.
    act(() => toast()!.onAction!());
    expect(deckById('g').cards).toEqual([]);
    expect(deckById('r').cards[0].allocatedCopyId).toBe('held');
  });

  it('asks on Retry when the copy became held elsewhere since the first try', async () => {
    const bolt = copy({ copyId: 'bolt', name: 'Lightning Bolt' });
    seed([deck('g', 'Grixis')], [bolt]);
    scry.down = true;
    renderSingle([bolt]);
    fireEvent.click(row('Grixis'));
    await screen.findByRole('button', { name: 'Retry' });
    // Another device puts the copy in a deck before the player retries.
    await act(async () =>
      useDecksStore.setState((s) => ({
        decks: [...s.decks, deck('r', 'Mono Red', { main: [['Lightning Bolt', 'bolt']] })],
      }))
    );
    scry.down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('heading', { name: 'Move your Lightning Bolt to Grixis?' })
    ).toBeTruthy();
    expect(deckById('g').cards).toEqual([]);
    expect(deckById('r').cards[0].allocatedCopyId).toBe('bolt');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
  });

  it('asks again on "Move" when another copy became held while the prompt was up', async () => {
    const a = copy({ copyId: 'a', name: 'Lightning Bolt' });
    const b = copy({ copyId: 'b', name: 'Lightning Bolt' });
    seed(
      [
        deck('g', 'Grixis', { format: 'modern' }),
        deck('r', 'Mono Red', { format: 'modern', main: [['Lightning Bolt', 'a']] }),
      ],
      [a, b]
    );
    renderSingle([a, b], 'a');
    fireEvent.click(screen.getByRole('button', { name: 'More copies' }));
    fireEvent.click(row('Grixis'));
    await screen.findByRole('heading', { name: 'Move your Lightning Bolt to Grixis?' });
    await act(async () =>
      useDecksStore.setState((s) => ({
        decks: [
          ...s.decks,
          deck('x', 'Burn', { format: 'modern', main: [['Lightning Bolt', 'b']] }),
        ],
      }))
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    expect(await screen.findByRole('heading', { name: 'Move 2 copies to Grixis?' })).toBeTruthy();
    expect(deckById('g').cards).toEqual([]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
  });

  it('says a singleton deck already runs the card instead of adding a duplicate', async () => {
    const ring = copy({ copyId: 'ring', name: 'Sol Ring' });
    seed([deck('c', 'Atraxa', { main: [['Sol Ring', null]] })], [ring]);
    renderSingle([ring]);
    const target = row('Atraxa', 'Sol Ring');
    expect(target.getAttribute('aria-disabled')).toBe('true');
    expect(within(target).getByText('Already in this deck')).toBeTruthy();
    fireEvent.click(target);
    await act(async () => {});
    expect(deckById('c').cards).toHaveLength(1);
    expect(toast()).toBeUndefined();
  });

  it('shows the format and color hints without hiding the deck', () => {
    const ring = copy({
      copyId: 'ring',
      name: 'Sol Ring',
      legalities: { paupercommander: 'not_legal' },
      colorIdentity: [],
    });
    const bolt = copy({ copyId: 'bolt', name: 'Lightning Bolt', colorIdentity: ['R'] });
    seed(
      [
        deck('p', 'Pauper Pile', { format: 'paupercommander' }),
        deck('g', 'Omnath', { commander: sf('Omnath', { color_identity: ['G'] }) }),
      ],
      [ring, bolt]
    );
    const { unmount } = renderSingle([ring]);
    expect(
      within(row('Pauper Pile', 'Sol Ring')).getByText('Not legal in Pauper Commander')
    ).toBeTruthy();
    unmount();
    renderSingle([bolt]);
    expect(within(row('Omnath')).getByText("Outside the commander's colors")).toBeTruthy();
  });

  it('offers to start a deck when there are none', () => {
    const bolt = copy({ copyId: 'a', name: 'Lightning Bolt' });
    seed([], [bolt]);
    renderSingle([bolt]);
    expect(screen.getByText('No decks yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a deck' })).toBeTruthy();
  });
});

describe('AddToDeckSheet, a selection', () => {
  it('tells a second printing apart from a card the deck already ran', async () => {
    const a = copy({ copyId: 'a', name: 'Sol Ring', setCode: 'c21', scryfallId: 'sf-Sol Ring' });
    const b = copy({ copyId: 'b', name: 'Sol Ring', setCode: 'cmr', scryfallId: 'sf-Sol Ring' });
    seed([deck('g', 'Grixis')], [a, b]);
    render(
      <MemoryRouter>
        <AddToDeckSheet mode="bulk" copies={[a, b]} onClose={() => {}} />
      </MemoryRouter>
    );
    const target = screen.getByRole('button', { name: 'Add 2 cards to Grixis' });
    expect(within(target).getByText('1 duplicate left out')).toBeTruthy();
    fireEvent.click(target);
    await waitFor(() => expect(deckById('g').cards).toHaveLength(1));
    const result = screen.getByRole('dialog', { name: 'Add to deck' });
    expect(
      within(result)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    ).toEqual(['Sol RingAnother printing was added']);
  });

  it('adds every selected copy and lists what it skipped, with the reason', async () => {
    const bolt = copy({ copyId: 'bolt', name: 'Lightning Bolt' });
    const ring = copy({ copyId: 'ring', name: 'Sol Ring' });
    const signet = copy({ copyId: 'signet', name: 'Arcane Signet' });
    const held = copy({ copyId: 'held', name: 'Counterspell' });
    seed(
      [
        deck('g', 'Grixis', { main: [['Sol Ring', null]] }),
        deck('u', 'Mono Blue', { main: [['Counterspell', 'held']] }),
      ],
      [bolt, ring, signet, held]
    );
    const onAdded = vi.fn();
    render(
      <MemoryRouter>
        <AddToDeckSheet
          mode="bulk"
          copies={[bolt, ring, signet, held]}
          onAdded={onAdded}
          onClose={() => {}}
        />
      </MemoryRouter>
    );
    const target = screen.getByRole('button', { name: 'Add 4 cards to Grixis' });
    expect(within(target).getByText('1 already here')).toBeTruthy();
    fireEvent.click(target);
    // Counterspell is in Mono Blue: the prompt asks, and the player keeps it there.
    fireEvent.click(screen.getByRole('button', { name: 'Add without moving' }));
    await waitFor(() => expect(deckById('g').cards).toHaveLength(3));
    expect(deckById('g').cards.map((c) => c.allocatedCopyId)).toEqual([null, 'bolt', 'signet']);
    expect(deckById('u').cards[0].allocatedCopyId).toBe('held');
    expect(onAdded).toHaveBeenCalledOnce();
    expect(toast()!.message).toBe('Added 2 cards to Grixis');

    const result = screen.getByRole('dialog', { name: 'Add to deck' });
    expect(within(result).getByText('Added 2 cards to Grixis')).toBeTruthy();
    expect(within(result).getByText('Skipped 2 cards')).toBeTruthy();
    const rows = within(result)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(rows).toEqual(['Sol RingAlready in this deck', 'CounterspellKept in Mono Blue']);
    expect(within(result).getByRole('button', { name: 'Open deck' })).toBeTruthy();
  });
});
