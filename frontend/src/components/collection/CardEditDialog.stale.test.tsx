// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CardEditDialog } from './CardEditDialog';
import type { ComponentProps } from 'react';

vi.mock('@/lib/api', () => ({
  fetchPrintings: () =>
    Promise.resolve([
      {
        id: 'sf-a',
        set: 'lea',
        set_name: 'Alpha',
        collector_number: '1',
        finishes: ['nonfoil'],
        prices: {},
      },
    ]),
  getSetMap: () => Promise.resolve({}),
}));

type Props = ComponentProps<typeof CardEditDialog>;

async function open(over: Partial<Props> = {}) {
  const onConfirm = vi.fn();
  const props: Props = {
    cardName: 'Sol Ring',
    currentScryfallId: 'sf-a',
    currentFinish: 'nonfoil',
    quantity: 2,
    details: { condition: 'nm', language: 'en', notes: 'mine' },
    onConfirm,
    onCancel: vi.fn(),
    ...over,
  };
  const view = render(<CardEditDialog {...props} />);
  await waitFor(() => screen.getByLabelText('Quantity'));
  return {
    onConfirm,
    /** What a sync pull does: the caller re-renders with the new stack. */
    pull: (next: Partial<Props>) => view.rerender(<CardEditDialog {...props} {...next} />),
  };
}

const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
const quantityField = () => screen.getByLabelText('Quantity') as HTMLInputElement;
const misprint = () => fireEvent.click(screen.getByRole('switch', { name: /Misprint/ }));

describe('a stack that changes while the edit dialog is open (E1223)', () => {
  it('leaves Save off and shows the new count', async () => {
    const { pull } = await open();
    pull({ quantity: 3 });
    expect(quantityField().value).toBe('3');
    expect(save().disabled).toBe(true);
  });

  it('sends no quantity, and no field that only became mixed', async () => {
    const { pull, onConfirm } = await open();
    pull({ quantity: 3, mixedDetails: { notes: '2 different', language: '2 EN, 1 JA' } });
    misprint();
    fireEvent.click(save());
    const sent = onConfirm.mock.calls[0][0];
    expect(sent).not.toHaveProperty('quantity');
    expect(sent.details).toMatchObject({ notesTouched: false, languageTouched: false });
  });

  it('applies the person’s change to the stack as it is now', async () => {
    const { pull, onConfirm } = await open();
    fireEvent.click(screen.getByLabelText('Decrease quantity'));
    pull({ quantity: 3 });
    expect(quantityField().value).toBe('2');
    fireEvent.click(save());
    expect(onConfirm.mock.calls[0][0].quantity).toBe(2);
  });

  it('keeps a stack over 99 when the field is only visited', async () => {
    await open({ quantity: 150 });
    fireEvent.focus(quantityField());
    fireEvent.blur(quantityField());
    expect(quantityField().value).toBe('150');
    expect(save().disabled).toBe(true);
  });
});

describe('visiting a price field changes nothing (E1223)', () => {
  it.each([1.2345, 2_500_000])('keeps %s as recorded', async (price) => {
    const { onConfirm } = await open({
      details: { acquiredPrice: price, priceOverride: price },
    });
    for (const label of [/^Paid/, /^Market override/]) {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.focus(field);
      fireEvent.blur(field);
      expect(field.value).toBe(String(price));
    }
    expect(save().disabled).toBe(true);
    misprint();
    fireEvent.click(save());
    expect(onConfirm.mock.calls[0][0].details).toMatchObject({
      acquiredPriceTouched: false,
      priceOverrideTouched: false,
    });
  });
});

describe('the finish that cannot be kept (E1223)', () => {
  it('is said at the foot of the dialog, not up by the Finish control', async () => {
    await open({ currentFinish: 'foil', currentScryfallId: 'sf-old' });
    fireEvent.click(screen.getByRole('button', { name: /#1/ }));
    const note = screen.getByText(/Not printed in foil/);
    expect(note.parentElement?.className).toContain('modal-body');
  });
});
