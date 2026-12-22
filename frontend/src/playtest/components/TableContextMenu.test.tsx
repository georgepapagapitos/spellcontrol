// @vitest-environment happy-dom
/**
 * The table's own right-click menu. It is the only place several board
 * actions are labeled with the key that fires them, so the shortcut text is
 * as load-bearing as the items themselves.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
// @ts-expect-error: plain .mjs with no types, outside the frontend tree
import { OPEN_SUBMENU, SUBMENU_PANEL } from '../../../../scripts/journey-reads.mjs';
import {
  SEPARATOR,
  TableContextMenu,
  type MenuEntry,
  type TableMenuItem,
} from './TableContextMenu';

function items(overrides: Partial<TableMenuItem>[] = []): TableMenuItem[] {
  const base: TableMenuItem[] = [
    { label: 'Draw', shortcut: 'D', onClick: vi.fn() },
    { label: 'Next turn', shortcut: 'N', onClick: vi.fn() },
    { label: 'Untap all', shortcut: 'U', onClick: vi.fn() },
    { label: 'Roll dice', onClick: vi.fn() },
  ];
  return base.map((item, i) => ({ ...item, ...overrides[i] }));
}

describe('TableContextMenu', () => {
  it('renders every item as a menuitem with its shortcut beside it', () => {
    render(<TableContextMenu x={10} y={10} items={items()} onClose={vi.fn()} />);

    const menuItems = screen.getAllByRole('menuitem');
    expect(menuItems.map((el) => el.textContent)).toEqual([
      'DrawD',
      'Next turnN',
      'Untap allU',
      'Roll dice',
    ]);
    // Shortcuts are <kbd>, not text in the label — that's what right-aligns
    // them and keeps the label readable to a screen reader.
    expect(menuItems[0].querySelector('kbd')?.textContent).toBe('D');
    expect(menuItems[3].querySelector('kbd')).toBeNull();
  });

  it('closes before running the action, so the board is live when it lands', () => {
    const order: string[] = [];
    const onClose = vi.fn(() => order.push('close'));
    const list = items([{ onClick: () => order.push('draw') }]);
    render(<TableContextMenu x={0} y={0} items={list} onClose={onClose} />);

    fireEvent.click(screen.getByRole('menuitem', { name: /Draw/ }));

    expect(order).toEqual(['close', 'draw']);
  });

  it('renders a disabled item as non-interactive rather than hiding it', () => {
    const onClick = vi.fn();
    const list = items([{ onClick, disabled: true }]);
    render(<TableContextMenu x={0} y={0} items={list} onClose={vi.fn()} />);

    const draw = screen.getByRole('menuitem', { name: /Draw/ });
    expect((draw as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(draw);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('names itself for the menu role so the shell announces what opened', () => {
    render(<TableContextMenu x={0} y={0} items={items()} onClose={vi.fn()} />);
    expect(screen.getByRole('menu', { name: 'Table actions' })).toBeTruthy();
  });

  it('takes a title, so a pile menu says which pile it belongs to', () => {
    render(
      <TableContextMenu
        x={0}
        y={0}

        title="Library"
        items={items()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('menu', { name: 'Library' })).toBeTruthy();
  });

  it('reports a toggle row’s state rather than renaming it each way', () => {
    const list: TableMenuItem[] = [
      { label: 'Play with the top card revealed', pressed: true, onClick: vi.fn() },
      { label: 'Reveal the library to the table', pressed: false, onClick: vi.fn() },
      { label: 'Shuffle', onClick: vi.fn() },
    ];
    render(<TableContextMenu x={0} y={0} items={list} onClose={vi.fn()} />);
    // A toggle in a menu is a menuitemcheckbox, not a pressed button — the
    // role is what tells a screen reader this row has an on and an off.
    expect(
      screen
        .getByRole('menuitemcheckbox', { name: /top card revealed/ })
        .getAttribute('aria-checked')
    ).toBe('true');
    expect(
      screen.getByRole('menuitemcheckbox', { name: /to the table/ }).getAttribute('aria-checked')
    ).toBe('false');
    // A plain action is not a toggle and must not claim to be one.
    expect(screen.getByRole('menuitem', { name: 'Shuffle' })).toBeTruthy();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Shuffle' })).toBeNull();
  });
});

/**
 * A row with `items` opens a submenu. With a pointer it flies out BESIDE the
 * menu, EDHPlay's way, and the root stays in view; in the bottom sheet the
 * same tree drills down a page at a time.
 */
