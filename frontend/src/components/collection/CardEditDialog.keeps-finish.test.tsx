// @vitest-environment happy-dom
/**
 * An edit never changes a field the person didn't change (E1209 follow-up: a
 * quantity edit rewrote a foil stack as non-foil whenever Scryfall didn't list
 * the copy's finish for its printing). Drives the real dialog into the real
 * applier, the path the collection table and both binder views share.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, renderHook, act, screen } from '@testing-library/react';
import { CardEditDialog } from './CardEditDialog';
import { useCollectionRowActions } from './card-list-table-actions';
import {
  buildEditedCards,
  printingStubFromEnriched,
  stackCopies,
  stackDetailMix,
  type PrintingSelection,
} from '@/lib/collection/edit-card';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard, Finish } from '@/types/index';

const fetchPrintingsMock = vi.fn();
vi.mock('@/lib/api', () => ({
  fetchPrintings: () => fetchPrintingsMock(),
  getSetMap: () => Promise.resolve({}),
}));

const FINISHES: Finish[] = ['nonfoil', 'foil', 'etched'];

const printing = (finishes: string[] | undefined, over: Partial<ScryfallCard> = {}) =>
  ({
    id: 'sf-a',
    oracle_id: 'oracle-stp',
    name: 'Swords to Plowshares',
    set: 'tdc',
    set_name: 'Tarkir Commander',
    collector_number: '134',
    rarity: 'uncommon',
    finishes,
    prices: { usd: '1.50' },
    ...over,
  }) as unknown as ScryfallCard;

const copy = (finish: Finish, over: Partial<EnrichedCard> = {}): EnrichedCard => ({
  copyId: 'c1',
  scryfallId: 'sf-a',
  oracleId: 'oracle-stp',
  name: 'Swords to Plowshares',
  setCode: 'TDC',
  setName: 'Tarkir Commander',
  collectorNumber: '134',
  rarity: 'uncommon',
  finish,
  foil: finish !== 'nonfoil',
  purchasePrice: 1.5,
  sourceCategory: '',
  sourceFormat: 'manabox',
  ...over,
});

/** The wiring every collection/binder caller uses. */
function edit(all: EnrichedCard[], onSelection: (next: EnrichedCard[]) => void, single = false) {
  const card = all[0];
  const save = (selection: PrintingSelection) =>
    onSelection(buildEditedCards(card, selection, all, single ? card.copyId : undefined));
  render(
    <CardEditDialog
      cardName={card.name}
      currentScryfallId={card.scryfallId}
      currentFinish={card.finish}
      fallbackCard={printingStubFromEnriched(card)}
      quantity={single ? undefined : stackCopies(all, card).length}
      singleCopy={single}
      details={{
        condition: card.condition,
        language: card.language,
        notes: card.notes,
        altered: card.altered,
        proxy: card.proxy,
        misprint: card.misprint,
        acquiredPrice: card.acquiredPrice,
        priceOverride: card.priceOverride,
      }}
      mixedDetails={single ? undefined : stackDetailMix(stackCopies(all, card))}
      onConfirm={save}
      onCancel={vi.fn()}
    />
  );
}

