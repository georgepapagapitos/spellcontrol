// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CardEditDialog } from './CardEditDialog';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Finish } from '@/types/index';
import type { ChangeOwnership } from '@/lib/coach/deck-change';

const fetchPrintingsMock = vi.fn();
vi.mock('@/lib/api', () => ({
  fetchPrintings: (name: string) => fetchPrintingsMock(name),
  getSetMap: () => Promise.resolve({}),
}));

function printing(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: 'sf-a',
    oracle_id: 'oracle-sol',
    name: 'Sol Ring',
    cmc: 1,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'uncommon',
    set: 'lea',
    set_name: 'Limited Edition Alpha',
    collector_number: '270',
    finishes: ['nonfoil', 'foil'],
    prices: { usd: '1.50', usd_foil: '9.00' },
    legalities: { commander: 'legal' },
    ...overrides,
  } as ScryfallCard;
}

const current = printing(); // sf-a — the deck slot's current printing (unowned)
const ownedFoil = printing({
  id: 'sf-b',
  set: 'neo',
  set_name: 'Kamigawa: Neon Dynasty',
  collector_number: '123',
});

/** The deck-editor wiring under test: sf-b is owned, but only in foil. */
const resolveAvailability = (p: ScryfallCard): ChangeOwnership =>
  p.id === 'sf-b' ? 'owned' : 'unowned';
const resolveOwnedFinishes = (p: ScryfallCard): Finish[] => (p.id === 'sf-b' ? ['foil'] : []);

function renderDialog(onConfirm = vi.fn()) {
  render(
    <CardEditDialog
      cardName="Sol Ring"
      currentScryfallId="sf-a"
      currentFinish="nonfoil"
      resolveAvailability={resolveAvailability}
      resolveOwnedFinishes={resolveOwnedFinishes}
      onConfirm={onConfirm}
      onCancel={vi.fn()}
    />
  );
  return onConfirm;
}

async function selectOwnedPrinting() {
  const row = (await screen.findByText('#123')).closest('button')!;
  fireEvent.click(row);
}

describe('CardEditDialog owned-finish awareness', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current, ownedFoil]);
  });

  it('marks owned finishes on the printing row and the finish buttons', async () => {
    renderDialog();
    await selectOwnedPrinting();
    // Row tag carries the sr-only ownership note…
    expect(screen.getByText(/\(owned\)/)).toBeTruthy();
    // …and the finish radio announces it.
    expect(screen.getByRole('radio', { name: 'Foil, $9.00 · You own this finish' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Non-foil, $1.50' })).toBeTruthy();
  });

  it('is a single-choice radio group, not aria-pressed chips', async () => {
    renderDialog();
    await selectOwnedPrinting();
    // SegmentedControl's <fieldset> takes the implicit "group" role — native
    // radios inside it are what make this a one-of choice, not aria-pressed.
    expect(screen.getByRole('group', { name: 'Finish' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Non-foil, $1.50' })).toBeTruthy();
  });

  it('defaults to an owned finish when an owned printing is selected', async () => {
    renderDialog();
    await selectOwnedPrinting();
    const foilBtn = screen.getByRole('radio', {
      name: 'Foil, $9.00 · You own this finish',
    }) as HTMLInputElement;
    expect(foilBtn.checked).toBe(true);
  });

  it('restricts the finish choice to owned finishes under "Owned only" and confirms it', async () => {
    const onConfirm = renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Owned only' }));
    await selectOwnedPrinting();
    // Only foil is owned → no finish toggle is offered at all.
    expect(screen.queryByRole('radio', { name: 'Non-foil, $1.50' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ finish: 'foil' }));
    expect(onConfirm.mock.calls[0][0].card.id).toBe('sf-b');
  });

  it('passes the explicitly chosen finish through onConfirm', async () => {
    const onConfirm = renderDialog();
    await selectOwnedPrinting();
    fireEvent.click(screen.getByRole('radio', { name: 'Non-foil, $1.50' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ finish: 'nonfoil' }))
    );
  });
});

describe('CardEditDialog with a finish the current printing lacks', () => {
  // A deck slot bound to a foil copy of another printing, whose own printing
  // is only made in non-foil: the finish is not a fact about this printing.
  const nonfoilOnly = printing({ finishes: ['nonfoil'] });
  const bothFinishes = printing({ id: 'sf-c', set: 'sld', collector_number: '2783' });

  function renderStale(onConfirm = vi.fn()) {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="foil"
        finishRecorded={false}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    return onConfirm;
  }

  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([nonfoilOnly, bothFinishes]);
  });

  it('opens on the printing’s own finish, priced, with nothing to save', async () => {
    renderStale();
    await screen.findByText('#2783');
    expect(document.querySelector('.card-edit-preview-price')?.textContent).toBe('$1.50');
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps non-foil when a printing with both finishes is picked', async () => {
    const onConfirm = renderStale();
    fireEvent.click((await screen.findByText('#2783')).closest('button')!);
    const nonfoil = screen.getByRole('radio', { name: 'Non-foil, $1.50' }) as HTMLInputElement;
    expect(nonfoil.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ finish: 'nonfoil' }));
  });
});

