import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLockBodyScroll } from '@/lib/overlays/use-lock-body-scroll';
import {
  captureOpener,
  focusInto,
  hasOpenSurface,
  restoreFocus,
  trapTab,
  useOverlayLayer,
} from '@/lib/overlays/overlay-layer';

interface Props {
  onClose: () => void;
  /** id of an element inside the modal that labels it (sets aria-labelledby). */
  labelledBy?: string;
  /** id of the element inside that describes it (sets aria-describedby). */
  describedBy?: string;
  /** Static aria-label, used when there is no visible title element to reference. */
  label?: string;
  /** Class for the inner dialog container. Defaults to `choice-dialog`. */
  className?: string;
  /** Optional class for the backdrop/root layer. */
  backdropClassName?: string;
  /** Disable closing on backdrop click or Escape. Used when work is in flight. */
  dismissable?: boolean;
  /** Runs once when a close the modal owns (Escape, backdrop, Back) starts,
   *  before its exit plays. A close from the dialog's own buttons calls the
   *  parent directly and never passes through here. */
  onCloseStart?: () => void;
  /** Asked before a close the modal owns (Escape, backdrop, Back). Return false
   *  to stay open, e.g. to ask about unsaved edits (`useDiscardGuard`). */
  canDismiss?: () => boolean;
  children: ReactNode;
}

/**
 * Shared modal primitive: renders the standard `modal-backdrop` + dialog
 * container, locks body scroll, and closes on Escape / backdrop click.
 *
 * Keeps the existing CSS class names so per-dialog styling (`choice-dialog`,
 * `modal card-edit-dialog`, etc.) is unchanged — pass via `className`.
 *
 * Motion (STYLE_GUIDE § Motion, pattern 3): the backdrop/panel entrance is
 * pure CSS on `.modal-backdrop` / its `[role='dialog']` child. Dismissals
 * the modal itself owns (Escape, backdrop click) play a 120ms exit first —
 * `beginClose` adds `.is-closing` and defers `onClose` until the panel's
 * `modal-panel-out` animation finishes (mirrors `useSheetExit`, including
 * the reduced-motion bail-out: no animation to wait on → close at once).
 * Closes initiated by the dialog's own buttons call the parent's close
 * handler directly and unmount immediately, exactly as before.
 *
 * Focus: on open, focus moves to the first focusable element (or the panel
 * itself — it carries tabindex={-1} as a fallback); an `autoFocus` child
 * wins because it focuses before the effect runs. Tab / Shift+Tab wrap
 * within the dialog so `aria-modal` is actually true. On unmount, focus
 * returns to whatever was focused before the modal opened.
 */
