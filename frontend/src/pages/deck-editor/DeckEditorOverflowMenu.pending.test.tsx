// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { DeckEditorOverflowMenu } from './DeckEditorOverflowMenu';

// E1143: Regenerate on a switched deck waits on a card lookup before the
// generator opens. The menu holds the row busy for that wait and takes one click.
function renderMenu(onRegenerate: () => void | Promise<unknown>) {
  const noop = () => {};
  render(
    <DeckEditorOverflowMenu
      onDuplicate={noop}
      onDelete={noop}
      onExport={noop}
      onTestHand={noop}
      onFeedback={noop}
      onPrimer={noop}
      onRegenerate={onRegenerate}
    />
  );
  const trigger = screen.getByRole('button', { name: 'Deck actions' });
  fireEvent.click(trigger);
  return trigger;
}

describe('DeckEditorOverflowMenu Regenerate', () => {
  it('reads busy while the wait runs, ignores a second click, then closes', async () => {
    let finish!: () => void;
    const onRegenerate = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const trigger = renderMenu(onRegenerate);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Regenerate' }));
    const busy = screen.getByRole('menuitem', { name: 'Checking cards…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(busy);
    expect(onRegenerate).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes at once when Regenerate navigates with no wait', () => {
    const onRegenerate = vi.fn(() => undefined);
    renderMenu(onRegenerate);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Regenerate' }));
    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
