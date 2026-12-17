// @vitest-environment happy-dom
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { CtxMenuShell } from './CtxMenuShell';

// The shell had no direct test while it lived in playtest/ — it was covered
// only through the three menus that use it. It now backs the deck view too,
// so its own contract (Escape, backdrop, clamping, focus-in) is tested here.

function items(n = 2) {
  return Array.from({ length: n }, (_, i) => (
    <button key={i} type="button">{`Item ${i + 1}`}</button>
  ));
}

/** Real menu rows (role="menuitem"), for the arrow-key nav tests — the
 *  keyboard hook's Up/Down/Home/End only walk elements with that role. */
function menuItems(n = 3) {
  return Array.from({ length: n }, (_, i) => (
    <button key={i} type="button" role="menuitem">{`Item ${i + 1}`}</button>
  ));
}

/** Mounts the shell only after a click, so the click can move focus to the
 *  opener first — the "no explicit triggerRef" fallback path. */
function EscapeHarness({ onCloseSpy }: { onCloseSpy: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      {open && (
        <CtxMenuShell
          x={10}
          y={10}
          title="Brago"
          variant="floating"
          onClose={() => {
            onCloseSpy();
            setOpen(false);
          }}
        >
          {menuItems()}
        </CtxMenuShell>
      )}
    </>
  );
}

