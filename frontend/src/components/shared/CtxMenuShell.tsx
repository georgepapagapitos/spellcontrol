import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import './CtxMenuShell.css';
import { useLockBodyScroll } from '@/lib/overlays/use-lock-body-scroll';
import { useBackgroundInert } from '@/lib/overlays/use-background-inert';
import { useMenuKeyboard } from '@/lib/overlays/use-menu-keyboard';
import { useSheetExit } from '@/lib/overlays/use-sheet-exit';
import { getSafeViewport } from '@/lib/overlays/popover-placement';
import { markMenuTarget } from '@/lib/overlays/context-menu';
import { Button } from '@/components/shared/Button';

/** Every role a row inside this shell can carry — a plain action, a toggle,
 *  or the tag page's exclusive pick. */
const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

const MENU_MARGIN = 8;

const FOCUSABLE_HOST = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** The menu's own layers, which cover the anchor once it has rendered. */
const OWN_LAYERS = '.ctx-menu__backdrop, .card-picker-root, [data-menu-panel]';

/** The control (or focusable card) under a point, below the menu's own
 *  layers. Read in a layout effect, not during render. */
function focusableAt(x: number, y: number): HTMLElement | null {
  const below = document
    .elementsFromPoint?.(x, y)
    ?.find((el) => el instanceof Element && !el.closest(OWN_LAYERS));
  return below?.closest<HTMLElement>(FOCUSABLE_HOST) ?? null;
}

/** The menu's own row or card, when it is focusable or holds a control. */
function ownFocusable(target: Element | null | undefined): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.matches(FOCUSABLE_HOST)
    ? target
    : target.querySelector<HTMLElement>(FOCUSABLE_HOST);
}

export interface CtxMenuShellProps {
  /** Anchor (pointer position, or the card's center for keyboard opens). */
  x: number;
  y: number;
  /** Which corner of the floating menu sits on (x, y). `top-start` (the
   *  default) is a pointer's menu, opening down and right from the click.
   *  `bottom-end` opens up and to the left of a button at the bottom of the
   *  screen: pass the button's top-right corner. */
  origin?: 'top-start' | 'bottom-end';
  /** Dialog / menu accessible name and the sheet variant's visible title. */
  title: string;
  /** `floating` = cursor-anchored popover clamped to the safe viewport
   *  (desktop); `sheet` = the shared bottom sheet (narrow viewports). */
  variant: 'floating' | 'sheet';
  /** Changes whenever the caller swaps what it renders inside (e.g. a menu
   *  drilling into a submenu page): the floating variant re-clamps to the new
   *  height, and focus moves to the new content's first control. */
  contentKey?: string;
  /** A selector for the control that takes focus in place of the first, as
   *  the menu opens or its content changes: a drilled-in submenu's Back lands
   *  on the row that opened it. */
  focusSelector?: string;
  /** The control that opened this menu — Escape/Tab return focus there. Omit
   *  for a pointer-opened menu (a right-click has no button to return to);
   *  focus then returns to whatever was focused before the menu opened. */
  triggerRef?: RefObject<HTMLElement | null>;
  /** The item the menu acts on (a card's row or tile). It carries
   *  `data-menu-open` while the menu is up: the ring that says which card this
   *  is, and in the deck's stacks the reason the card stays fanned out once
   *  the backdrop takes the pointer's hover away from it. */
  target?: Element | null;
  onClose(): void;
  children: ReactNode;
}

/**
 * The chrome shared by every pointer-anchored card menu: backdrop, clamped
 * floating popover or bottom sheet, Escape, body-scroll lock, and initial
 * focus into the first control so a keyboard-opened menu is immediately
 * operable. Items are the caller's.
 *
 * Lived in `playtest/components/` until 2026-09-21, when the deck view's card
 * menu needed the same chrome. Nothing about it was playtest-specific, so it
 * moved to `components/shared/` rather than being copied. Its CSS came with
 * it (see CtxMenuShell.css) because playtest.css is a page-chunk stylesheet
 * the deck view never loads.
 *
 * Arrow keys, Home/End and Escape run on the same `useMenuKeyboard` hook
 * every other menu in the app uses (2026-09-27, T157) — this shell used to be
 * the one place that had none of it (a plain card menu) or its own
 * hand-rolled copy (the table's flyouts). `scopeSelector: '[data-menu-panel]'`
 * keeps a caller's own panel-scoped navigation (TableContextMenu's flyouts:
 * Up/Down walk only the open submenu, never the root behind it) working
 * without this shell knowing anything about submenus; a flat menu (DeckCardMenu)
 * has no such attribute, so navigation spans the whole panel as normal.
 */
