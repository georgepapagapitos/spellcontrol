import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { joinClasses } from '@/lib/util/join-classes';
import { withoutTryAgain } from './load-error-copy';

interface Props {
  /** One plain sentence naming what failed ("Couldn't load your friends.").
   *  No "Try again": the Retry button says it. A string message passed
   *  through from a shared error (`describeHttpFailure`, the Scryfall and
   *  import clients) has its closing "try again" clause trimmed when there
   *  is a Retry (`withoutTryAgain`). */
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
  /** `partial`: the section loaded and only a part of it failed (an image,
   *  the other printings). The message is a polite status, not an alert;
   *  the strip and its Retry look the same. */
  tone?: 'failed' | 'partial';
  /** Placement only (a margin in the host's own sheet), never a new look. */
  className?: string;
}

/*
 * Keyboard focus across a retry. Retry removes the button from the page on
 * most hosts (the strip gives way to a skeleton) and, on an inline host that
 * retries in place, when the load succeeds. Either way focus fell to <body>,
 * and a keyboard or screen-reader user was thrown back to the top of the page
 * (E1164 review). So the click remembers the strip's ancestors and watches
 * the page until the retry settles: whenever focus lands on <body>, it moves
 * to the smallest region still on the page that held the strip, or to that
 * region's heading. A page-level region (one holding the page's h1) gives its
 * h1 instead, so Tab continues inside the page rather than from the site nav.
 * If the load fails again, the new strip puts focus back on its Retry. One
 * mechanism, so no host has to manage it.
 *
 * The watch ends when the retry settles, when the user moves focus, after 30
 * seconds, on a route change, and when the strip's scope (its dialog, or
 * <main>) leaves the page: none of those is this retry's result, so a hop
 * then would land on another page or behind a closed dialog. Only a strip in
 * the retried strip's own region counts as that retry failing again (the
 * nearest of its ancestors still on the page); a strip that fails elsewhere
 * on the page leaves focus alone.
 */
const RETRY_WINDOW_MS = 30_000;
interface PendingRetry {
  anchors: HTMLElement[];
  at: number;
  button: HTMLElement;
  /** The route the retry was pressed on. */
  path: string;
  /** The dialog or <main> holding the strip. */
  scope: HTMLElement | null;
  target?: HTMLElement;
}
let pendingRetry: PendingRetry | null = null;

/** The retry can no longer be the reason focus moves. */
function isStale(pending: PendingRetry): boolean {
  return (
    Date.now() - pending.at > RETRY_WINDOW_MS ||
    window.location.pathname !== pending.path ||
    (pending.scope !== null && !pending.scope.isConnected)
  );
}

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

const HEADINGS = 'h2, h3, h4, h5, h6';

/** Where focus goes once the strip's button has left the page. */
function focusTarget(anchors: HTMLElement[]): HTMLElement | null {
  const region = anchors.find((a) => a.isConnected);
  const pageHeading = document.querySelector<HTMLElement>('main h1, h1');
  if (!region) return pageHeading;
  // A page-level container (it holds the page's h1, or is <main>): the h1,
  // so Tab goes on inside the page.
  const h1 = region.querySelector<HTMLElement>('h1');
  if (h1) return h1;
  if (region.tagName === 'MAIN') return pageHeading ?? region;
  return region.querySelector<HTMLElement>(HEADINGS) ?? region;
}

function watchFocus(pending: PendingRetry): void {
  const check = () => {
    if (pendingRetry !== pending || isStale(pending)) {
      observer.disconnect();
      if (pendingRetry === pending) pendingRetry = null;
      return;
    }
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (!lost) {
      // Still on Retry (an inline host retrying in place) or on the hop
      // target: keep watching. Anywhere else, the user moved on.
      if (active !== pending.button && active !== pending.target) {
        observer.disconnect();
        pendingRetry = null;
      }
      return;
    }
    const next = focusTarget(pending.anchors);
    if (!next) return;
    pending.target = next;
    hop(next);
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  // After the host's re-render has committed, in case nothing mutates.
  setTimeout(check, 0);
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
export function LoadError({
  message,
  onRetry,
  retrying = false,
  retryLabel,
  tone = 'failed',
  className,
}: Props) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Each failure after a retry in place mounts a fresh live region, so the
  // same message is announced again; an unchanged node would stay silent.
  const [failures, setFailures] = useState(0);
  const wasRetrying = useRef(retrying);

  // A strip that mounts (or stops retrying in place) inside the region of a
  // pending retry is that retry failing again: focus goes back to Retry. Only
  // while focus is still where the retry left it, so a user who moved on is
  // never pulled back.
  useEffect(() => {
    if (wasRetrying.current && !retrying) setFailures((n) => n + 1);
    wasRetrying.current = retrying;
    const pending = pendingRetry;
    const button = buttonRef.current;
    if (retrying || !pending || !button) return;
    if (isStale(pending)) {
      pendingRetry = null;
      return;
    }
    // The retried strip's region: the nearest of its ancestors still on the
    // page. Every ancestor up to <body> would match any strip anywhere.
    const region = pending.anchors.find((a) => a.isConnected);
    const inRegion = pending.button === button || !region || region.contains(button);
    if (!inRegion) return;
    const active = document.activeElement;
    const untouched =
      !active ||
      active === document.body ||
      active === pending.target ||
      active === pending.button ||
      active === button;
    pendingRetry = null;
    if (untouched) button.focus();
  }, [retrying]);

  const handleRetry = () => {
    if (retrying) return;
    const button = buttonRef.current;
    if (button && document.activeElement === button) {
      const pending: PendingRetry = {
        anchors: anchorsOf(button),
        at: Date.now(),
        button,
        path: window.location.pathname,
        scope: button.closest<HTMLElement>('[role="dialog"], main'),
      };
      pendingRetry = pending;
      watchFocus(pending);
    }
    onRetry?.();
  };

  return (
    <div className={joinClasses('load-error', className)}>
      {/* The live region is the message alone, so "Retrying…" on the button
          does not re-announce the strip. A partial failure is polite. */}
      <span key={failures} role={tone === 'partial' ? 'status' : 'alert'}>
        {onRetry && typeof message === 'string' ? withoutTryAgain(message) : message}
      </span>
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
