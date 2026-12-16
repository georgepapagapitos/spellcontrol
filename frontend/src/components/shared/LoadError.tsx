import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { joinClasses } from '@/lib/util/join-classes';

interface Props {
  /** One plain sentence naming what failed ("Couldn't load your friends.").
   *  No "Try again": the Retry button says it. */
  message: ReactNode;
  /** Ask again. The host swaps this strip for its loading skeleton while the
   *  retry is in flight, then for the content or the strip again; the strip
   *  never sits beside a skeleton or an empty state. Omit only where nothing
   *  can be retried. */
  onRetry?: () => void;
  /** For a host with no skeleton to swap in (an inline panel that refetches
   *  in place): the button disables and reads "Retrying…". */
  retrying?: boolean;
  /** The button's accessible name where several strips share a page
   *  ("Retry loading Discover"); the visible label stays "Retry". */
  retryLabel?: string;
  /** Placement only (a margin in the host's own sheet), never a new look. */
  className?: string;
}

/*
 * Keyboard focus across a retry. Retry swaps this strip for the host's
 * skeleton, which unmounts the button, and focus fell to <body> on every host
 * (E1164 review): a keyboard or screen-reader user was thrown back to the top
 * of the page. So the click remembers the strip's ancestors; once the host has
 * re-rendered, focus goes to the nearest one still on the page (the region the
 * skeleton and then the content render into), or to the page's heading when
 * the content replaces that region too. If the load fails again, the new
 * strip puts focus back on its Retry. One mechanism, so no host has to
 * manage it.
 */
const RETRY_WINDOW_MS = 30_000;
let pendingRetry: { anchors: HTMLElement[]; at: number; target?: HTMLElement } | null = null;

function anchorsOf(el: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) out.push(p);
  return out;
}

/** Focus `el` for this one hop only: focusable, not a tab stop, no ring. */
function hop(el: HTMLElement): void {
  if (!el.hasAttribute('tabindex')) {
    el.setAttribute('tabindex', '-1');
    el.setAttribute('data-retry-focus', '');
    el.addEventListener(
      'blur',
      () => {
        el.removeAttribute('tabindex');
        el.removeAttribute('data-retry-focus');
      },
      { once: true }
    );
  }
  el.focus({ preventScroll: true });
}

function settleFocus(): void {
  const pending = pendingRetry;
  if (!pending) return;
  // Focus is still somewhere real (an inline `retrying` host keeps its
  // button, or the failure already came back and took it): leave it.
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const target = pending.anchors.find((a) => a.isConnected);
  if (!target) return;
  pending.target = target;
  hop(target);
  // A host that renders its loaded content in a new tree (a page that showed
  // only the strip) removes the region too. Focus would fall to <body>
  // again, so it moves on to the page's heading.
  const observer = new MutationObserver(() => {
    const current = pending.target;
    if (pendingRetry !== pending || !current || current.isConnected) return;
    observer.disconnect();
    const now = document.activeElement;
    if (now && now !== document.body && now.isConnected) return;
    const region = pending.anchors.find((a) => a.isConnected);
    const next =
      region?.querySelector<HTMLElement>('h1') ??
      document.querySelector<HTMLElement>('main h1, h1') ??
      region;
    if (!next) return;
    pending.target = next;
    hop(next);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), RETRY_WINDOW_MS);
}

/** Test seam: forget a retry in flight. */
export function _resetLoadErrorFocusForTests(): void {
  pendingRetry = null;
}

/**
 * The one failed-load state (STYLE_GUIDE § Verbs, loading, empty, error): a
 * row with the message and a Retry button, in place of the empty state the
 * list would otherwise claim. Every section or page that failed to LOAD
 * renders it, so a failure looks the same everywhere. The page around it (the
 * nav, a public page's brand bar) is the way out, so the strip carries Retry
 * only. A failed ACTION (a save, a send, a delete) is not this: it is a toast
 * or the form's own error line. Styled by `styles/load-failure-strip.css`
 * (boot CSS); `src/test/load-error-primitive.test.ts` fails on a hand-built
 * copy.
 */
export function LoadError({ message, onRetry, retrying = false, retryLabel, className }: Props) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  // A strip that mounts (or stops retrying in place) inside the region of a
  // pending retry is that retry failing again: focus goes back to Retry. Only
  // while focus is still where the retry left it, so a user who moved on is
  // never pulled back.
  useEffect(() => {
    const pending = pendingRetry;
    const button = buttonRef.current;
    if (retrying || !pending || !button) return;
    if (Date.now() - pending.at > RETRY_WINDOW_MS) {
      pendingRetry = null;
      return;
    }
    const region =
      [pending.target, ...pending.anchors].find((a) => a?.isConnected) ?? document.body;
    if (!region || !region.contains(button)) return;
    const active = document.activeElement;
    const untouched = !active || active === document.body || active === region || active === button;
    pendingRetry = null;
    if (untouched) button.focus();
  }, [retrying]);

  const handleRetry = () => {
    if (retrying) return;
    const button = buttonRef.current;
    if (button && document.activeElement === button) {
      pendingRetry = { anchors: anchorsOf(button), at: Date.now() };
      // After the host's re-render has committed.
      setTimeout(settleFocus, 0);
    }
    onRetry?.();
  };

  return (
    <div className={joinClasses('load-error', className)}>
      {/* The alert is the message alone, so "Retrying…" on the button does
          not re-announce the strip. */}
      <span role="alert">{message}</span>
      {onRetry && (
        <Button
          ref={buttonRef}
          aria-label={retryLabel}
          onClick={handleRetry}
          // aria-disabled, not disabled: a disabled button drops focus to
          // the body while an inline host retries in place.
          aria-disabled={retrying || undefined}
          className="load-error-retry"
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
      )}
    </div>
  );
}
