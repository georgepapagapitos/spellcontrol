// @vitest-environment happy-dom
/**
 * E1225: what a euro viewer still saw wrong. Dollar signs on price headers and
 * the Edit card dialog, totals that left cards out without saying so, and a
 * missing price printed as 0.00.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSectionMeta } from '@spellcontrol/binder-routing';
import { materializeBinders } from '@/lib/binder/materialize';
import { useCurrencyStore } from '@/lib/collection/currency';
import { formatCardPrice } from '@/lib/collection/format-money';
import { deckUnpriced, ownDeckValue } from '@/lib/deck/deck-value';
import { BuyListDialog } from '@/components/deck/BuyListDialog';
import { CardEditDialog } from '@/components/collection/CardEditDialog';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';

const printing = (name: string, prices: Record<string, string>) =>
  ({
    id: `sf-${name}`,
    oracle_id: name,
    name,
    set: 'tst',
    set_name: 'Test',
    collector_number: '1',
    rarity: 'rare',
    finishes: ['nonfoil'],
    color_identity: [],
    prices,
  }) as unknown as ScryfallCard;

const priced = printing('Sol Ring', { eur: '2.50', usd: '3.00' });
const dollarsOnly = printing('Mox Amber', { usd: '30.00' });

vi.mock('@/lib/api', () => ({
  fetchPrintings: () => Promise.resolve([priced]),
  getSetMap: () => Promise.resolve({}),
}));

beforeEach(() => useCurrencyStore.setState({ currency: 'EUR' }));
afterEach(() => {
  cleanup();
  useCurrencyStore.setState({ currency: 'USD' });
});

const card = { copyId: 'a', name: 'Sol Ring', purchasePrice: 2 } as EnrichedCard;

describe('binder price headers', () => {
  it('name the currency the caller prices in, dollars for the server', () => {
    expect(getSectionMeta(card, 'price').label).toBe('$1 – $5');
    expect(getSectionMeta(card, 'price', { currency: 'EUR' }).label).toBe('€1 – €5');
  });

  it('are in euros on screen for a euro viewer', () => {
    const def = {
      id: 'b',
      name: 'Value',
      color: '#000',
      position: 0,
      filterGroups: [{ filter: {} }],
      sorts: [{ field: 'price' as const, dir: 'desc' as const }],
    };
    const cards = [{ ...card, scryfallId: 's', finish: 'nonfoil' as const, foil: false }];
    const { binders } = materializeBinders(cards, [def] as never, { search: '' });
    expect(binders[0].sections.map((s) => s.label)).toEqual(['€1 – €5']);
  });
});

describe('a total says what it leaves out', () => {
  const deck = {
    commander: null,
    partnerCommander: null,
    cards: [{ card: priced }, { card: dollarsOnly }],
  } as never;

  it('counts the cards a deck value has no price for', () => {
    expect(ownDeckValue(deck, new Set(), 'EUR')).toMatchObject({ value: 2.5, unpriced: 1 });
    expect(deckUnpriced(deck, 'USD')).toBe(0);
  });

  it('shows a dash and a count in the buy list', () => {
    render(
      <BuyListDialog
        tally={[
          { name: 'Sol Ring', count: 1, card: priced },
          { name: 'Mox Amber', count: 2, card: dollarsOnly },
        ]}
        currency="EUR"
        title="Deck"
        onClose={() => {}}
        onPickCard={() => {}}
      />
    );
    expect(document.body.textContent).toContain('3 cards missing · €2.50 · 2 without a price');
    expect(screen.getByRole('button', { name: 'Preview Mox Amber' }).textContent).toContain('—');
    expect(document.body.textContent).not.toContain('€0.00');
  });
});

describe('a missing price is a dash, not 0.00', () => {
  it('unless the card is a proxy', () => {
    expect(formatCardPrice(0, {})).toBe('—');
    expect(formatCardPrice(0, { proxy: true })).toBe('€0.00');
    expect(formatCardPrice(4, { priceCurrency: 'USD' })).toBe('$4.00');
  });
});

describe('the Edit card dialog', () => {
  it("shows a euro viewer the printing's euro figure", async () => {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-Sol Ring"
        currentFinish="nonfoil"
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect((await screen.findAllByText('€2.50')).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('€3.00');
  });
});