describe('CardEditDialog card flags (Altered/Proxy/Misprint)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  function renderFlagsDialog(onConfirm = vi.fn()) {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        details={{ condition: 'nm' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    return onConfirm;
  }

  it('renders each flag as its own switch row, independently toggleable', async () => {
    renderFlagsDialog();
    const altered = await screen.findByRole('switch', { name: 'Altered' });
    const proxy = screen.getByRole('switch', { name: 'Proxy' });
    const misprint = screen.getByRole('switch', { name: 'Misprint' });
    expect(altered.getAttribute('aria-checked')).toBe('false');
    expect(proxy.getAttribute('aria-checked')).toBe('false');
    expect(misprint.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(proxy);
    expect(proxy.getAttribute('aria-checked')).toBe('true');
    // Turning one on leaves its siblings off — these aren't a one-of choice.
    expect(altered.getAttribute('aria-checked')).toBe('false');
    expect(misprint.getAttribute('aria-checked')).toBe('false');
  });

  it('sends only the flags turned on', async () => {
    const onConfirm = renderFlagsDialog();
    fireEvent.click(await screen.findByRole('switch', { name: 'Misprint' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.misprint).toBe(true);
    expect(details.altered).toBeUndefined();
    expect(details.proxy).toBeUndefined();
  });
});

describe('CardEditDialog condition (ConditionControl, T153)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  it('shows all five grades at once, none of them a dropdown', async () => {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        details={{ condition: 'lp' }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await screen.findByText('#270');
    for (const name of ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played']) {
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    }
    expect(screen.getByRole('radio', { name: 'Damaged' })).toBeTruthy();
  });

  it('an unset condition reads as Near Mint but saving without touching it leaves the copy unset', async () => {
    const onConfirm = vi.fn();
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        details={{}}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const nm = await screen.findByRole('radio', { name: 'Near Mint' });
    expect((nm as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.condition).toBeUndefined();
  });

  it('picking a grade on an unset copy writes it', async () => {
    const onConfirm = vi.fn();
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        details={{}}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByRole('radio', { name: 'Lightly Played' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.condition).toBe('lp');
  });

  it('leaving an already-set condition untouched resends it (a sibling-field edit does not clear it)', async () => {
    const onConfirm = vi.fn();
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        details={{ condition: 'lp' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    await screen.findByRole('radio', { name: 'Lightly Played' });
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.condition).toBe('lp');
  });
});

describe('CardEditDialog mixed condition/language (E131)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  function renderMixedDialog(onConfirm = vi.fn()) {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={4}
        details={{ condition: 'nm', language: 'en' }}
        mixedDetails={{ condition: '3 NM, 1 HP' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    return onConfirm;
  }

  it('shows no grade selected for the non-uniform field, with a hint naming the split', async () => {
    renderMixedDialog();
    await screen.findByText('#270');
    expect(screen.getByText('Mixed: 3 NM, 1 HP. Pick one to set them all.')).toBeTruthy();
    for (const name of ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played']) {
      expect((screen.getByRole('radio', { name }) as HTMLInputElement).checked).toBe(false);
    }
  });

  it('bumping quantity alone leaves the mixed field untouched (no per-copy overwrite signaled)', async () => {
    const onConfirm = renderMixedDialog();
    await screen.findByText('Mixed: 3 NM, 1 HP. Pick one to set them all.');
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.conditionTouched).toBe(false);
    expect(details.condition).toBeUndefined();
  });

  it('explicitly picking a value for the mixed field marks it touched and sends the value', async () => {
    const onConfirm = renderMixedDialog();
    await screen.findByText('Mixed: 3 NM, 1 HP. Pick one to set them all.');
    fireEvent.click(screen.getByRole('radio', { name: 'Heavily Played' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ condition: 'hp', conditionTouched: true }),
      })
    );
  });
});

