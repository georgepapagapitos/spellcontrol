import { useContext } from 'react';
import { useLocation } from 'react-router-dom';
import { NavPendingContext } from './nav-pending-context';

/** NavLink's own match: the path itself or anything under it. */
function under(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * How a nav link looks while a navigation is under way. Selection follows the
 * destination at once. `aria-current` is not this hook's business: it stays on
 * the page that is showing until the next one is.
 */
export function useNavHighlight() {
  const pending = useContext(NavPendingContext);
  const { pathname } = useLocation();
  return {
    /** The path the app is heading to, while that page isn't showing. */
    pending,
    selected: (...to: string[]) => to.some((t) => under(pending ?? pathname, t)),
    /** Invisible until the page takes noticeably long (CSS delay). */
    spinner: (...to: string[]) =>
      pending !== null && to.some((t) => under(pending, t)) ? (
        <span className="spinner nav-pending" aria-hidden="true" />
      ) : null,
    /** Tapping the tab already being loaded must not stack a second history entry. */
    replace: (to: string) => (pending === to ? true : undefined),
  };
}