export function CtxMenuShell({
  x,
  y,
  origin = 'top-start',
  title,
  variant,
  contentKey,
  focusSelector,
  triggerRef,
  target,
  onClose,
  children,
}: CtxMenuShellProps) {
  useEffect(() => markMenuTarget(target), [target]);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef<HTMLDivElement | null>(null);
  const [clamped, setClamped] = useState<{ left: number; top: number } | null>(null);
  // A right-click (or a table/pile menu) opens with no trigger button to
  // return focus to on close — fall back to whatever had focus beforehand,
  // the same as a modal would. Read once, on the first render, which by then
  // is after the click that opened the menu, so document.activeElement is
  // still the opener's.
  // A press that focused no control leaves focus on <body> (a long-press) or
  // on a container (a right-click on a row's mana cost focuses <main>), and
  // closing dropped it there: the next Tab started at the top of the page
  // (overlay audit P3-2, P3-6). Then a fallback is picked, and `unfocused`
  // records that it had to. The fallback is the menu's own row or card, else (a floating menu) the
  // control under the anchor, else the container that had focus. The point
  // is looked up in a layout effect below, not here: render reads no layout.
  const [{ initial, unfocused }] = useState(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.matches(FOCUSABLE_HOST))
      return { initial: el, unfocused: false };
    return {
      initial:
        ownFocusable(target) ?? (el instanceof HTMLElement && el !== document.body ? el : null),
      unfocused: true,
    };
  });
  const fallbackTriggerRef = useRef<HTMLElement | null>(initial);
  const [anchor] = useState<[number, number] | null>(() =>
    variant === 'floating' ? [x, y] : null
  );
  useLayoutEffect(() => {
    if (!unfocused || !anchor || ownFocusable(target)) return;
    const under = focusableAt(anchor[0], anchor[1]);
    if (under) fallbackTriggerRef.current = under;
  }, [unfocused, anchor, target]);

  // Escape belongs to the menu layer (useMenuKeyboard below), which sits above
  // this sheet's own layer.
  const { isClosing, beginClose, onAnimationEnd } = useSheetExit(
    onClose,
    'binder-sheet-slide-out',
    {
      escape: false,
      // The sheet's own focus trap hands focus back on unmount, after the
      // menu has. It reads its opener itself (what had focus, or a menu row's
      // return anchor); it is told only when that was nothing focusable, or
      // it would hand focus to the page after the menu had placed it.
      returnTo: !triggerRef && unfocused ? fallbackTriggerRef : undefined,
    }
  );

  useLockBodyScroll();

  // The floating menu is not a dialog, but the backdrop under it takes every
  // pointer, so the page behind is as unreachable as behind a modal. Say so:
  // `inert` takes it out of the tab order and the accessibility tree, and out
  // of axe's target-size check, which otherwise fails a control the open menu
  // happens to cover ("partially obscured", the table's +1 life button under a
  // card menu on a phone, nightly journey 2026-11-02). Declared BEFORE
  // useMenuKeyboard on purpose: effect cleanups run in declaration order, so
  // the page is live again by the time that hook hands focus back to the
  // opener. The sheet variant is aria-modal already, which axe honors itself.
  const releaseInert = useBackgroundInert(variant === 'floating', menuRef);

  const { closeAndReturnFocus } = useMenuKeyboard({
    open: true,
    // Keys and outside presses close, then focus the opener in the same tick,
    // before React unmounts this: the page has to be live for that focus to land.
    onClose: () => {
      releaseInert();
      (variant === 'sheet' ? beginClose : onClose)();
    },
    panelRef: variant === 'floating' ? menuRef : sheetRef,
    triggerRef: triggerRef ?? fallbackTriggerRef,
    itemSelector: ITEM_SELECTOR,
    scopeSelector: '[data-menu-panel]',
    // A press on the backdrop is not an outside press: the backdrop's own
    // click closes and hands focus back, after the whole tap. Closed on
    // pointerdown instead, the menu was gone by the time the tap's mousedown
    // landed, and that focused the page under it (`main`) over the opener.
    ignoreSelector: '.ctx-menu__backdrop, .card-picker-backdrop',
    // The sheet is a real modal (aria-modal="true"): Tab should stay inside
    // it, never close it. The floating popover is role="menu", not a dialog,
    // so Tab closing and handing focus back to the trigger is the right menu
    // behavior (matches OverflowMenu et al).
    dialog: variant === 'sheet',
    modal: variant === 'sheet',
  });

  useEffect(() => {
    if (variant !== 'floating') return;
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const safe = getSafeViewport();
    const ax = origin === 'bottom-end' ? x - rect.width : x;
    const ay = origin === 'bottom-end' ? y - rect.height : y;
    const left = Math.max(MENU_MARGIN, Math.min(ax, safe.right - rect.width - MENU_MARGIN));
    const top = Math.max(MENU_MARGIN, Math.min(ay, safe.bottom - rect.height - MENU_MARGIN));
    setClamped({ left, top });
  }, [x, y, origin, variant, contentKey]);

  // Keyboard-opened menus land with nothing focused unless something moves
  // focus in; a pointer open leaves focus where it was, which is fine since
  // the pointer is on the menu. `visibility: hidden` (floating, pre-clamp)
  // can't take focus, so wait for `clamped` on that variant.
  useEffect(() => {
    if (variant === 'floating' && !clamped) return;
    const container = variant === 'floating' ? menuRef.current : itemsRef.current;
    const named = focusSelector ? container?.querySelector<HTMLElement>(focusSelector) : null;
    (
      named ??
      container?.querySelector<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'
      )
    )?.focus();
  }, [variant, clamped, contentKey, focusSelector]);

  if (variant === 'sheet') {
    return createPortal(
      <div className="card-picker-root">
        {/* The backdrop fully covers the root (both `inset: 0`), so it — not
            root — is what a "click outside the sheet" actually lands on. */}
        <div className="card-picker-backdrop" role="presentation" onClick={closeAndReturnFocus} />
        <div
          ref={sheetRef}
          className={`card-picker-sheet ctx-menu-sheet${isClosing ? ' is-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onAnimationEnd={onAnimationEnd}
        >
          <div className="card-picker-handle" aria-hidden />
          <div className="card-picker-header">
            <h2 className="card-picker-title">{title}</h2>
          </div>
          <div className="ctx-menu-items" ref={itemsRef}>
            {children}
          </div>
          <div className="card-picker-footer">
            <Button onClick={closeAndReturnFocus}>Close</Button>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <>
      <div
        className="ctx-menu__backdrop"
        // The one sibling that must stay live: it is what a click outside lands on.
        data-inert-exempt
        role="presentation"
        // The same way out as Escape: close, then focus the opener. Closed
        // bare, focus fell to the page (`main`) once the menu unmounted.
        onClick={closeAndReturnFocus}
        // A right-click outside the menu is a right-click on whatever is under
        // the backdrop, as in every desktop menu: this one closes and that
        // element's own menu opens. The backdrop used to swallow it, so a
        // second menu took a left-click to dismiss the first. The close is
        // flushed first so a menu of the same kind (card to card) mounts
        // fresh, not with the last card's open submenu or half-typed P/T.
        onContextMenu={(e) => {
          e.preventDefault();
          const { clientX, clientY } = e;
          const below = document
            .elementsFromPoint(clientX, clientY)
            .find((el) => el !== e.currentTarget);
          flushSync(onClose);
          below?.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX,
              clientY,
            })
          );
        }}
      />
      <div
        ref={menuRef}
        className="ctx-menu ctx-menu-items"
        style={{
          left: clamped?.left ?? x,
          top: clamped?.top ?? y,
          visibility: clamped ? 'visible' : 'hidden',
        }}
        role="menu"
        aria-label={title}
      >
        {children}
      </div>
    </>,
    document.body
  );
}
