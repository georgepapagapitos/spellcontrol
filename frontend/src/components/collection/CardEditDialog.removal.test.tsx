// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CardEditDialog } from './CardEditDialog';
import { RemoveCopiesDialog } from './RemoveCopiesDialog';

vi.mock('@/lib/api', () => ({
  fetchPrintings: () =>
    Promise.resolve([
      { id: 'sf-a', set: 'lea', set_name: 'Alpha', collector_number: '1', prices: {} },
    ]),
  getSetMap: () => Promise.resolve({}),
}));

// E1224: a copy that isn't plain is named before the button that removes it.
describe('naming the copies a smaller quantity takes', () => {
  const lines = (qty: number) => (qty === 0 ? ['LP · note “signed”', 'altered'] : []);

  it('CardEditDialog lists them under the quantity', async () => {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        removalLines={lines}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await waitFor(() => screen.getByLabelText('Decrease quantity'));
    fireEvent.click(screen.getByLabelText('Decrease quantity'));
    expect(screen.queryByText(/Removes/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Decrease quantity'));
    expect(screen.getByText('Removes 2 copies, including:')).toBeTruthy();
    expect(screen.getByText('LP · note “signed”')).toBeTruthy();
  });

  it('RemoveCopiesDialog lists them before Remove', () => {
    render(
      <RemoveCopiesDialog
        cardName="Sol Ring"
        total={3}
        removalLines={(count) => (count === 2 ? ['altered'] : [])}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByText('altered')).toBeNull();
    fireEvent.click(screen.getByLabelText('Increase'));
    expect(screen.getByText('altered')).toBeTruthy();
  });

  it('puts the warning above Save, outside the scroller, and counts plain removals after a sync', async () => {
    const view = (quantity: number, lines: string[]) => (
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={quantity}
        removalLines={() => lines}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(view(3, ['altered']));
    await waitFor(() => screen.getByLabelText('Decrease quantity'));
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    expect(screen.getByText('altered').closest('.modal-body')).toBeNull();
    rerender(view(4, []));
    expect(
      screen.getByText('Stack changed while open: now 4 copies. Saving removes 2.')
    ).toBeTruthy();
  });

  it('keeps one live region mounted, and makes the strip reachable by keyboard', async () => {
    render(
      <CardEditDialog
        cardName="Sol Ring"
        currentScryfallId="sf-a"
        currentFinish="nonfoil"
        quantity={2}
        removalLines={() => ['altered']}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await waitFor(() => screen.getByLabelText('Decrease quantity'));
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    expect(screen.queryByRole('region', { name: 'Before you save' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Decrease quantity'));
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toContain('altered');
    expect(screen.getByRole('region', { name: 'Before you save' }).tabIndex).toBe(0);
  });
});
