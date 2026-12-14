// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { DeckEditorOverflowMenu } from './DeckEditorOverflowMenu';
import type { PendingAction } from '@/lib/util/pending-action';

// E1143: Regenerate on a switched deck waits on a card lookup before the
// generator opens. The menu holds the row busy for that wait, takes one click,
// and lets the player change their mind (use-pending-item).
function waitable() {
  let settle!: (ran: boolean) => void;
  const done = new Promise<boolean>((r) => (settle = r));
  const cancel = vi.fn(() => settle(false));
  return { action: { done, cancel }, finish: () => settle(true), cancel };
}

function renderMenu(onRegenerate: () => void | PendingAction) {
  const onExport = vi.fn();
  const noop = () => {};
  const view = render(
    <DeckEditorOverflowMenu
      onDuplicate={noop}
      onDelete={noop}
      onExport={onExport}
      onTestHand={noop}
      onFeedback={noop}
      onPrimer={noop}
      onRegenerate={onRegenerate}
    />
  );
  const trigger = screen.getByRole('button', { name: 'Deck actions' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Regenerate' }));
  return { trigger, onExport, ...view };
}

describe('DeckEditorOverflowMenu Regenerate', () => {
  it('reads busy while the wait runs, ignores a second click, then closes', async () => {
    const w = waitable();
    const onRegenerate = vi.fn(() => w.action);
    const { trigger } = renderMenu(onRegenerate);
    const busy = screen.getByRole('menuitem', { name: 'Checking cards…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(busy);
    expect(onRegenerate).toHaveBeenCalledOnce();
    await act(async () => w.finish());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('leaves the other rows live: choosing one calls the wait off and does it', () => {
    const w = waitable();
    const { onExport } = renderMenu(() => w.action);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export' }));
    expect(w.cancel).toHaveBeenCalled();
    expect(onExport).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('calls the wait off on Escape', () => {
    const w = waitable();
    renderMenu(() => w.action);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(w.cancel).toHaveBeenCalled();
  });

  it('calls the wait off on unmount', () => {
    const w = waitable();
    const { unmount } = renderMenu(() => w.action);
    unmount();
    expect(w.cancel).toHaveBeenCalled();
  });

  it('closes at once when Regenerate navigates with no wait', () => {
    const onRegenerate = vi.fn(() => undefined);
    renderMenu(onRegenerate);
    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