describe('CardEditDialog language (SelectMenu in a Field, T153)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  it('leaving language untouched never rewrites a stored value', async () => {
    const onConfirm = vi.fn();
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        details={{ condition: 'nm', language: 'en' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    await screen.findByText('#270');
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.language).toBe('en');
  });

  it('shows a Mixed placeholder for a disagreeing stack and leaves it alone until picked', async () => {
    const onConfirm = vi.fn();
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        details={{ condition: 'nm' }}
        mixedDetails={{ language: '1 EN, 1 JA' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    expect(await screen.findByText('Mixed (1 EN, 1 JA)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.languageTouched).toBe(false);
    expect(details.language).toBeUndefined();
  });
});

describe('CardEditDialog cost basis (E203)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  function renderPaidDialog(
    props: Partial<React.ComponentProps<typeof CardEditDialog>> = {},
    onConfirm = vi.fn()
  ) {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        details={{ condition: 'nm' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
        {...props}
      />
    );
    return onConfirm;
  }

  const paidField = () => screen.getByLabelText(/^Paid/) as HTMLInputElement;

  it('pre-fills the recorded basis, which alone is not a change', async () => {
    renderPaidDialog({ details: { condition: 'nm', acquiredPrice: 4.25 } });
    await waitFor(() => expect(paidField().value).toBe('4.25'));
    // Nothing edited → Save stays disabled, so there's nothing to no-op away.
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('parses a typed price at commit, tolerating a pasted currency symbol', async () => {
    const onConfirm = renderPaidDialog();
    const input = await waitFor(paidField);
    fireEvent.change(input, { target: { value: '$1,250.5' } });
    // Mid-typing text is left alone; normalization happens on blur (#1378 pattern).
    expect(input.value).toBe('$1,250.5');
    fireEvent.blur(input);
    expect(input.value).toBe('1250.5');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ details: expect.objectContaining({ acquiredPrice: 1250.5 }) })
    );
  });

  it('treats garbage and zero as "not recorded" rather than a free acquisition', async () => {
    const onConfirm = renderPaidDialog({ details: { condition: 'nm', acquiredPrice: 4 } });
    const input = await waitFor(paidField);
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // Clearing is a real change (4 → unrecorded) that sends no price at all.
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.acquiredPrice).toBeUndefined();
  });

  it('shows a Mixed placeholder for a stack bought at different prices, and leaves it alone', async () => {
    const onConfirm = renderPaidDialog({
      quantity: 2,
      details: { condition: 'nm', acquiredPrice: 4 },
      mixedDetails: { acquiredPrice: '1 $4.00, 1 $40.00' },
    });
    const input = await waitFor(paidField);
    expect(input.value).toBe('');
    expect(input.getAttribute('placeholder')).toBe('Mixed (1 $4.00, 1 $40.00)');

    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.acquiredPriceTouched).toBe(false);
    expect(details.acquiredPrice).toBeUndefined();
  });

  it('typing into a mixed basis field marks it touched so the value applies to the stack', async () => {
    const onConfirm = renderPaidDialog({
      quantity: 2,
      details: { condition: 'nm', acquiredPrice: 4 },
      mixedDetails: { acquiredPrice: '1 $4.00, 1 $40.00' },
    });
    const input = await waitFor(paidField);
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ acquiredPrice: 12, acquiredPriceTouched: true }),
      })
    );
  });

  it('omits the field entirely for callers that run without inventory details', async () => {
    renderPaidDialog({ details: undefined });
    await screen.findByText('#270');
    expect(screen.queryByLabelText(/^Paid/)).toBeNull();
  });
});

