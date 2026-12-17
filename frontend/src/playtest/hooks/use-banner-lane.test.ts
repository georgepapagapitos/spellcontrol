import { describe, expect, it } from 'vitest';
import { bannerLane } from './use-banner-lane';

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
