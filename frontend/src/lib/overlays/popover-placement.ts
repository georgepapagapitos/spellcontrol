/**
 * Pure placement math for anchored floating surfaces (dropdowns, popovers, menus).
 *
 * All surfaces that open anchored to a trigger element use this to decide
 * where to position their portaled panel. The math is DOM-free and fully
 * unit-testable. Converged surfaces (all portal to <body>):
 * *   InfoTip, SelectMenu, OverflowMenu, CardRowMenu, FilterPopover,
 *   DeckFiltersPopover, SortPopover, Legend, CtxMenuShell (the playtest and
 *   deck card menus),
 *   MobileZonesPanel (playtest), DeckDisplay ToolbarPopover, CardSlot tooltip.
 *
 * Policy
 * ------
 *   Prefer opening BELOW the trigger, right-aligned (for most menus) or
 *   left-aligned (for sort/filter popovers that open wide). Flip ABOVE when
 *   there is not enough room below. Clamp so the panel never escapes the safe
 *   viewport on any edge.
 *
 * Safe viewport
 * -------------
 *   "On-screen" is not the raw viewport — it's the visible area after
 *   subtracting sticky chrome:
 *
 *     Top:    sticky site-header on desktop (3.25 rem ≈ 52px), gone on mobile.
 *             Query it live via `getBoundingClientRect()` on `.site-header`.
 *     Bottom: mobile tab-bar (3.5 rem ≈ 56px) at ≤1024px, gone on desktop.
 *             Query it live via `getBoundingClientRect()` on `.mobile-tab-bar`.
 *             Plus `--keyboard-inset` when the on-screen keyboard is up
 *             (the CSS variable is the single source of truth — read it from
 *             `document.documentElement`).
 *     Left/Right: notch safe-area insets, read from `--safe-left`/`--safe-right`
 *             on `<html>` (tokens.css), plus EDGE_PAD as the minimum margin.
 *
 * This file is imported by React components that portal their panels to
 * `<body>` and call `computePopoverPlacement()` in a `useLayoutEffect` after
 * the panel renders.
 */

/** Minimum gap between panel edge and safe-viewport edge (px). */
const EDGE_PAD = 8;

/** Minimum vertical space below trigger to prefer opening downward (px). */
const MIN_BELOW_SPACE = 160;

/** Below this much room on its better side, a panel that is taller than the
 *  room may cover its own trigger rather than show two rows (px): about five
 *  40px rows. A phone on its side has ~175px either side of a mid-screen
 *  trigger, and the collection sort list showed two of its seven options. */
const CRAMPED_ROOM = 200;

export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SafeViewport {
  /** Top of the usable area (px from viewport top), after sticky header. */
  top: number;
  /** Bottom of the usable area (px from viewport top), after bottom nav + keyboard. */
  bottom: number;
  /** Left boundary (px from viewport left). */
  left: number;
  /** Right boundary (px from viewport right). */
  right: number;
}

export interface PopoverSize {
  width: number;
  height: number;
}

/**
 * Alignment preference.
 *   - 'right'  → panel right edge aligns to trigger right edge (default for menus)
 *   - 'left'   → panel left edge aligns to trigger left edge (default for wide panels)
 */
export type PopoverAlign = 'right' | 'left';

/** The resolved CSS fixed-position coordinates for the panel. */
export interface PopoverPlacement {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  /** When true the panel opens above the trigger (for animation transform-origin). */
  opensAbove: boolean;
  /** The room on the side it opens, trigger to safe edge. A panel taller than
   *  this MUST be capped to it (`--panel-room`, see `panelRoomStyle`): the
   *  placement no longer clamps it over its own trigger, so an uncapped one
   *  runs off the edge. */
  maxHeight: number;
}

/**
 * Compute the `position: fixed` coordinates for a popover panel.
 *
 * @param anchor          Trigger element's `getBoundingClientRect()`.
 * @param panel           Rendered panel dimensions (can be estimated before render).
 * @param safe            Safe viewport boundaries (use `getSafeViewport()`).
 * @param align           Horizontal alignment preference ('right' or 'left').
 * @param gap             Vertical gap between trigger and panel edge (px).
 * @param viewportHeight  Raw `window.innerHeight`; pass explicitly for testability.
 * @param viewportWidth   Raw `window.innerWidth`; pass explicitly for testability.
 */