describe('CtxMenuShell', () => {
  beforeEach(() => {
    // jsdom/happy-dom report a 0x0 viewport; give the clamp something real.
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  });

  it('renders the floating variant as a named menu', () => {
    const { getByRole } = render(
      <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
        {items()}
      </CtxMenuShell>
    );
    expect(getByRole('menu', { name: 'Brago' })).toBeTruthy();
  });

  it('renders the sheet variant as a labeled modal dialog with a visible title', () => {
    const { getByRole, getByText } = render(
      <CtxMenuShell x={0} y={0} title="Brago" variant="sheet" onClose={vi.fn()}>
        {items()}
      </CtxMenuShell>
    );
    const dialog = getByRole('dialog', { name: 'Brago' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(getByText('Brago')).toBeTruthy();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={onClose}>
        {items()}
      </CtxMenuShell>
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('closes when the backdrop is clicked, not the menu body', () => {
    const onClose = vi.fn();
    const { getByRole } = render(
      <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={onClose}>
        {items()}
      </CtxMenuShell>
    );
    fireEvent.click(getByRole('menu'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('.ctx-menu__backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('passes a right-click on the backdrop through to the element under it', () => {
    const onClose = vi.fn();
    const onBelow = vi.fn();
    const { container } = render(
      <>
        <div data-testid="felt" onContextMenu={(e) => onBelow(e.clientX, e.clientY)} />
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={onClose}>
          {items()}
        </CtxMenuShell>
      </>
    );
    const backdrop = document.querySelector('.ctx-menu__backdrop')!;
    const felt = container.querySelector('[data-testid="felt"]')!;
    // happy-dom does no layout, so say what is stacked at the point.
    document.elementsFromPoint = vi.fn(() => [backdrop, felt]);
    const e = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 300,
      clientY: 200,
    });
    backdrop.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onBelow).toHaveBeenCalledWith(300, 200);
  });

  it('opens the next menu fresh when the right-click lands on another menu’s owner', () => {
    function Stepper() {
      const [n, setN] = useState(0);
      return <button type="button" onClick={() => setN(n + 1)}>{`Step ${n}`}</button>;
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <div data-testid="card" onContextMenu={() => setOpen(true)} />
          {open && (
            <CtxMenuShell
              x={10}
              y={10}
              title="Brago"
              variant="floating"
              onClose={() => setOpen(false)}
            >
              <Stepper />
            </CtxMenuShell>
          )}
        </>
      );
    }
    const { container, getByText } = render(<Harness />);
    fireEvent.click(getByText('Step 0'));
    expect(getByText('Step 1')).toBeTruthy();
    const backdrop = document.querySelector('.ctx-menu__backdrop')!;
    document.elementsFromPoint = vi.fn(() => [
      backdrop,
      container.querySelector('[data-testid="card"]')!,
    ]);
    fireEvent.contextMenu(backdrop);
    expect(getByText('Step 0')).toBeTruthy();
  });

  it('moves focus to the first control, so a keyboard open is operable', () => {
    const { getByText } = render(
      <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
        {items(3)}
      </CtxMenuShell>
    );
    expect(document.activeElement).toBe(getByText('Item 1'));
  });

  it('skips a disabled control when placing initial focus', () => {
    const { getByText } = render(
      <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
        <button type="button" disabled>
          Nope
        </button>
        <button type="button">Yes</button>
      </CtxMenuShell>
    );
    expect(document.activeElement).toBe(getByText('Yes'));
  });

  it('re-focuses the new page when contentKey changes', () => {
    const { rerender, getByText } = render(
      <CtxMenuShell
        x={10}
        y={10}
        title="Brago"
        variant="floating"
        contentKey="root"
        onClose={vi.fn()}
      >
        <button type="button">Root item</button>
      </CtxMenuShell>
    );
    expect(document.activeElement).toBe(getByText('Root item'));

    rerender(
      <CtxMenuShell
        x={10}
        y={10}
        title="Brago"
        variant="floating"
        contentKey="stack"
        onClose={vi.fn()}
      >
        <button type="button">Stack item</button>
      </CtxMenuShell>
    );
    expect(document.activeElement).toBe(getByText('Stack item'));
  });

  it('clamps the floating panel into the viewport instead of overflowing it', () => {
    const { getByRole } = render(
      <CtxMenuShell x={99999} y={99999} title="Brago" variant="floating" onClose={vi.fn()}>
        {items()}
      </CtxMenuShell>
    );
    const menu = getByRole('menu') as HTMLElement;
    // Whatever the measured size, a click near the bottom-right corner must
    // not place the panel off-screen.
    expect(parseFloat(menu.style.left)).toBeLessThan(window.innerWidth);
    expect(parseFloat(menu.style.top)).toBeLessThan(window.innerHeight);
    expect(menu.style.visibility).toBe('visible');
  });

  // Arrow keys, Home/End and focus-return-on-Escape run on the same
  // useMenuKeyboard hook every other menu in the app uses (T157) — this shell
  // used to have none of this at all.
  describe('keyboard navigation', () => {
    it('moves focus with ArrowDown/ArrowUp, wrapping at both ends', () => {
      const { getByText } = render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
          {menuItems(3)}
        </CtxMenuShell>
      );
      const [one, two, three] = [getByText('Item 1'), getByText('Item 2'), getByText('Item 3')];
      expect(document.activeElement).toBe(one);

      fireEvent.keyDown(document, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(two);
      fireEvent.keyDown(document, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(three);
      fireEvent.keyDown(document, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(one); // wraps bottom → top

      fireEvent.keyDown(document, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(three); // wraps top → bottom
    });

    it('jumps to the first/last item with Home/End', () => {
      const { getByText } = render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
          {menuItems(3)}
        </CtxMenuShell>
      );
      fireEvent.keyDown(document, { key: 'End' });
      expect(document.activeElement).toBe(getByText('Item 3'));
      fireEvent.keyDown(document, { key: 'Home' });
      expect(document.activeElement).toBe(getByText('Item 1'));
    });

    it('skips a disabled item when navigating with the arrow keys', () => {
      const { getByText } = render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
          <button type="button" role="menuitem">
            One
          </button>
          <button type="button" role="menuitem" disabled>
            Two
          </button>
          <button type="button" role="menuitem">
            Three
          </button>
        </CtxMenuShell>
      );
      expect(document.activeElement).toBe(getByText('One'));
      fireEvent.keyDown(document, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(getByText('Three'));
    });

    it('returns focus to whatever opened it on Escape, with no explicit trigger', () => {
      const onCloseSpy = vi.fn();
      const { getByText, queryByRole } = render(<EscapeHarness onCloseSpy={onCloseSpy} />);
      const opener = getByText('Opener');
      opener.focus();
      fireEvent.click(opener);
      expect(queryByRole('menu')).toBeTruthy();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onCloseSpy).toHaveBeenCalled();
      expect(queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    // Guard (overlay audit 2026-12-16, P3-2): a long-press focuses nothing,
    // so the old fallback was <body> and Escape dropped focus there. The
    // focusable card under the press point is the one the menu acts on.
    it('returns focus to the focusable card under the press when nothing had focus', () => {
      const card = document.createElement('div');
      card.tabIndex = 0;
      card.textContent = 'Brago';
      document.body.appendChild(card);
      (document.activeElement as HTMLElement | null)?.blur();
      // The menu's backdrop is on top by the time the point is read (a layout
      // effect, not render), so the lookup goes below the menu's own layers.
      const elementsFromPoint = vi.fn(() => [
        document.querySelector('.ctx-menu__backdrop') ?? document.body,
        card,
      ]);
      Object.defineProperty(document, 'elementsFromPoint', {
        value: elementsFromPoint,
        configurable: true,
      });
      const onClose = vi.fn();
      const { unmount } = render(
        <CtxMenuShell x={40} y={60} title="Brago" variant="floating" onClose={onClose}>
          {menuItems()}
        </CtxMenuShell>
      );
      expect(elementsFromPoint).toHaveBeenCalledWith(40, 60);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
      unmount();
      expect(document.activeElement).toBe(card);
      card.remove();
      delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    });
  });

  describe('focus return on a tap outside', () => {
    // Review of #3356: Escape handed focus back to the long-pressed card, but
    // a tap outside closed the menu bare and focus fell to <main>.
    it('returns focus to the card under the press, as Escape does', () => {
      const card = document.createElement('div');
      card.tabIndex = 0;
      document.body.appendChild(card);
      (document.activeElement as HTMLElement | null)?.blur();
      Object.defineProperty(document, 'elementsFromPoint', {
        value: vi.fn(() => [document.querySelector('.ctx-menu__backdrop') ?? document.body, card]),
        configurable: true,
      });
      const onClose = vi.fn();
      render(
        <CtxMenuShell x={40} y={60} title="Brago" variant="floating" onClose={onClose}>
          {menuItems()}
        </CtxMenuShell>
      );
      fireEvent.click(document.querySelector('.ctx-menu__backdrop')!);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(card);
      card.remove();
      delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    });

    // Final review of #3356: a real tap is pointerdown, mousedown, then click.
    // The menu's outside-press listener closed it on pointerdown, so the click
    // never reached the backdrop and the tap's mousedown focused <main>.
    it('closes on the whole tap, not its pointerdown, and lands on the card', () => {
      const card = document.createElement('div');
      card.tabIndex = 0;
      document.body.appendChild(card);
      (document.activeElement as HTMLElement | null)?.blur();
      Object.defineProperty(document, 'elementsFromPoint', {
        value: vi.fn(() => [document.querySelector('.ctx-menu__backdrop') ?? document.body, card]),
        configurable: true,
      });
      function Harness() {
        const [open, setOpen] = useState(true);
        return open ? (
          <CtxMenuShell
            x={40}
            y={60}
            title="Brago"
            variant="floating"
            onClose={() => setOpen(false)}
          >
            {menuItems()}
          </CtxMenuShell>
        ) : null;
      }
      render(<Harness />);
      const backdrop = document.querySelector('.ctx-menu__backdrop')!;
      fireEvent.pointerDown(backdrop);
      expect(document.querySelector('.ctx-menu__backdrop'), 'still open after pointerdown').toBe(
        backdrop
      );
      fireEvent.mouseDown(backdrop);
      fireEvent.pointerUp(backdrop);
      fireEvent.mouseUp(backdrop);
      fireEvent.click(backdrop);
      expect(document.querySelector('.ctx-menu__backdrop')).toBeNull();
      expect(document.activeElement).toBe(card);
      card.remove();
      delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    });

    it('returns focus to the target on the sheet backdrop and its Close button', () => {
      const row = document.createElement('button');
      document.body.appendChild(row);
      (document.activeElement as HTMLElement | null)?.blur();
      const { unmount } = render(
        <CtxMenuShell x={0} y={0} title="Brago" variant="sheet" target={row} onClose={vi.fn()}>
          {items()}
        </CtxMenuShell>
      );
      fireEvent.click(document.querySelector('.card-picker-backdrop')!);
      expect(document.activeElement).toBe(row);
      unmount();
      (document.activeElement as HTMLElement | null)?.blur();
      const { getByRole } = render(
        <CtxMenuShell x={0} y={0} title="Brago" variant="sheet" target={row} onClose={vi.fn()}>
          {items()}
        </CtxMenuShell>
      );
      fireEvent.click(getByRole('button', { name: 'Close' }));
      expect(document.activeElement).toBe(row);
      row.remove();
    });

    // The fallback is handed to the sheet's focus trap only when the press
    // focused nothing; a menu opened from a focused control keeps the trap's
    // own opener reading, and closing it still lands on that control.
    it('still returns a normally opened menu to its opener when it unmounts', () => {
      const { getByText, queryByRole } = render(<EscapeHarness onCloseSpy={vi.fn()} />);
      const opener = getByText('Opener');
      opener.focus();
      fireEvent.click(opener);
      expect(queryByRole('menu')).toBeTruthy();
      fireEvent.click(document.querySelector('.ctx-menu__backdrop')!);
      expect(queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
  });

  describe('focus return when the press focused no control', () => {
    // Guard (overlay audit 2026-12-16, P3-6): a right-click that landed on a
    // row's mana cost focused <main> (tabindex -1), and the sheet layer's own
    // trap handed focus back there on unmount, after the menu had put it on
    // the row. The row the menu acts on is the way back.
    it('returns focus to the target row control, not the container that took the press', () => {
      const main = document.createElement('main');
      main.tabIndex = -1;
      const row = document.createElement('div');
      const open = document.createElement('button');
      open.textContent = 'Brago';
      row.append(open);
      main.append(row);
      document.body.append(main);
      main.focus();
      const { unmount } = render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" target={row} onClose={vi.fn()}>
          {menuItems()}
        </CtxMenuShell>
      );
      fireEvent.keyDown(document, { key: 'Escape' });
      unmount();
      expect(document.activeElement).toBe(open);
      main.remove();
    });
  });

  describe('the page behind a floating menu', () => {
    // Guard (nightly journey 2026-11-02): the open menu covered most of the
    // table's +1 life button on a phone and axe failed it as a target under
    // 24px that a focusable widget partly hides. The page under the menu's own
    // backdrop is unreachable, so it is inert, which axe and screen readers read.
    it('is inert while a floating menu is open and live again once it closes', () => {
      const { container, unmount } = render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={vi.fn()}>
          {items()}
        </CtxMenuShell>
      );
      expect(container.inert).toBe(true);
      const backdrop = document.querySelector<HTMLElement>('.ctx-menu__backdrop')!;
      expect(backdrop.inert).toBe(false);
      expect(document.querySelector<HTMLElement>('.ctx-menu')!.inert).toBe(false);
      unmount();
      expect(container.inert).toBe(false);
    });

    it('is live before the close runs, so the opener can take focus back', () => {
      let inertAtClose: boolean | null = null;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const onClose = vi.fn(() => {
        inertAtClose = host.inert;
      });
      render(
        <CtxMenuShell x={10} y={10} title="Brago" variant="floating" onClose={onClose}>
          {items()}
        </CtxMenuShell>
      );
      expect(host.inert).toBe(true);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
      expect(inertAtClose).toBe(false);
      host.remove();
    });

    it('leaves the page alone for the sheet, which is aria-modal already', () => {
      const { container } = render(
        <CtxMenuShell x={0} y={0} title="Brago" variant="sheet" onClose={vi.fn()}>
          {items()}
        </CtxMenuShell>
      );
      expect(container.inert).toBe(false);
    });
  });
});