describe('CardEditDialog price override (E204)', () => {
  beforeEach(() => {
    fetchPrintingsMock.mockReset();
    fetchPrintingsMock.mockResolvedValue([current]);
  });

  function renderOverrideDialog(
    props: Partial<React.ComponentProps<typeof CardEditDialog>> = {},
    onConfirm = vi.fn()
  ) {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        details={{ condition: 'nm' }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
        {...props}
      />
    );
    return onConfirm;
  }

  const overrideField = () => screen.getByLabelText(/^Market override/) as HTMLInputElement;

  it('pre-fills the recorded override, which alone is not a change', async () => {
    renderOverrideDialog({ details: { condition: 'nm', priceOverride: 25 } });
    await waitFor(() => expect(overrideField().value).toBe('25'));
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('parses a typed override at commit and sends it distinct from cost basis', async () => {
    const onConfirm = renderOverrideDialog();
    const input = await waitFor(overrideField);
    fireEvent.change(input, { target: { value: '$150' } });
    fireEvent.blur(input);
    expect(input.value).toBe('150');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.priceOverride).toBe(150);
    expect(details.acquiredPrice).toBeUndefined();
  });

  it('clearing the field (blank + Save) is how an override reverts to market price', async () => {
    const onConfirm = renderOverrideDialog({
      details: { condition: 'nm', priceOverride: 25 },
    });
    const input = await waitFor(overrideField);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.priceOverride).toBeUndefined();
  });

  it('treats garbage and zero as "not set" rather than a $0 override', async () => {
    const onConfirm = renderOverrideDialog({ details: { condition: 'nm', priceOverride: 25 } });
    const input = await waitFor(overrideField);
    fireEvent.change(input, { target: { value: 'nonsense' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.priceOverride).toBeUndefined();
  });

  it('shows a Mixed placeholder for a stack overridden at different prices, and leaves it alone', async () => {
    const onConfirm = renderOverrideDialog({
      quantity: 2,
      details: { condition: 'nm', priceOverride: 25 },
      mixedDetails: { priceOverride: '1 $25.00, 1 $50.00' },
    });
    const input = await waitFor(overrideField);
    expect(input.value).toBe('');
    expect(input.getAttribute('placeholder')).toBe('Mixed (1 $25.00, 1 $50.00)');

    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const { details } = onConfirm.mock.calls[0][0];
    expect(details.priceOverrideTouched).toBe(false);
    expect(details.priceOverride).toBeUndefined();
  });

  it('typing into a mixed override field marks it touched so the value applies to the stack', async () => {
    const onConfirm = renderOverrideDialog({
      quantity: 2,
      details: { condition: 'nm', priceOverride: 25 },
      mixedDetails: { priceOverride: '1 $25.00, 1 $50.00' },
    });
    const input = await waitFor(overrideField);
    fireEvent.change(input, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ priceOverride: 40, priceOverrideTouched: true }),
      })
    );
  });

  it('omits the field entirely for callers that run without inventory details', async () => {
    renderOverrideDialog({ details: undefined });
    await screen.findByText('#270');
    expect(screen.queryByLabelText(/^Market override/)).toBeNull();
  });
});