export function computePopoverPlacement(
  anchor: AnchorRect,
  panel: PopoverSize,
  safe: SafeViewport,
  align: PopoverAlign = 'right',
  gap = 6,
  viewportHeight = typeof window !== 'undefined' ? window.innerHeight : safe.bottom,
  viewportWidth = typeof window !== 'undefined' ? window.innerWidth : safe.right
): PopoverPlacement {
  const vw = safe.right; // right boundary doubles as "max right px"

  // ── Vertical ────────────────────────────────────────────────────────────────
  const spaceBelow = safe.bottom - anchor.bottom;
  const spaceAbove = anchor.top - safe.top;
  const roomBelow = spaceBelow - gap - EDGE_PAD;
  const roomAbove = spaceAbove - gap - EDGE_PAD;

  // Flip when the panel does not fit below and there is more room above.
  // The 160px floor alone opened a 383px list downward with 168px to spare
  // and clamped it up over its own trigger (the online host form's Format).
  const opensAbove =
    spaceBelow < spaceAbove && (spaceBelow < MIN_BELOW_SPACE || panel.height > roomBelow);

  let top: number | undefined;
  let bottom: number | undefined;

  // A pointer-anchored menu (a right-click) has a zero-height anchor: nothing
  // for the panel to cover, so the old clamp into the safe box is right for it.
  // A real trigger is different: clamping a tall panel into the box shoves it up
  // over the control that opened it (the Discover Filters panel, the search
  // syntax cheatsheet). The panel stays beside the trigger on its better side
  // instead, and the caller caps it to `maxHeight` so it scrolls in the room.
  //
  // Unless neither side has room for a useful panel: on a short viewport (a
  // phone on its side) a list opened from mid-screen showed two rows of seven.
  // There the panel may cover its trigger and use the whole safe box; it is
  // still dismissed by the same tap outside or Escape.
  const cramped = Math.max(roomAbove, roomBelow) < Math.min(panel.height, CRAMPED_ROOM);
  const coversNothing = anchor.bottom - anchor.top < 1 || cramped;

  if (opensAbove) {
    // `position: fixed; bottom` is measured from the viewport bottom edge.
    bottom = viewportHeight - anchor.top + gap;
    // If it would go off the top of the safe viewport, clamp to top instead.
    const wouldBeTop = anchor.top - gap - panel.height;
    if (coversNothing && wouldBeTop < safe.top + EDGE_PAD) {
      bottom = undefined;
      top = safe.top + EDGE_PAD;
    }
  } else {
    top = anchor.bottom + gap;
    // If it overflows the bottom safe edge, clamp.
    if (coversNothing && top + panel.height > safe.bottom - EDGE_PAD) {
      top = Math.max(safe.top + EDGE_PAD, safe.bottom - EDGE_PAD - panel.height);
    }
  }

  // ── Horizontal ──────────────────────────────────────────────────────────────
  let left: number | undefined;
  let right: number | undefined;

  // Minimum CSS `right` offset that keeps the panel clear of the right
  // safe-area inset (notch in landscape) plus the edge pad.
  const minRight = viewportWidth - safe.right + EDGE_PAD;

  // The window of left-edge positions that keeps the WHOLE panel inside the
  // safe box. `maxLeft` goes below `minLeft` when the panel is wider than the
  // box, which is the case both flips have to handle rather than assume away.
  const minLeft = safe.left + EDGE_PAD;
  const maxLeft = vw - EDGE_PAD - panel.width;
  const fits = (edge: number) => edge >= minLeft && edge <= maxLeft;
  const clampLeft = (edge: number) => Math.min(Math.max(edge, minLeft), Math.max(minLeft, maxLeft));

  if (align === 'right') {
    // Right-align: panel's right edge at trigger's right edge.
    if (fits(anchor.right - panel.width)) {
      right = Math.max(minRight, viewportWidth - anchor.right);
    } else {
      // Flip to left-align, clamped — when the panel is too wide for either
      // alignment, an unclamped flip pushes the opposite edge off-screen.
      left = clampLeft(anchor.left);
    }
  } else {
    // Left-align: panel's left edge at trigger's left edge.
    if (fits(anchor.left)) {
      left = anchor.left;
    } else if (fits(anchor.right - panel.width)) {
      // Flip to right-align: verified to clear BOTH safe edges, not just the
      // one this branch was worried about.
      right = Math.max(minRight, viewportWidth - anchor.right);
    } else {
      // Neither alignment fits. Flipping unconditionally here is what used to
      // strand wide panels off the LEFT edge (the binder sort popover measured
      // at left:-16px @360w, left:-43px @414w) because the right-align
      // fallback never re-checked the left edge. Clamp into the safe box.
      left = clampLeft(anchor.left);
    }
  }

  return {
    top,
    bottom,
    left,
    right,
    opensAbove,
    maxHeight: Math.max(
      0,
      cramped ? safe.bottom - safe.top - 2 * EDGE_PAD : opensAbove ? roomAbove : roomBelow
    ),
  };
}

