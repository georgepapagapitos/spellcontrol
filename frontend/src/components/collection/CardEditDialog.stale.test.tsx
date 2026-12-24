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

  it('keeps a stack over 99 when the field is only visited', async () => {
    await open({ quantity: 150 });
    fireEvent.focus(quantityField());
    fireEvent.blur(quantityField());
    expect(quantityField().value).toBe('150');
    expect(save().disabled).toBe(true);
  });
});

// The stack opens at 3 and a sync adds or removes copies, before or after the
// person's change.
describe('the quantity when a sync adds or removes a copy (E1223)', () => {
  const minus = () => fireEvent.click(screen.getByLabelText('Decrease quantity'));
  const plus = () => fireEvent.click(screen.getByLabelText('Increase quantity'));
  const type = (value: string) => {
    fireEvent.change(quantityField(), { target: { value } });
    fireEvent.blur(quantityField());
  };
  const changes = {
    'a typed 5': () => type('5'),
    'a minus': minus,
    'a plus': plus,
    'a typed 5 then a minus': () => {
      type('5');
      minus();
    },
    'a minus then a typed 5': () => {
      minus();
      type('5');
    },
  };
  it.each<[keyof typeof changes, 'before' | 'after', number, number]>([
    ['a typed 5', 'before', 4, 5],
    ['a typed 5', 'after', 4, 5],
    ['a typed 5', 'before', 1, 5],
    ['a typed 5', 'after', 1, 5],
    ['a minus', 'before', 4, 3],
    ['a minus', 'after', 4, 3],
    ['a minus', 'before', 2, 1],
    // The copy the person asked to lose has already gone.
    ['a minus', 'after', 2, 2],
    ['a plus', 'before', 4, 5],
    ['a plus', 'after', 4, 5],
    ['a plus', 'before', 2, 3],
    ['a plus', 'after', 2, 3],
    ['a typed 5 then a minus', 'before', 4, 4],
    ['a typed 5 then a minus', 'after', 4, 4],
    ['a typed 5 then a minus', 'before', 2, 4],
    ['a typed 5 then a minus', 'after', 2, 4],
    ['a minus then a typed 5', 'after', 4, 5],
    ['a minus then a typed 5', 'after', 2, 5],
  ])('%s, sync %s it to %i copies, ends at %i', async (change, when, synced, end) => {
    const { pull, onConfirm } = await open({ quantity: 3 });
    if (when === 'before') pull({ quantity: synced });
    changes[change]();
    if (when === 'after') pull({ quantity: synced });
    expect(quantityField().value).toBe(String(end));
    expect(screen.getByText(/Stack changed while open/)).toBeTruthy();
    misprint();
    fireEvent.click(save());
    // What is shown is what is saved; an unsent quantity leaves the stack as is.
    expect(onConfirm.mock.calls[0][0].quantity ?? synced).toBe(end);
  });

  it('takes one copy for one press on a stack of 2 that another device shrank', async () => {
    const { pull } = await open({ quantity: 2 });
    minus();
    pull({ quantity: 1 });
    expect(quantityField().value).toBe('1');
    expect(screen.getByText('Stack changed while open: now 1 copy.')).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it('never replaces what is being typed', async () => {
    const { pull, onConfirm } = await open({ quantity: 3 });
    fireEvent.focus(quantityField());
    fireEvent.change(quantityField(), { target: { value: '5' } });
    pull({ quantity: 4 });
    expect(quantityField().value).toBe('5');
    // Saved as typed even where a tap on Save doesn't blur the field first.
    fireEvent.click(save());
    expect(onConfirm.mock.calls[0][0].quantity).toBe(5);
  });

  it('asks for nothing when the field is left blank', async () => {
    await open({ quantity: 3 });
    fireEvent.change(quantityField(), { target: { value: '' } });
    fireEvent.blur(quantityField());
    expect(quantityField().value).toBe('3');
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
    // Its own strip, outside the scroller, so it can't cover the body.
    expect(note.closest('.modal-body')).toBeNull();
    expect(note.closest('.card-edit-foot-notes')).toBeTruthy();
  });
});
