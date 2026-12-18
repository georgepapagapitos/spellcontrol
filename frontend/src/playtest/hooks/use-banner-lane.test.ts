import { describe, expect, it } from 'vitest';
import { bannerLane, cornersFit } from './use-banner-lane';

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  right: left + width,
  bottom: top + height,
});

describe('bannerLane', () => {
  // 844x390 at 200% text, measured: the life panel ends 218px in, the menu
  // stack starts 174px from the right edge.
  const table = box(0, 0, 844, 390);

  it('is each stack’s far edge from its own side, and the lower bottom', () => {
    expect(bannerLane(table, box(24, 24, 194, 120), box(670, 24, 86, 174))).toEqual({
      left: 218,
      right: 174,
      bottom: 198,
    });
  });

  it('reads against the table, not the screen', () => {
    const offset = box(100, 50, 844, 390);
    expect(bannerLane(offset, box(124, 74, 194, 120), box(770, 74, 86, 174))).toEqual({
      left: 218,
      right: 174,
      bottom: 198,
    });
  });

  it('a missing or empty stack takes no room', () => {
    expect(bannerLane(table, null, box(0, 0, 0, 0))).toEqual({ left: 0, right: 0, bottom: 0 });
  });
});

describe('cornersFit', () => {
  // E1172, measured on main: at 320x568 and 200% text the life panel is
  // 194px from 24, and the menu stack's 88px column ends at 234. Its + ran
  // under the Game menu.
  it('a 320px phone at 200% text cannot hold both stacks on one row', () => {
    expect(cornersFit(box(24, 24, 194, 110), 194, box(146, 24, 88, 175), 88, 16)).toBe(false);
  });

  // 390x844 at 100%: a 100px panel and a 45px menu column with room to spare.
  it('a phone at 100% text keeps them side by side', () => {
    expect(cornersFit(box(12, 12, 100, 100), 100, box(293, 12, 45, 110), 45, 8)).toBe(true);
  });

  it('reads the panel’s content width, not a box capped short of it', () => {
    // 375x667 at 200%: the panel box was capped at 156px, its row is 194.
    const panel = box(24, 24, 156, 110);
    expect(cornersFit(panel, 156, box(201, 24, 88, 175), 88, 16)).toBe(true);
    expect(cornersFit(panel, 194, box(201, 24, 88, 175), 88, 16)).toBe(false);
  });

  it('judges a stacked row by the column it was, so the answer holds', () => {
    // Stacked, the row is wider than the column; the column decides.
    const row = box(140, 24, 150, 44);
    expect(cornersFit(box(24, 24, 160, 60), 160, row, 88, 16)).toBe(true);
  });
});