/**
 * Read the current safe viewport from the live DOM.
 *
 * Queries:
 *   - `.site-header`   — sticky desktop header (hidden on mobile, so height 0)
 *   - `.mobile-tab-bar` — mobile bottom nav (hidden on desktop, so height 0)
 *   - `--keyboard-inset` on `<html>` — on-screen keyboard gap (from lib/util/keyboard.ts)
 *
 * The return value uses absolute viewport pixel coordinates (same space as
 * `getBoundingClientRect()`), so it can be compared directly with anchor rects.
 *
 * On desktop: top = header bottom, bottom = window.innerHeight - 0 - keyboardInset
 * On mobile:  top = 0 (no header), bottom = window.innerHeight - tabBarH - keyboardInset
 */
export function getSafeViewport(): SafeViewport {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // On-screen keyboard inset (maintained by lib/util/keyboard.ts) + notch
  // safe-area insets (tokens.css resolves env() into --safe-left/right/top).
  const rootStyle = getComputedStyle(document.documentElement);
  const kbInset = parseFloat(rootStyle.getPropertyValue('--keyboard-inset')) || 0;
  const notchLeft = parseFloat(rootStyle.getPropertyValue('--safe-left')) || 0;
  const notchRight = parseFloat(rootStyle.getPropertyValue('--safe-right')) || 0;

  // Sticky site header (desktop only; display:none on mobile → height 0) —
  // also clamp to the notch inset (--safe-top): a landscape notch persists
  // even where the sticky header collapses (≤1024px), so the header rect
  // alone isn't a safe floor for top.
  const headerEl = document.querySelector<HTMLElement>('.site-header');
  const headerBottom = headerEl ? headerEl.getBoundingClientRect().bottom : 0;
  const safeTop = Math.max(
    0,
    headerBottom,
    parseFloat(rootStyle.getPropertyValue('--safe-top')) || 0
  );

  // Mobile bottom tab bar (display:none on desktop → height 0).
  const tabBarEl = document.querySelector<HTMLElement>('.mobile-tab-bar');
  const tabBarHeight = tabBarEl ? tabBarEl.getBoundingClientRect().height : 0;

  const safeBottom = vh - tabBarHeight - kbInset;

  return {
    top: safeTop,
    bottom: Math.max(safeTop, safeBottom),
    left: notchLeft,
    right: vw - notchRight,
  };
}

/**
 * The custom property every anchored panel's stylesheet reads to cap its
 * height: `max-height: min(<its own cap>, var(--panel-room, 100dvh))`. Spread
 * into the panel's inline style next to the coordinates. Absent for a
 * pointer-anchored menu, which the placement clamps instead of capping.
 */
export function panelRoomStyle(
  placement: Pick<PopoverPlacement, 'maxHeight'>,
  anchor: AnchorRect
): Record<string, string> {
  if (anchor.bottom - anchor.top < 1) return {};
  return { '--panel-room': `${Math.floor(placement.maxHeight)}px` };
}
