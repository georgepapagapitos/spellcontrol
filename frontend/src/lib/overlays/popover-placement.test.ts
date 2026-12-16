import { describe, it, expect } from 'vitest';
import {
  computePopoverPlacement,
  panelRoomStyle,
  type AnchorRect,
  type SafeViewport,
  type PopoverSize,
} from './popover-placement';

// Standard safe viewport — 375×812 mobile, no header, 56px bottom nav, no keyboard.
const MOBILE_SAFE: SafeViewport = { top: 0, bottom: 756, left: 0, right: 375 };

// Desktop safe viewport — 1280×800, 52px header, no bottom nav.
const DESKTOP_SAFE: SafeViewport = { top: 52, bottom: 800, left: 0, right: 1280 };

// A medium-height panel.
const PANEL: PopoverSize = { width: 200, height: 180 };

// Helper: trigger near the top of the screen.
const triggerTop = (top: number, left: number, w = 120): AnchorRect => ({
  top,
  bottom: top + 40,
  left,
  right: left + w,
});

describe('computePopoverPlacement — vertical', () => {
  it('opens BELOW trigger when there is room below', () => {
    // Trigger is near the top — plenty of room below.
    const anchor = triggerTop(100, 80);
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE);
    expect(result.opensAbove).toBe(false);
    expect(result.top).toBeDefined();
    // top should be anchor.bottom + gap (6).
    expect(result.top).toBe(anchor.bottom + 6);
  });

  it('flips ABOVE when no room below but room above', () => {
    // Trigger near the BOTTOM — not enough room below, enough above.
    const anchor = triggerTop(700, 80); // bottom = 740; safe.bottom = 800; space below = 60
    // space above = 700 - 52 = 648, space below = 800 - 740 = 60 → opens above
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'right', 6, 800);
    expect(result.opensAbove).toBe(true);
    expect(result.bottom).toBeDefined();
    expect(result.top).toBeUndefined();
  });

  it('clamps to safe top when panel would overflow above', () => {
    // Trigger so close to top that even "open above" would go off-screen.
    const anchor = triggerTop(60, 80); // very close to header (top=52)
    // space above = 60 - 52 = 8px; space below = 800 - 100 = 700 → opens below, no flip
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE);
    // Plenty of space below, so it opens below.
    expect(result.opensAbove).toBe(false);
    expect(result.top).toBeGreaterThanOrEqual(DESKTOP_SAFE.top + 8 /* EDGE_PAD */);
  });

  it('subtracts bottom tab bar from safe bottom on mobile', () => {
    // On mobile with a 56px bottom nav: safe.bottom = 756.
    // Trigger near the bottom — trigger.bottom = 720, safe.bottom = 756.
    // space below = 756 - 720 = 36 < MIN_BELOW_SPACE (160). Opens above.
    const anchor = triggerTop(680, 50); // bottom = 720
    const result = computePopoverPlacement(anchor, PANEL, MOBILE_SAFE, 'right', 6, 812);
    expect(result.opensAbove).toBe(true);
  });

  it('subtracts keyboard inset from safe bottom', () => {
    // Simulate keyboard showing: safe.bottom reduced by 300px (keyboard).
    const kbSafe: SafeViewport = { top: 0, bottom: 456, left: 0, right: 375 };
    // Trigger at y=400, bottom=440. space below = 456 - 440 = 16 < 160 → opens above.
    const anchor = triggerTop(400, 50); // bottom = 440
    const result = computePopoverPlacement(anchor, PANEL, kbSafe, 'right', 6, 812);
    expect(result.opensAbove).toBe(true);
  });

  // The online host form at 1440x900, measured: the Format trigger at
  // y 699-732 with 168px below it, a ten-option list 383px tall. The 160px
  // floor alone opened it downward and clamped it up over its own trigger,
  // with Horde (co-op) centered on the viewport's bottom edge.
  it('flips ABOVE when the panel is taller than the room below, even past the 160px floor', () => {
    const safe: SafeViewport = { top: 52, bottom: 900, left: 0, right: 1440 };
    const anchor: AnchorRect = { top: 699, bottom: 732, left: 80, right: 230 };
    const result = computePopoverPlacement(
      anchor,
      { width: 170, height: 383 },
      safe,
      'right',
      6,
      900
    );
    expect(result.opensAbove).toBe(true);
    expect(result.bottom).toBe(900 - 699 + 6);
    expect(result.top).toBeUndefined();
  });

  it('keeps opening below when the panel fits there', () => {
    const safe: SafeViewport = { top: 52, bottom: 900, left: 0, right: 1440 };
    const anchor: AnchorRect = { top: 400, bottom: 433, left: 80, right: 230 };
    const result = computePopoverPlacement(anchor, { width: 170, height: 383 }, safe);
    expect(result.opensAbove).toBe(false);
    expect(result.top).toBe(439);
  });

  it('reports the room on the side it opens, so a capped panel scrolls beside its trigger', () => {
    const anchor = triggerTop(400, 50); // bottom = 440
    // Below: 756 - 440 - 6 gap - 8 pad = 302. Above: 400 - 0 - 6 - 8 = 386.
    const below = computePopoverPlacement(anchor, PANEL, MOBILE_SAFE, 'right', 6, 812);
    expect(below.opensAbove).toBe(false);
    expect(below.maxHeight).toBe(302);
    const tall = computePopoverPlacement(
      anchor,
      { width: 200, height: 500 },
      MOBILE_SAFE,
      'right',
      6,
      812
    );
    expect(tall.opensAbove).toBe(true);
    expect(tall.maxHeight).toBe(386);
    // Placed again at that height, it fits above with no clamp over the trigger.
    const capped = computePopoverPlacement(
      anchor,
      { width: 200, height: tall.maxHeight },
      MOBILE_SAFE,
      'right',
      6,
      812
    );
    expect(capped.opensAbove).toBe(true);
    expect(capped.bottom).toBe(812 - 400 + 6);
    expect(capped.top).toBeUndefined();
  });
});

