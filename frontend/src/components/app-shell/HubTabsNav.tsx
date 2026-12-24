import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useNavHighlight } from './use-nav-highlight';
import { formatCount } from '@/lib/util/format-count';
import './HubTabsNav.css';

export interface HubTab {
  to: string;
  label: string;
  /** A shorter label shown on a narrow phone (under 600px), so a five-tab
   *  strip leaves the last tab peeking past the edge fade instead of hidden
   *  under it. The accessible name stays `label`. */
  shortLabel?: string;
  /** Caller derives this from the live pathname — exact vs prefix match differs
   *  per tab, so the rule stays with the hub that owns the routes. */
  active: boolean;
  /** Count chip. Omitted or 0 renders no chip. */
  count?: number;
  /** Plural noun for the count's screen-reader label, e.g. "cards" → "12 cards". */
  countNoun?: string;
  /** Something is running on this tab (a game in progress): a dot beside the
   *  label, and this text read after it, e.g. "game in progress". */
  live?: string;
}

/**
 * The in-page section nav shared by the Collection hub (Cards / Binders /
 * Lists / Combos / Sets), the Decks hub (My Decks / Discover / Saved / Cube),
 * and the social hub (Friends / Trades / Pods).
 *
 * Both hubs hand-rolled the same `<nav>` + `<Link className={active ? … : …}
 * aria-current={…}>` block, five and three times over, which meant any fix to
 * the strip had to be made twice and the `aria-current` wiring was restated at
 * every tab.
 *
 * The nav-pill look here is deliberate and guide-mandated, not drift:
 * STYLE_GUIDE § Tabs / view switchers reserves it for real route navigation and
 * names the Collection hub as the reference. A page-level "distinct views"
 * switcher is a different control — use the `underline` variant of Tabs.tsx —
 * and an exclusive-value picker is a third thing again (native radios).
 *
 * The strip is the SECOND nav tier, though, so its current tab is marked with
 * an accent underline rather than the header's cover dye — two dyed tabs
 * stacked gave a parent and its child the same weight. See the
 * `.collection-hub-tabs .site-nav-link.active` rule in `styles/responsive-nav.css`.
 */
export function HubTabsNav({ ariaLabel, tabs }: { ariaLabel: string; tabs: HubTab[] }) {
  const navRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLAnchorElement>(null);
  const highlight = useNavHighlight();
  // A tab being loaded is selected at once; a navigation that leaves the strip
  // keeps the current one.
  const heading = tabs.find((t) => t.to === highlight.pending)?.to;
  const isSelected = (t: Pick<HubTab, 'to' | 'active'>) => (heading ? t.to === heading : t.active);
  // Re-run on anything that moves the tabs, not just the route. The count
  // chips ("12K") arrive ASYNC — they widen the strip after first paint and
  // pushed the active tab back out of view when this only keyed on the route.
  const layoutKey = tabs
    .map((t) => `${t.to}:${isSelected(t) ? 1 : 0}:${t.count ?? ''}:${t.live ?? ''}`)
    .join('|');

  // Keep the current tab visible. The strip is a horizontal scroller
  // (`overflow-x: auto`) and nothing was scrolling it, so on a 360px phone the
  // Collection hub's own active tab could sit half-clipped past the right edge
  // — you couldn't see which section you were in.
  //
  // scrollLeft, not scrollIntoView(): the strip is `position: sticky`, and
  // scrollIntoView walks EVERY scrollable ancestor, so it would also yank
  // `.app-main` (the app's only real scroll region) on each route change.
  useEffect(() => {
    const nav = navRef.current;
    const el = activeRef.current;
    if (!nav || !el) return;
    const navBox = nav.getBoundingClientRect();
    const elBox = el.getBoundingClientRect();
    // Rect deltas rather than offsetLeft — independent of which ancestor
    // happens to be the offsetParent.
    const pad = 16;
    const pastRight = elBox.right - navBox.right;
    const pastLeft = navBox.left - elBox.left;
    if (pastRight > 0) {
      // Land on a tab boundary: the first tab that, placed at the edge fade,
      // still leaves the active one whole. Scrolling by the bare overshoot
      // left the strip's first visible tab cut mid-word ("INDERS") at the
      // left edge, which reads as clipped text, not "more this way".
      const need = nav.scrollLeft + pastRight + pad;
      const startOf = (l: Element) =>
        l.getBoundingClientRect().left - navBox.left + nav.scrollLeft - pad;
      const starts = [...nav.querySelectorAll<HTMLElement>('.site-nav-link')].map(startOf);
      // Never past the active tab's own start: a tab wider than the strip (a
      // long label at 200% text) can't show whole, so it shows its start
      // rather than scrolling clean off the left edge.
      nav.scrollLeft = Math.min(starts.find((s) => s >= need - 1) ?? need, startOf(el));
    } else if (pastLeft > 0) nav.scrollLeft -= pastLeft + pad;
  }, [layoutKey]);

  return (
    <nav className="collection-hub-tabs" aria-label={ariaLabel} ref={navRef}>
      {tabs.map(({ to, label, shortLabel, active, count, countNoun, live }) => (
        <Link
          key={to}
          to={to}
          replace={highlight.replace(to)}
          ref={isSelected({ to, active }) ? activeRef : undefined}
          className={isSelected({ to, active }) ? 'site-nav-link active' : 'site-nav-link'}
          aria-current={active ? 'page' : undefined}
          // One string, so the name reads "Local, game in progress"; a
          // visually hidden suffix computes as "Local , game in progress".
          aria-label={live ? `${label}, ${live}` : shortLabel ? label : undefined}
        >
          {shortLabel ? (
            <>
              <span className="hub-tab-label-full">{label}</span>
              <span className="hub-tab-label-short" aria-hidden="true">
                {shortLabel}
              </span>
            </>
          ) : (
            <span>{label}</span>
          )}
          {live && <span className="site-nav-dot" aria-hidden="true" />}
          {heading === to && <span className="spinner nav-pending" aria-hidden="true" />}
          {count !== undefined && count > 0 && (
            <span
              className="site-nav-count"
              aria-label={countNoun ? `${count} ${countNoun}` : String(count)}
              role="img"
            >
              {formatCount(count)}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