export function Modal({
  onClose,
  labelledBy,
  describedBy,
  label,
  className = 'choice-dialog',
  backdropClassName,
  dismissable = true,
  onCloseStart,
  canDismiss,
  children,
}: Props) {
  useLockBodyScroll();

  // A modal opened from inside a sheet (a confirm raised by its footer, say)
  // must paint above it. Sheets sit at --z-overlay and a plain modal at
  // --z-modal, under them, so this used to be an opt-in class each caller had
  // to remember; the import-history delete confirm forgot it and opened
  // behind its own sheet. Decided once, on mount, from the layer stack.
  const [overSurface] = useState(hasOpenSurface);

  const panelRef = useRef<HTMLDivElement>(null);
  const [isClosing, setIsClosing] = useState(false);
  // Ref guard so a double-trigger (e.g. Escape + backdrop click in the same
  // frame) can't start two exits / fire onClose twice before the state
  // re-render lands. Mirrors use-sheet-exit.
  const closingRef = useRef(false);
  // Latest props in refs so the document/back-button listeners below register
  // once. Callers pass inline arrows, and re-subscribing per render swapped
  // the keydown listener out mid-dispatch whenever an earlier listener
  // re-rendered the tree (the deck editor's hint strip did exactly that) —
  // a listener removed during dispatch never fires, so Escape was lost. See
  // use-escape-key.ts.
  const onCloseRef = useRef(onClose);
  const dismissableRef = useRef(dismissable);
  const onCloseStartRef = useRef(onCloseStart);
  const canDismissRef = useRef(canDismiss);
  useEffect(() => {
    canDismissRef.current = canDismiss;
    onCloseRef.current = onClose;
    dismissableRef.current = dismissable;
    onCloseStartRef.current = onCloseStart;
  }, [onClose, dismissable, onCloseStart, canDismiss]);

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

  /** False when `canDismiss` refused and the modal stays. */
  const beginClose = useCallback(() => {
    if (closingRef.current) return true;
    if (canDismissRef.current?.() === false) return false;
    closingRef.current = true;
    onCloseStartRef.current?.();
    // Reduced motion: the exit keyframe is neutralized in CSS, so the
    // animationend below would never fire — close immediately instead of
    // leaving the dialog stuck.
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return true;
    }
    setIsClosing(true);
    return true;
  }, []);

  const onAnimationEnd = useCallback((e: React.AnimationEvent) => {
    // Ignore the entrance keyframes (and any descendant animation that
    // bubbles up) — only the panel's exit should unmount.
    if (closingRef.current && e.animationName === 'modal-panel-out') onCloseRef.current();
  }, []);

  // Same gate Escape/backdrop already apply: a `dismissable={false}` modal
  // (work in flight) doesn't close on Back either — and reporting that
  // refusal back (E481) is what keeps the NEXT Back intercepted too, instead
  // of silently falling through to real page navigation one press at a time.
  const dismissViaBack = useCallback(() => {
    if (!dismissableRef.current) return false;
    return beginClose();
  }, [beginClose]);

  // Shared with every sheet on `useSheetExit` — a confirm dialog opening on
  // top of a sheet must be the one that answers Escape / hardware back, and
  // one Back press closes this dialog through the same path Escape does
  // (overlay-layer.ts's shared history integration, E481).
  const { isTopmost } = useOverlayLayer(true, dismissViaBack);

  // Captured during THIS component's render, which happens before any child
  // mounts. Reading it in the mount effect instead was too late whenever the
  // dialog had an `autoFocus` child: `autoFocus` is applied as the DOM node is
  // inserted, so by the time effects ran, `document.activeElement` was already
  // that child. The modal then "restored" focus to its own input — which the
  // close had just unmounted, failing the isConnected check — and the user was
  // dropped on <body>. Measured on the binder editor, whose name field
  // autofocuses; it affects every autoFocus dialog on this primitive.
  const prevFocusedRef = useRef<HTMLElement | null>(captureOpener());

  useEffect(() => {
    // Move focus into the dialog so Tab starts inside it. An autoFocus
    // child has already focused itself by the time this effect runs —
    // focusInto's contains() check leaves it alone.
    if (panelRef.current) focusInto(panelRef.current);

    const prevFocused = prevFocusedRef.current;
    return () => {
      // Restore focus to whatever was focused before the modal opened, so
      // keyboard / screen-reader users aren't dropped at the top of the page
      // when it closes. (Runs after the exit animation — unmount is what
      // ends a close.)
      restoreFocus(prevFocused);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Only the topmost overlay handles keys — see useOverlayLayer.
      if (!isTopmost()) return;
      if (e.key === 'Escape') {
        // An inline picker that closed its own list claimed this key (see
        // useSheetExit, which applies the same rule to sheets).
        if (e.defaultPrevented) return;
        if (dismissableRef.current) beginClose();
        return;
      }
      if (panelRef.current) trapTab(panelRef.current, e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [beginClose, isTopmost]);

  // Portal to <body>. A modal rendered in place inherits any ancestor's
  // containing block: a deck hero with `container-type: inline-size` traps
  // `position: fixed`, so the share dialog opened clipped inside the hero
  // with its backdrop dimming only that card (STYLE_GUIDE § Responsive:
  // "Floating UI inside any panel must portal to <body>"). Every Modal is a
  // top layer, so every Modal portals.
  const node = (
    <div
      className={`modal-backdrop${overSurface ? ' modal-backdrop--over-sheet' : ''}${
        backdropClassName ? ` ${backdropClassName}` : ''
      }${isClosing ? ' is-closing' : ''}`}
      onClick={
        dismissable
          ? (e) => {
              e.stopPropagation();
              if (e.target === e.currentTarget) beginClose();
            }
          : undefined
      }
      // A press on the backdrop would blur the focused field before an ask
      // could note it, leaving nowhere in the dialog to return focus to.
      onMouseDown={
        canDismiss
          ? (e) => {
              if (e.target === e.currentTarget) e.preventDefault();
            }
          : undefined
      }
      onAnimationEnd={onAnimationEnd}
      role="presentation"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={className}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-label={label}
      >
        {children}
      </div>
    </div>
  );
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}