describe('computePopoverPlacement — horizontal', () => {
  it('right-aligns panel to trigger right edge by default', () => {
    const anchor = triggerTop(100, 800, 120); // right = 920 on a 1280px viewport
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'right');
    expect(result.right).toBeDefined();
    // right = max(EDGE_PAD, vw - anchor.right) = max(8, 1280 - 920) = 360
    expect(result.right).toBe(1280 - anchor.right);
  });

  it('left-aligns panel to trigger left edge when align="left"', () => {
    const anchor = triggerTop(100, 100, 120);
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'left');
    expect(result.left).toBeDefined();
    expect(result.left).toBe(Math.max(8, anchor.left));
  });

  it('flips from right to left-align when right-aligned panel clips left edge', () => {
    // Trigger is left-aligned, panel is wide — right-align would clip the left edge.
    // anchor.left = 10, anchor.right = 130, panel.width = 200
    // right-align: computedLeft = 130 - 200 = -70 < EDGE_PAD (8) → flip to left.
    const anchor: AnchorRect = { top: 100, bottom: 140, left: 10, right: 130 };
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'right');
    expect(result.right).toBeUndefined();
    expect(result.left).toBeDefined();
    expect(result.left).toBeGreaterThanOrEqual(8);
  });

  it('flips from left to right-align when left-aligned panel clips right edge', () => {
    // Trigger is near the right edge; left-aligning a wide panel clips the right edge.
    // anchor.left = 1100, panel.width = 200 → 1100 + 200 = 1300 > 1280 - 8 → flip.
    const anchor: AnchorRect = { top: 100, bottom: 140, left: 1100, right: 1200 };
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'left');
    expect(result.left).toBeUndefined();
    expect(result.right).toBeDefined();
  });

  it('clamps left position to safe left edge', () => {
    const anchor: AnchorRect = { top: 100, bottom: 140, left: 2, right: 120 };
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'left');
    // Left should be at least EDGE_PAD (8) from the safe left (0).
    if (result.left !== undefined) {
      expect(result.left).toBeGreaterThanOrEqual(8);
    }
  });

  // Regression: a wide panel whose trigger sits well right of center fits
  // NEITHER alignment. The flip used to fire unconditionally, so right-aligning
  // put the panel's left edge off-screen. Measured on the binder sort popover:
  // left:-16px @360w and left:-43px @414w before the fix.
  describe('when the panel fits neither alignment', () => {
    /** Resolve a placement down to the panel's real left/right edges. */
    const edges = (
      placement: { left?: number; right?: number },
      panel: PopoverSize,
      viewportWidth: number
    ) => {
      const left =
        placement.left ??
        (placement.right !== undefined ? viewportWidth - placement.right - panel.width : NaN);
      return { left, right: left + panel.width };
    };

    it.each([
      { vw: 360, panel: { width: 336, height: 238 } },
      { vw: 414, panel: { width: 363, height: 238 } },
    ])('keeps a $panel.width px panel on-screen at $vw px (align=left)', ({ vw, panel }) => {
      const safe: SafeViewport = { top: 0, bottom: 844, left: 0, right: vw };
      const result = computePopoverPlacement(
        { top: 400, bottom: 440, left: 232, right: 320 },
        panel,
        safe,
        'left',
        6,
        900,
        vw
      );
      const { left, right } = edges(result, panel, vw);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(right).toBeLessThanOrEqual(vw);
    });

    it('clamps rather than flipping when the panel is wider than the viewport', () => {
      const vw = 320;
      const safe: SafeViewport = { top: 0, bottom: 800, left: 0, right: vw };
      const wide: PopoverSize = { width: 400, height: 200 };
      const result = computePopoverPlacement(
        { top: 100, bottom: 140, left: 200, right: 300 },
        wide,
        safe,
        'left',
        6,
        800,
        vw
      );
      // Nothing can keep both edges in view; pin the LEFT edge, where the
      // panel's labels live, rather than stranding it off-screen.
      expect(result.left).toBe(8);
      expect(result.right).toBeUndefined();
    });

    it('does not strand a right-aligned wide panel off the left edge either', () => {
      const vw = 360;
      const safe: SafeViewport = { top: 0, bottom: 800, left: 0, right: vw };
      const panel: PopoverSize = { width: 340, height: 200 };
      const result = computePopoverPlacement(
        { top: 100, bottom: 140, left: 300, right: 352 },
        panel,
        safe,
        'right',
        6,
        800,
        vw
      );
      const { left, right } = edges(result, panel, vw);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(right).toBeLessThanOrEqual(vw);
    });
  });
});