describe('TableContextMenu — submenus', () => {
  function nested(onMove = vi.fn()): MenuEntry[] {
    return [
      { label: 'Shuffle', onClick: vi.fn() },
      {
        label: 'Move all to',
        items: [
          { label: 'Hand', onClick: onMove },
          { label: 'Graveyard', onClick: vi.fn() },
        ],
      },
    ];
  }

  it('flies a submenu out beside the menu, runs its row, and never fires the parent', () => {
    const onMove = vi.fn();
    const onClose = vi.fn();
    render(<TableContextMenu x={0} y={0} items={nested(onMove)} onClose={onClose} />);

    const parent = screen.getByRole('menuitem', { name: /Move all to/ });
    expect(parent.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(parent);
    // Opening is navigation, not an action: nothing ran and nothing closed,
    // and the menu it came from is still there beside it.
    expect(onClose).not.toHaveBeenCalled();
    expect(parent.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menu', { name: 'Move all to' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Shuffle' })).toBeTruthy();
    // Flown out, the nightly journey wants the parent row marked open.
    expect(document.querySelector(OPEN_SUBMENU)).toBe(parent);
    expect(document.querySelector(SUBMENU_PANEL)).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Hand' }));
    expect(onMove).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  // Guard (overlay audit 2026-12-16, P3-1): on a phone a 200px submenu had
  // no room beside a 200px menu and flew out over the menu's own labels.
  // With no room on either side it opens IN the menu, behind a Back row.
  it('opens a submenu in place, with a Back row, when there is no room beside the menu', () => {
    const width = window.innerWidth;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 200,
        top: 0,
        bottom: 300,
        width: 200,
        height: 300,
        x: 0,
        y: 0,
      }) as DOMRect;
    try {
      const onMove = vi.fn();
      render(<TableContextMenu x={182} y={400} items={nested(onMove)} onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole('menuitem', { name: /Move all to/ }));

      // One panel: the submenu replaced the root rows instead of covering them.
      expect(document.querySelectorAll('.ctx-menu')).toHaveLength(1);
      expect(screen.queryByRole('menuitem', { name: 'Shuffle' })).toBeNull();
      const backRow = screen.getByRole('menuitem', { name: 'Back from Move all to' });
      expect(screen.getByRole('menuitem', { name: 'Hand' })).toBeTruthy();
      // The nightly journey's "submenu is open" selector holds here too.
      expect(document.querySelector(OPEN_SUBMENU)).toBe(backRow);
      expect(document.querySelector(SUBMENU_PANEL)).toBeTruthy();

      fireEvent.click(backRow);
      expect(document.querySelector(OPEN_SUBMENU)).toBeNull();
      expect(screen.getByRole('menuitem', { name: 'Shuffle' })).toBeTruthy();
      expect(screen.queryByRole('menuitem', { name: 'Hand' })).toBeNull();
      // Review of #3356: Back landed on the first root row (Shuffle), not the
      // row it came out of.
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Move all to/ }));

      fireEvent.click(screen.getByRole('menuitem', { name: /Move all to/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Hand' }));
      expect(onMove).toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    }
  });

  it('opens on hover and closes when the pointer rests on a sibling row', () => {
    vi.useFakeTimers();
    try {
      render(<TableContextMenu x={0} y={0} items={nested()} onClose={vi.fn()} />);
      fireEvent.pointerEnter(screen.getByRole('menuitem', { name: /Move all to/ }), {
        pointerType: 'mouse',
      });
      act(() => void vi.advanceTimersByTime(200));
      expect(screen.getByRole('menu', { name: 'Move all to' })).toBeTruthy();

      fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Shuffle' }), {
        pointerType: 'mouse',
      });
      act(() => void vi.advanceTimersByTime(200));
      expect(screen.queryByRole('menu', { name: 'Move all to' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens with → and backs out with ←, handing focus each way', () => {
    render(<TableContextMenu x={0} y={0} items={nested()} onClose={vi.fn()} />);
    const parent = screen.getByRole('menuitem', { name: /Move all to/ });
    fireEvent.keyDown(parent, { key: 'ArrowRight' });
    const hand = screen.getByRole('menuitem', { name: 'Hand' });
    expect(document.activeElement).toBe(hand);

    fireEvent.keyDown(hand, { key: 'ArrowLeft' });
    expect(screen.queryByRole('menu', { name: 'Move all to' })).toBeNull();
    expect(document.activeElement).toBe(parent);
  });

  it('walks its rows with ↑ and ↓, wrapping at the ends', () => {
    render(<TableContextMenu x={0} y={0} items={items()} onClose={vi.fn()} />);
    const rows = screen.getAllByRole('menuitem');
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows[rows.length - 1]);
    fireEvent.keyDown(rows[rows.length - 1], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[0]);
  });

  it('walks only the open submenu with ↑/↓, never the root behind it', () => {
    // The shared keyboard hook (T157) now supplies Up/Down; this proves the
    // table-specific bit it did not have to reimplement — a flyout's rows
    // scope navigation to themselves — is still true.
    render(<TableContextMenu x={0} y={0} items={nested()} onClose={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole('menuitem', { name: /Move all to/ }), {
      key: 'ArrowRight',
    });
    const hand = screen.getByRole('menuitem', { name: 'Hand' });
    expect(document.activeElement).toBe(hand);

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    const graveyard = screen.getByRole('menuitem', { name: 'Graveyard' });
    expect(document.activeElement).toBe(graveyard);

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(hand); // wraps inside the submenu…

    // …never reaching the root's "Shuffle" or "Move all to" rows.
    expect(document.activeElement).not.toBe(screen.getByRole('menuitem', { name: 'Shuffle' }));
    expect(document.activeElement).not.toBe(screen.getByRole('menuitem', { name: /Move all to/ }));
  });

  it('opens with a submenu already open when asked for one by id', () => {
    const list: MenuEntry[] = [
      { label: 'Tap', onClick: vi.fn() },
      { id: 'counters', label: 'Counters', content: <p>steppers</p> },
    ];
    render(
      <TableContextMenu
        x={0}
        y={0}

        items={list}
        openId="counters"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('steppers')).toBeTruthy();
  });

  it('renders a submenu that is a control instead of a list of rows', () => {
    const list: MenuEntry[] = [{ label: 'Draw several', content: <p>count goes here</p> }];
    render(<TableContextMenu x={0} y={0} items={list} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Draw several/ }));
    expect(screen.getByText('count goes here')).toBeTruthy();
  });
});

/**
 * EDHPlay draws a line between groups of rows. Conditional rows come and go
 * from a caller's list, and a line must never end up first, last or doubled.
 */
describe('TableContextMenu — separators', () => {
  it('draws a line between groups and none at either end or twice in a row', () => {
    const list: MenuEntry[] = [
      SEPARATOR,
      { label: 'Tap', onClick: vi.fn() },
      SEPARATOR,
      SEPARATOR,
      { label: 'Flip', onClick: vi.fn() },
      SEPARATOR,
    ];
    render(<TableContextMenu x={0} y={0} items={list} onClose={vi.fn()} />);
    const menu = screen.getByRole('menu');
    const kinds = [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) =>
      el.getAttribute('role')
    );
    expect(kinds).toEqual(['menuitem', 'separator', 'menuitem']);
  });
});
