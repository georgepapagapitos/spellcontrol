import { MoreVertical, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  isKeyboardContextMenu,
  itemFocusTarget,
  keepsBrowserMenu,
} from '@/lib/overlays/context-menu';
import { OverflowMenuPanel, type Opening } from './OverflowMenuPanel';
import './OverflowMenu.css';

export interface OverflowMenuItem {
  label: string;
  /** May return a wait (a PendingAction), read only for an item with a
   *  `pendingLabel`. */
  onClick: () => void;
  icon?: LucideIcon;
  danger?: boolean;
  /** Render the item disabled (non-interactive, muted). */
  disabled?: boolean;
  /**
   * The label while the wait `onClick` returned runs. The menu stays open
   * that long with the item busy (`aria-busy`, `aria-disabled`, so focus stays
   * on it) and closes when the wait ends; the rest is use-pending-item's. An
   * item with no wait closes the menu at once, as every other item does.
   */
  pendingLabel?: string;
}

interface Props {
  /** A function is called only when the menu opens: use it where there are
   *  thousands of menus. */
  items: OverflowMenuItem[] | (() => OverflowMenuItem[]);
  /** aria-label + title for the kebab trigger. */
  ariaLabel?: string;
  /** Optional non-interactive node rendered at the top of the panel (e.g. a
   *  status badge). Caller owns its markup/styling. */
  header?: ReactNode;
  /** Class on the wrapper — e.g. to gate visibility by breakpoint. */
  className?: string;
  /**
   * Class on the trigger button — pass `pill-btn` to match a toolbar row.
   * When omitted, a built-in ghost-kebab style (`overflow-menu-trigger`,
   * matching the card-row kebab) is applied so the trigger never falls back to
   * the unstyled browser-default button.
   */
  triggerClassName?: string;
  /**
   * Custom trigger content (e.g. a labeled "Add to calendar" button).
   * Defaults to the ⋮ kebab icon.
   */
  trigger?: ReactNode;
  /**
   * Horizontal alignment of the panel.
   * 'right' (default) aligns to the trigger's right edge;
   * 'left' aligns to the left edge (use when the trigger is leftmost).
   */
  align?: 'left' | 'right';
  /**
   * Extra class on the portaled panel — for callers whose surface uses a
   * non-token z-index stack (e.g. the playtest board at 900–1100) and need to
   * lift the panel above it. The panel is portaled to `<body>`, so a wrapper
   * `className` can't reach it; this is the only hook that does.
   */
  panelClassName?: string;
  /**
   * The item this menu belongs to, as a selector for the trigger's closest
   * ancestor (`'.binders-index-card'`). A right-click anywhere on that item
   * opens this same menu at the pointer; the Context Menu key or Shift+F10 on
   * the focused item opens it at the ⋮. While the menu is open, however it was
   * opened, the item carries `data-menu-open` so it is visibly the thing the
   * menu acts on. STYLE_GUIDE § Verbs — Menus.
   */
  contextHost?: string;
  /**
   * The item is a page of its own (a deck, a binder): the menu gains Open in
   * new tab and Copy link, and a right-click on the item's own link opens this
   * menu instead of the browser's, since those two rows cover what the
   * browser's menu was for. Origin-relative (`/decks/abc`).
   */
  itemHref?: string;
  /** Names the item in the Copy link toast: `Copied link to <name>`. */
  itemName?: string;
  /**
   * Set while this item is one of two or more selected ones (select mode):
   * a right-click then opens the selection's actions, titled with the count,
   * instead of the item's own. They are the bulk bar's actions, from the same
   * list, so the two cannot disagree. The ⋮ still opens the item's own menu.
   * The playtest board's rule, app-wide (STYLE_GUIDE § Verbs — Menus).
   */
  selection?: { title: string; items: OverflowMenuItem[] } | null;
}

/**
 * A `⋮` kebab that collapses a short list of secondary actions into a popover.
 * Portals the panel to `<body>` and uses `computePopoverPlacement` to flip/clamp
 * it into the safe viewport (accounting for sticky header, mobile bottom nav,
 * and the keyboard inset). Works in virtualized rows, clipping containers, and
 * across page positions — no reliance on positioned ancestors.
 */
export function OverflowMenu({
  items,
  ariaLabel = 'More actions',
  header,
  className,
  triggerClassName,
  trigger,
  align = 'right',
  panelClassName,
  contextHost,
  itemHref,
  itemName,
  selection,
}: Props) {
  const [opening, setOpening] = useState<Opening | null>(null);
  const open = opening !== null;
  const close = useCallback(() => setOpening(null), []);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // A menu opened from the item hands focus back to the item, not its ⋮.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const openAt = (at: { x: number; y: number } | null, forSelection = false) => {
    if (at) {
      setOpening({ point: at, forSelection, estimate: { top: at.y, left: at.x } });
      return;
    }
    // Set an initial position estimate (trigger right-edge aligned, below) so
    // the panel renders in approximately the right place before its layout
    // effect refines it. This prevents the panel briefly appearing at 0,0.
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    setOpening({
      point: null,
      forSelection,
      estimate:
        align === 'right'
          ? { top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) }
          : { top: r.bottom + 4, left: Math.max(8, r.left) },
    });
  };

  const handleToggle = () => {
    if (open) {
      close();
      return;
    }
    returnFocusRef.current = null;
    openAt(null);
  };

  // Right-click on the item. A native listener on the host rather than a prop
  // threaded into every caller's markup: the host is the caller's own element
  // (a tile, a row), and one selector is all a caller names. `openAt` and the
  // selection are read through a ref so the listener subscribes once per host.
  const live = useRef({ openAt, selection });
  useEffect(() => {
    live.current = { openAt, selection };
  });
  useEffect(() => {
    const host = contextHost ? buttonRef.current?.closest(contextHost) : null;
    if (!host) return;
    const onContextMenu = (e: Event) => {
      const me = e as MouseEvent;
      // An inner item with a menu of its own (a rule inside a keyword card)
      // already answered this right-click.
      if (me.defaultPrevented) return;
      if (keepsBrowserMenu(me, itemHref)) return;
      me.preventDefault();
      if (isKeyboardContextMenu(me)) {
        // The keyboard has no pointer: hang the menu off the ⋮, as a click on
        // it would, and give focus back to what had it (the item).
        returnFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        live.current.openAt(null, !!live.current.selection);
        return;
      }
      returnFocusRef.current = itemFocusTarget(me.target, host);
      live.current.openAt({ x: me.clientX, y: me.clientY }, !!live.current.selection);
    };
    host.addEventListener('contextmenu', onContextMenu);
    return () => host.removeEventListener('contextmenu', onContextMenu);
  }, [contextHost, itemHref]);

  return (
    <div className={`overflow-menu${className ? ` ${className}` : ''}`}>
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName ?? 'overflow-menu-trigger'}
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        data-open={open || undefined}
        onClick={(e) => {
          // Stop the row/card click handler from also firing when the menu
          // lives inside a clickable row (e.g. CardRow's role="button").
          e.stopPropagation();
          handleToggle();
        }}
      >
        {trigger ?? <MoreVertical width={16} height={16} strokeWidth={2} aria-hidden />}
      </button>
      {opening && (
        <OverflowMenuPanel
          opening={opening}
          onClose={close}
          buttonRef={buttonRef}
          returnFocusRef={returnFocusRef}
          items={items}
          ariaLabel={ariaLabel}
          header={header}
          align={align}
          panelClassName={panelClassName}
          contextHost={contextHost}
          itemHref={itemHref}
          itemName={itemName}
          selection={selection}
        />
      )}
    </div>
  );
}
