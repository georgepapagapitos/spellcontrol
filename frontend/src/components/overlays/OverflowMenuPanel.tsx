import { ExternalLink, Link2 } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useMenuKeyboard } from '@/lib/overlays/use-menu-keyboard';
import { usePendingItem } from '@/lib/overlays/use-pending-item';
import {
  computePopoverPlacement,
  getSafeViewport,
  panelRoomStyle,
} from '@/lib/overlays/popover-placement';
import { markMenuTarget } from '@/lib/overlays/context-menu';
import { copyToClipboard } from '@/lib/util/clipboard';
import { toast } from '@/store/toasts';
import type { OverflowMenuItem } from './OverflowMenu';

export type PanelPos = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  /** `--panel-room`, so a menu taller than the room beside its trigger scrolls. */
  vars?: Record<string, string>;
};

/** One opening of the menu: where it hangs and whose items it shows. */
export interface Opening {
  /** The pointer of a right-click, or null to hang off the ⋮. */
  point: { x: number; y: number } | null;
  /** Opened from a right-click inside a selection: shows the selection's items. */
  forSelection: boolean;
  /** Where to paint before the panel has been measured. */
  estimate: PanelPos;
}

interface Props {
  opening: Opening;
  onClose: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
  items: OverflowMenuItem[] | (() => OverflowMenuItem[]);
  ariaLabel: string;
  header?: ReactNode;
  align: 'left' | 'right';
  panelClassName?: string;
  contextHost?: string;
  itemHref?: string;
  itemName?: string;
  selection?: { title: string; items: OverflowMenuItem[] } | null;
}

/**
 * The open half of `OverflowMenu`: the portaled panel and everything it needs
 * (keyboard, placement, dismissal, a waiting item). Mounted only while open, so
 * a list of thousands of ⋮ buttons pays for none of it (E1198).
 */
export function OverflowMenuPanel({
  opening,
  onClose,
  buttonRef,
  returnFocusRef,
  items,
  ariaLabel,
  header,
  align,
  panelClassName,
  contextHost,
  itemHref,
  itemName,
  selection,
}: Props) {
  const { point, forSelection, estimate } = opening;
  const [placed, setPlaced] = useState<{ from: Opening; pos: PanelPos } | null>(null);
  const panelPos = placed?.from === opening ? placed.pos : estimate;
  const panelRef = useRef<HTMLDivElement>(null);

  // The item whose wait is running, by label (pendingLabel).
  const { pending, run } = usePendingItem(true);

  const { closeAndReturnFocus } = useMenuKeyboard({
    open: true,
    onClose,
    panelRef,
    triggerRef: buttonRef,
    returnFocusRef,
  });

  // After the panel renders in the portal, measure it and clamp/flip it into
  // the safe viewport. useLayoutEffect fires before paint so there's no flash.
  // A right-click anchors to the pointer as a zero-size rect, so the panel
  // opens down and right from it like a desktop menu and flips at the edges.
  useLayoutEffect(() => {
    if (!panelRef.current || !buttonRef.current) return;
    const panelEl = panelRef.current;
    const anchorRect = point
      ? { top: point.y, bottom: point.y, left: point.x, right: point.x }
      : buttonRef.current.getBoundingClientRect();
    const panelRect = panelEl.getBoundingClientRect();
    const safe = getSafeViewport();
    const placement = computePopoverPlacement(
      anchorRect,
      { width: panelRect.width, height: panelRect.height },
      safe,
      point ? 'left' : align,
      point ? 0 : 4 // tighter gap for the kebab menu
    );
    setPlaced({
      from: opening,
      pos: {
        top: placement.top,
        bottom: placement.bottom,
        left: placement.left,
        right: placement.right,
        vars: panelRoomStyle(placement, anchorRect),
      },
    });
  }, [opening, align, point, buttonRef]);

  // The item is the thing the menu acts on, so it says so while the menu is
  // open, whether the ⋮ or a right-click opened it.
  useEffect(() => {
    if (!contextHost) return;
    return markMenuTarget(buttonRef.current?.closest(contextHost));
  }, [contextHost, buttonRef]);

  const linkItems: OverflowMenuItem[] = itemHref
    ? [
        {
          label: 'Open in new tab',
          icon: ExternalLink,
          onClick: () => {
            window.open(new URL(itemHref, window.location.href).href, '_blank', 'noopener');
          },
        },
        {
          label: 'Copy link',
          icon: Link2,
          onClick: () => {
            const what = itemName ? `link to ${itemName}` : 'link';
            void copyToClipboard(new URL(itemHref, window.location.href).href).then((ok) =>
              toast.show(
                ok
                  ? { message: `Copied ${what}`, tone: 'success' }
                  : { message: `Couldn't copy ${what}.`, tone: 'error' }
              )
            );
          },
        },
      ]
    : [];
  // The link pair sits above the destructive rows: an item's own actions come
  // first and Delete comes last.
  const own = typeof items === 'function' ? items() : items;
  const firstDanger = own.findIndex((item) => item.danger);
  const showSelection = forSelection && !!selection;
  const allItems = showSelection
    ? selection.items
    : linkItems.length === 0
      ? own
      : firstDanger < 0
        ? [...own, ...linkItems]
        : [...own.slice(0, firstDanger), ...linkItems, ...own.slice(firstDanger)];

  // Close on scroll outside the panel: the fixed-positioned panel would
  // otherwise detach from its trigger when the page (or a virtualized row
  // list) scrolls. Scrolling *inside* a tall panel is exempt. Attach a frame
  // late so the opening click's micro-scroll doesn't immediately close it.
  useEffect(() => {
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      onClose();
    };
    const raf = requestAnimationFrame(() => {
      document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={panelRef}
      className={`deck-row-menu-popover overflow-menu-popover${
        panelClassName ? ` ${panelClassName}` : ''
      }`}
      role="menu"
      aria-label={showSelection ? selection.title : ariaLabel}
      style={{
        position: 'fixed',
        top: panelPos.top,
        bottom: panelPos.bottom,
        left: panelPos.left,
        right: panelPos.right,
        ...panelPos.vars,
        transformOrigin: `${panelPos.top !== undefined ? 'top' : 'bottom'} ${
          panelPos.left !== undefined ? 'left' : 'right'
        }`,
      }}
    >
      {showSelection ? (
        // The same status plate CardRowMenu uses for "In <binder>".
        <div className="deck-row-menu-status">{selection.title}</div>
      ) : (
        header
      )}
      {allItems.map((item, i) => {
        const Icon = item.icon;
        const busy = pending === item.label;
        return (
          <button
            key={`${i}-${item.label}`}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            className={`deck-row-menu-item${item.danger ? ' deck-row-menu-item--danger' : ''}`}
            onClick={(e) => {
              // Portaled clicks still bubble through the React tree to a
              // clickable ancestor row — stop that here.
              e.stopPropagation();
              run(item.label, !!item.pendingLabel, item.onClick, closeAndReturnFocus);
            }}
          >
            {Icon && <Icon width={14} height={14} strokeWidth={1.7} aria-hidden />}
            {busy ? item.pendingLabel : item.label}
          </button>
        );
      })}
    </div>,
    document.body
  );
}
