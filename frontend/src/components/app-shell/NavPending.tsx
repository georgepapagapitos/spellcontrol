import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { onHistoryChange } from '@/lib/util/history-changes';
import { hubTitle } from '@/lib/util/hub-titles';
import { NavPendingContext } from './nav-pending-context';

/** How long a page may take before the wait is shown (`--motion-patience`
 *  matches) and announced. Quicker than this shows nothing. */
export const NAV_SLOW_MS = 400;

/**
 * Knows where the app is heading while the page there is still loading, so the
 * nav can select the tapped tab at once (`useNavHighlight`). It says the wait
 * aloud only when it gets long.
 *
 * A provider around the shell rather than state in it: an update here must
 * re-render the nav alone, not the page being left.
 */
export function NavPendingProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => onHistoryChange(() => setTarget(window.location.pathname)), []);
  const pending = target !== null && target !== pathname ? target : null;

  // Written to the DOM, not to state: a second update while a heavy page is
  // rendering would throw that render away and start it again.
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = status.current;
    if (!el || !pending) return;
    const timer = window.setTimeout(() => {
      el.textContent = `Loading ${hubTitle(pending) ?? 'page'}`;
    }, NAV_SLOW_MS);
    return () => {
      window.clearTimeout(timer);
      el.textContent = '';
    };
  }, [pending]);

  return (
    <NavPendingContext.Provider value={pending}>
      {children}
      <div ref={status} className="sr-only" aria-live="polite" data-nav-status />
    </NavPendingContext.Provider>
  );
}