async function addOneAndSave() {
  await screen.findByRole('button', { name: 'Increase quantity' });
  fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

beforeEach(() => fetchPrintingsMock.mockReset());
afterEach(cleanup);

describe('a quantity edit keeps the stack’s finish', () => {
  const listings: [string, (own: Finish) => string[] | undefined][] = [
    ['only another finish', (own) => [own === 'nonfoil' ? 'foil' : 'nonfoil']],
    ['several finishes', () => FINISHES],
    ['no finish list', () => undefined],
    ['an empty finish list', () => []],
  ];
  const cases = FINISHES.flatMap((f) => listings.map(([n, l]) => [f, n, l(f)] as const));

  it.each(cases)('%s copies, printing lists %s', async (finish, _n, listed) => {
    fetchPrintingsMock.mockResolvedValue([printing(listed)]);
    const done = vi.fn();
    edit([copy(finish), copy(finish, { copyId: 'c2' })], done);
    await addOneAndSave();
    const next: EnrichedCard[] = done.mock.calls[0][0];
    expect(next.map((c) => [c.finish, c.foil])).toEqual(
      Array(3).fill([finish, finish !== 'nonfoil'])
    );
  });

  it.each(FINISHES)('%s copies when the printings lookup fails', async (finish) => {
    // The backend answers [] when Scryfall is unreachable.
    fetchPrintingsMock.mockResolvedValue([]);
    const done = vi.fn();
    // The row's own list omits the copy's finish, as the stub would pass it on.
    const listed = [finish === 'nonfoil' ? 'foil' : 'nonfoil'];
    edit([copy(finish, { finishes: listed }), copy(finish, { copyId: 'c2' })], done);
    await addOneAndSave();
    expect(done.mock.calls[0][0].map((c: EnrichedCard) => c.finish)).toEqual(Array(3).fill(finish));
  });

  it('shows the copy’s own finish as selected, beside the listed one', async () => {
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil'])]);
    edit([copy('foil')], vi.fn());
    const foil = await screen.findByRole<HTMLInputElement>('radio', { name: 'Foil' });
    expect(foil.checked).toBe(true);
    expect(screen.getByRole('radio', { name: 'Non-foil, $1.50' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('still lets the person choose a listed finish', async () => {
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil'])]);
    const done = vi.fn();
    edit([copy('foil'), copy('foil', { copyId: 'c2' })], done);
    fireEvent.click(await screen.findByRole('radio', { name: 'Non-foil, $1.50' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(done.mock.calls[0][0].map((c: EnrichedCard) => c.finish)).toEqual([
      'nonfoil',
      'nonfoil',
    ]);
  });
});

describe('changing the printing', () => {
  const other = (finishes: string[]) =>
    printing(finishes, { id: 'sf-b', set: 'sld', collector_number: '9' });
  const pick = async (num: string) =>
    fireEvent.click((await screen.findByText(num)).closest('button')!);

  it('says when the new printing can’t keep the finish', async () => {
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil', 'foil']), other(['nonfoil'])]);
    const done = vi.fn();
    edit([copy('foil')], done);
    await pick('#9');
    expect(screen.getByRole('status').textContent).toBe('Not printed in foil. Saves as non-foil.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(done.mock.calls[0][0][0]).toMatchObject({ scryfallId: 'sf-b', finish: 'nonfoil' });
  });

  it('gives the finish back on returning to the current printing', async () => {
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil']), other(['nonfoil'])]);
    edit([copy('foil')], vi.fn());
    await pick('#9');
    await pick('#134');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Foil' }).checked).toBe(true);
    // The live region stays mounted; it just says nothing.
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('an untouched field survives the edit', () => {
  it('keeps each copy’s own condition, language, notes, flags, prices and tags', async () => {
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil', 'foil'])]);
    const done = vi.fn();
    const kept = {
      condition: 'lp',
      language: 'ja',
      notes: 'signed',
      acquiredPrice: 3,
      // Recorded in the currency the display isn't set to.
      acquiredCurrency: 'EUR',
      priceOverride: 40,
      priceOverrideCurrency: 'USD',
      purchasePrice: 40,
      tags: ['removal'],
    } as Partial<EnrichedCard>;
    // The flags disagree across the stack, and no "Mixed" state covers them.
    edit(
      [
        copy('foil', { ...kept, proxy: true, altered: true }),
        copy('foil', { ...kept, copyId: 'c2', misprint: true }),
      ],
      done
    );
    await addOneAndSave();
    const [a, b] = done.mock.calls[0][0] as EnrichedCard[];
    expect(a).toMatchObject({ ...kept, proxy: true, altered: true });
    expect(a.misprint).toBeFalsy();
    expect(b).toMatchObject({ ...kept, misprint: true });
    expect(b.proxy).toBeFalsy();
    expect(b.altered).toBeFalsy();
  });
});

describe('the pre-filled quantity is the stack being resized', () => {
  const stacks = [
    copy('foil', { copyId: 'f1' }),
    copy('foil', { copyId: 'f2' }),
    copy('etched', { copyId: 'e1' }),
  ];

  it.each([
    ['foil and etched of one printing', stacks],
    ['a filtered table showing one copy', stacks.slice(0, 1)],
  ])('%s', (_n, visible) => {
    const { result } = renderHook(() =>
      useCollectionRowActions({
        cards: visible,
        allCards: stacks,
        allocations: new Map(),
        groupPrintings: true,
        selectedRowKeys: new Set(),
        clearSelection: vi.fn(),
      })
    );
    act(() => result.current.openEdit(stacks[0], false));
    expect(result.current.editingQty).toBe(2);
  });

  it('no caller counts a stack by the foil flag', () => {
    const sources = import.meta.glob('../{binder,collection}/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    const offenders = Object.entries(sources)
      .filter(([path, s]) => !path.includes('.test.') && /\.foil === editingCard\.foil/.test(s))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});

describe('the "Not printed in" line under "Owned only"', () => {
  it('stays away from a printing made in that finish but owned in another', async () => {
    const other = printing(['nonfoil', 'foil'], { id: 'sf-b', set: 'sld', collector_number: '9' });
    fetchPrintingsMock.mockResolvedValue([printing(['nonfoil', 'foil']), other]);
    render(
      <CardEditDialog
        cardName="Swords to Plowshares"
        currentScryfallId="sf-a"
        currentFinish="foil"
        resolveAvailability={(p) => (p.id === 'sf-b' ? 'owned' : 'unowned')}
        resolveOwnedFinishes={(p) => (p.id === 'sf-b' ? ['nonfoil'] : [])}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Owned only' }));
    fireEvent.click((await screen.findByText('#9')).closest('button')!);
    // The live region stays mounted; it just says nothing.
    expect(screen.getByRole('status').textContent).toBe('');
  });
});
