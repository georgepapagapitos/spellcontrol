// @vitest-environment happy-dom
/**
 * An expanded stack's printing rows. On a deck you can edit, each one opens
 * Edit printing on that printing ("from: printing", one copy by default) and
 * carries its own ⋮; on a read-only deck they only list.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import { DeckDisplay, type DeckDisplayCard } from './DeckDisplay';
import { useCurrencyStore } from '@/lib/collection/currency';

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));

const mountain = (id: string, set: string, setName: string, cn: string) =>
  ({
    id,
    oracle_id: 'o-mountain',
    name: 'Mountain',
    mana_cost: '',
    cmc: 0,
    type_line: 'Basic Land — Mountain',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set,
    set_name: setName,
    collector_number: cn,
    prices: { usd: '0.10' },
    legalities: {},
  }) as unknown as ScryfallCard;

const DMU = mountain('m-dmu', 'dmu', 'Dominaria United', '263');
const FDN = mountain('m-fdn', 'fdn', 'Foundations', '279');
const cards: DeckDisplayCard[] = [
  { slotId: 'a', card: DMU },
  { slotId: 'b', card: FDN },
  { slotId: 'c', card: FDN },
];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('mtg-decks-view-mode', 'list');
  useCurrencyStore.setState({ currency: 'USD' });
});

const renderDeck = (onEditCard?: (slotId: string, card: ScryfallCard, from?: 'printing') => void) =>
  render(
    <MemoryRouter>
      <DeckDisplay
        title="Test deck"
        commander={null}
        format="standard"
        cards={cards}
        onEditCard={onEditCard}
        onRemoveCard={onEditCard ? vi.fn() : undefined}
      />
    </MemoryRouter>
  );

const expand = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 printings of Mountain' }));

describe('stack printing rows', () => {
  it('open Edit printing on one printing, named with its set, number and count', () => {
    const onEditCard = vi.fn();
    renderDeck(onEditCard);
    expand();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change printing: Mountain, Foundations #279, 2 copies',
      })
    );
    expect(onEditCard).toHaveBeenCalledWith('b', FDN, 'printing');
    expect(
      screen.getByRole('button', { name: 'Actions for Mountain, Dominaria United #263, 1 copy' })
    ).toBeTruthy();
  });

  it('stay informational on a read-only deck', () => {
    renderDeck();
    expand();
    expect(screen.queryByRole('button', { name: /^Change printing:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Actions for Mountain,/ })).toBeNull();
  });
});
