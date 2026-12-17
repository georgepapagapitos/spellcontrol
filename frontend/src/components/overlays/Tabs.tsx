import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import './Tabs.css';
import { scrollPaddingInline, widerThanBand } from '@/lib/util/strip-focus';
import { useOverflowEdges } from '@/lib/util/use-overflow-edges';
import { Chip } from '@/components/shared/Chip';
import { noteTabFocus, useTabFocusHandoff } from './tab-focus-handoff';

/** A tab's health badge — see {@link TabItem.badge}. */
export interface TabBadge {
  text: string;
  description: string;
  tone?: 'success' | 'warn' | 'err' | 'neutral';
}

export interface TabItem<T extends string> {
  /** Stable id — also used to derive the tab button's DOM id. */
  id: T;
  /** Visible label (text or rich node). */
  label: ReactNode;
  /** Optional pill count badge (e.g. combo counts). `null`/omitted hides it. */
  count?: number | null;
  /**
   * Optional health badge — an already-computed verdict for the tab's own
   * view (a bracket number, a "2 to tune" roll-up), so the strip answers
   * "which view needs attention" without opening anything. `text` is the
   * glanceable form; `description` spells it out and is appended to the tab's
   * accessible name, so a badge is never a bare unexplained number.
   */
  badge?: TabBadge | null;
  /** Optional leading icon. */
  icon?: ReactNode;
  /** Overrides the button's accessible name when the label isn't plain text. */
  ariaLabel?: string;
  /** id of the tabpanel this tab controls (sets aria-controls). */
  controls?: string;
}

interface Props<T extends string> {
  tabs: Array<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  /** Required — names the tablist for assistive tech. */
  ariaLabel: string;
  /** Appended to the wrapper for one-off positioning. */
  className?: string;
  /**
   * `fitted` (default) — tabs share the row equally (the 2-tab combos/analysis
   * look); where a label can't fit its share, tabs take their labels' width and
   * the strip scrolls. `scrollable` — tabs size to content and the strip scrolls
   * horizontally on overflow. `underline` — flat labels with an accent underline tracking the active tab (the
   * page-level "distinct views" switcher, e.g. the deck editor's view bar);
   * scrolls horizontally on overflow.
   */
  variant?: 'fitted' | 'scrollable' | 'underline';
  /**
   * Forwarded to the FIRST tab's button. Lets a parent panel focus the strip
   * when it reveals itself (mirrors the old reveal() → firstButtonRef.focus()).
   */
  firstTabRef?: Ref<HTMLButtonElement>;
}

/**
 * User data inside a tab label (a friend's name): capped at about 12em with an
 * ellipsis, the whole text in its `title` and in the tab's accessible name.
 * Labels the app writes go in bare; only data may truncate.
 */
export function TabData({ children }: { children: string }) {
  return (
    <span className="sc-tab-data" title={children}>
      {children}
    </span>
  );
}