describe('computePopoverPlacement — sticky chrome insets', () => {
  it('subtracts sticky header from safe top on desktop', () => {
    // Desktop safe has top = 52 (header). Panel opens above a trigger at y=80.
    // space above = 80 - 52 = 28 < panel height (180); space below = 800 - 120 = 680.
    // → opens below (more space below), not above.
    const anchor = triggerTop(80, 400);
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE);
    expect(result.opensAbove).toBe(false);
    // top should be >= safe.top + EDGE_PAD
    if (result.top !== undefined) {
      expect(result.top).toBeGreaterThanOrEqual(DESKTOP_SAFE.top + 8);
    }
  });

  it('opensAbove flag is false when below has more room than above', () => {
    // Trigger at 200px from top on a 800px viewport with 52px header.
    // above space = 200 - 52 = 148; below space = 800 - 240 = 560 → opens below.
    const anchor = triggerTop(200, 400);
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE);
    expect(result.opensAbove).toBe(false);
  });

  it('gap parameter controls the offset from the trigger', () => {
    const anchor = triggerTop(100, 100);
    const result = computePopoverPlacement(anchor, PANEL, DESKTOP_SAFE, 'left', 12);
    expect(result.top).toBe(anchor.bottom + 12);
  });
});

// The popup walk (scripts/journey-popups.mjs) found tall panels clamped up over
// the very control that opened them: Discover's Filters panel on a phone, and the
// search syntax cheatsheet. A panel taller than the room on its side now stays
// beside its trigger, and the caller caps it to `maxHeight` via `--panel-room`.
describe('computePopoverPlacement — a panel taller than the room never covers its trigger', () => {
  const safe: SafeViewport = { top: 0, bottom: 756, left: 0, right: 375 };
  const tall: PopoverSize = { width: 300, height: 600 };

  it('keeps a tall panel directly below the trigger instead of clamping it over it', () => {
    const anchor: AnchorRect = { top: 208, bottom: 252, left: 20, right: 360 };
    const r = computePopoverPlacement(anchor, tall, safe, 'left', 6, 844, 375);
    expect(r.opensAbove).toBe(false);
    expect(r.top).toBe(252 + 6); // adjacent; the old clamp put it at 148
    expect(r.maxHeight).toBe(756 - 252 - 6 - 8);
  });

  it('keeps a tall panel directly above the trigger when that side has more room', () => {
    const anchor: AnchorRect = { top: 560, bottom: 600, left: 20, right: 100 };
    const r = computePopoverPlacement(anchor, tall, safe, 'left', 6, 844, 375);
    expect(r.opensAbove).toBe(true);
    expect(r.bottom).toBe(844 - 560 + 6);
    expect(r.top).toBeUndefined(); // the old clamp pinned it to the top edge
    expect(r.maxHeight).toBe(560 - 6 - 8);
  });

  it('still clamps a pointer-anchored menu (a right-click has no trigger to cover)', () => {
    const point: AnchorRect = { top: 100, bottom: 100, left: 100, right: 100 };
    const r = computePopoverPlacement(
      point,
      { width: 160, height: 700 },
      safe,
      'left',
      0,
      844,
      375
    );
    expect(r.top).toBe(756 - 8 - 700);
  });
});