/**
 * Shared tablist primitive extracted from the in-house `.deck-combos-tabs`
 * pattern so every tabbed surface (combos, analysis, the deck-stats surface)
 * decodes keyboard + ARIA the same way and can't drift apart.
 *
 * Implements the WAI-ARIA "tabs with automatic activation" pattern: roving
 * tabindex, ←/→ (and ↑/↓) move + select, Home/End jump to the ends. Selection
 * follows focus. Consumers render the active panel themselves and should give
 * it `role="tabpanel"` + `aria-labelledby={`sc-tab-${activeId}`}`.
 *
 * `BinderTabs.tsx` is a deliberate, permanent exception to this primitive
 * (per-tab reorder/edit/delete has no slot here) — see STYLE_GUIDE.md §
 * "Tabs / view switchers" before extending this component to accommodate it.
 */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  className,
  variant = 'fitted',
  firstTabRef,
}: Props<T>) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  // First paint positions the indicator without animating (no slide-in-from-0).
  const hasPositionedRef = useRef(false);
  const isUnderline = variant === 'underline';

  // Stable key so the layout effect re-measures on tab add/remove without
  // re-running on every render (consumers often pass a fresh `tabs` array).
  const tabKey = tabs.map((t) => t.id).join(' ');

  // UX-207 — sliding underline indicator. A single measured element travels
  // between tabs (translateX + scaleX from a 1px base, so only transform
  // animates — never layout). Re-measured on value change, tab add/remove,
  // and any strip/active-tab resize. Reduced motion jumps instantly via the
  // CSS gate on .sc-tab-indicator.
  useLayoutEffect(() => {
    if (!isUnderline) return;
    const indicator = indicatorRef.current;
    const list = listRef.current;
    if (!indicator || !list) return;

    const position = (animate: boolean) => {
      const btn = list.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
      if (!btn || btn.offsetWidth === 0) {
        // Nothing measurable (empty tabs / display:none strip) — hide; the
        // ResizeObserver re-fires once the strip gets real layout.
        indicator.style.opacity = '0';
        return;
      }
      const next = `translateX(${btn.offsetLeft}px) scaleX(${btn.offsetWidth})`;
      // Unchanged target → bail. This is what keeps the ResizeObserver's
      // initial (no-op) delivery from snapping an in-flight slide to its end.
      if (indicator.style.transform === next && indicator.style.opacity === '1') return;
      if (!animate) {
        // Suppress the transition for this frame only, then restore the
        // stylesheet value so later value-changes still slide.
        indicator.style.transition = 'none';
        requestAnimationFrame(() => {
          indicator.style.transition = '';
        });
      }
      indicator.style.opacity = '1';
      indicator.style.transform = next;
    };

    position(hasPositionedRef.current);
    hasPositionedRef.current = true;

    // Container resize, label/count width changes, late font loads: re-measure
    // and jump (resizes shouldn't slide). Observe EVERY tab, not just the
    // active one — a sibling growing (async health badges popping in, a font
    // swap) shifts the active tab's offsetLeft without resizing it or the
    // full-width strip, which stranded the underline off-center on refresh.
    // Guarded for DOM-less test envs.
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => position(false));
    ro.observe(list);
    list.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach((btn) => ro.observe(btn));
    return () => ro.disconnect();
  }, [isUnderline, value, tabKey]);

  // Every strip scrolls horizontally when its tabs outrun the row (a fitted
  // strip too, since 2026-12-16: one row, never a cut label), and publishes its
  // overflow state as `data-overflow` so the stylesheet can fade the edge
  // that has more tabs behind it. The scrollbar is hidden on these strips,
  // so without the fade a tab running past the edge reads as hard-clipped
  // layout rather than "scroll for more" (the Play page's History tab and the
  // cube workshop's third tab both shipped that way at 320px). Measured on
  // scroll + resize; the attribute only changes when the state does.
  useOverflowEdges(listRef, true, tabKey);

  // Keep the selected tab in view, on mount and on change. scrollLeft rather than
  // scrollIntoView(): the latter walks every scrollable ancestor and would
  // also move `.app-main` (mirrors HubTabsNav).
  useLayoutEffect(() => {
    const list = listRef.current;
    const btn = list?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    if (!list || !btn) return;
    const listBox = list.getBoundingClientRect();
    const btnBox = btn.getBoundingClientRect();
    // Clear of the edge fade: the strip's scroll padding is the fade's width,
    // the same stop lib/util/strip-focus.ts uses for a focused tab, so the two
    // never pull a tab to different places. The start edge is checked first,
    // and a tab wider than the band shows its start: aligning its end ran
    // the label's first letters under the fade ("eywords").
    const pad = scrollPaddingInline(list);
    const startAt = list.scrollLeft + (btnBox.left - listBox.left - list.clientLeft) - pad.start;
    const pastLeft = listBox.left + list.clientLeft + pad.start - btnBox.left;
    const pastRight = btnBox.right - (listBox.left + list.clientLeft + list.clientWidth - pad.end);
    if (pastLeft > 0.5 || widerThanBand(btn, list)) {
      if (Math.abs(list.scrollLeft - Math.max(0, startAt)) > 0.5) {
        list.scrollLeft = Math.max(0, startAt);
      }
    } else if (pastRight > 0.5) list.scrollLeft += pastRight;
  }, [value, tabKey]);

  // A strip whose tabs are routes remounts on a change: take the focus the key
  // press moved (see tab-focus-handoff).
  useTabFocusHandoff(ariaLabel ?? '', value, () => {
    const idx = tabs.findIndex((t) => t.id === value);
    btnRefs.current[idx]?.focus({ preventScroll: true });
  });

  const focusSelect = (rawIdx: number) => {
    if (tabs.length === 0) return;
    const idx = ((rawIdx % tabs.length) + tabs.length) % tabs.length;
    const next = tabs[idx];
    if (!next) return;
    noteTabFocus(ariaLabel ?? '', next.id);
    onChange(next.id);
    // Move focus to the newly-selected tab so keyboard users track selection.
    btnRefs.current[idx]?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault();
        focusSelect(idx + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault();
        focusSelect(idx - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusSelect(0);
        break;
      case 'End':
        e.preventDefault();
        focusSelect(tabs.length - 1);
        break;
    }
  };

  return (
    <div
      ref={listRef}
      className={`sc-tabs sc-tabs--${variant}${className ? ` ${className}` : ''}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {tabs.map((t, i) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            ref={(el) => {
              btnRefs.current[i] = el;
              if (i === 0 && firstTabRef) {
                if (typeof firstTabRef === 'function') firstTabRef(el);
                else (firstTabRef as React.MutableRefObject<HTMLButtonElement | null>).current = el;
              }
            }}
            type="button"
            role="tab"
            id={`sc-tab-${t.id}`}
            aria-selected={selected}
            aria-controls={t.controls}
            aria-label={t.ariaLabel}
            tabIndex={selected ? 0 : -1}
            className={`sc-tab${selected ? ' active' : ''}`}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.icon}
            <span className="sc-tab-label">{t.label}</span>
            {typeof t.count === 'number' && (
              <span className="sc-tab-count" aria-hidden>
                {t.count}
              </span>
            )}
            {t.badge && (
              <>
                <Chip className="sc-tab-badge" tone={t.badge.tone ?? 'neutral'} aria-hidden>
                  {t.badge.text}
                </Chip>
                {/* Inside the button, so the badge joins the tab's accessible
                    name instead of reading as a stray number. */}
                <span className="sr-only">, {t.badge.description}</span>
              </>
            )}
          </button>
        );
      })}
      {/* Decorative sliding underline — the buttons carry all the semantics. */}
      {isUnderline && <span ref={indicatorRef} className="sc-tab-indicator" aria-hidden="true" />}
    </div>
  );
}