// A phone on its side: 390px tall, a 44px tab bar, the trigger mid-screen.
// About 170px either side held two rows of the collection sort's seven
// (viewport audit round 2, P3-2). With no useful room on either side the
// panel covers its trigger and takes the safe box.
describe('computePopoverPlacement — no useful room on either side', () => {
  const short: SafeViewport = { top: 0, bottom: 346, left: 0, right: 844 };
  const list: PopoverSize = { width: 180, height: 330 };
  const anchor: AnchorRect = { top: 178, bottom: 214, left: 300, right: 400 };

  it('pins the panel inside the safe box and offers it the whole height', () => {
    const r = computePopoverPlacement(anchor, list, short, 'left', 6, 390, 844);
    expect(r.maxHeight).toBe(346 - 16);
    const top = r.top ?? 390 - (r.bottom ?? 0) - list.height;
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + list.height).toBeLessThanOrEqual(346 - 8);
  });

  it('keeps the panel beside its trigger when a side has room for it', () => {
    const small: PopoverSize = { width: 180, height: 150 };
    const r = computePopoverPlacement(anchor, small, short, 'left', 6, 390, 844);
    expect(r.opensAbove).toBe(true);
    expect(r.bottom).toBe(390 - 178 + 6);
    expect(r.maxHeight).toBe(178 - 6 - 8);
  });
});

describe('panelRoomStyle', () => {
  it('publishes the room as --panel-room for a real trigger, floored to whole px', () => {
    const a: AnchorRect = { top: 10, bottom: 40, left: 0, right: 30 };
    expect(panelRoomStyle({ maxHeight: 301.7 }, a)).toEqual({ '--panel-room': '301px' });
  });
  it('publishes nothing for a pointer anchor, which is clamped rather than capped', () => {
    expect(panelRoomStyle({ maxHeight: 300 }, { top: 5, bottom: 5, left: 1, right: 1 })).toEqual(
      {}
    );
  });
});
