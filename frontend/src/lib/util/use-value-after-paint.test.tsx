// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useValueAfterPaint } from './use-value-after-paint';

const one = { n: 1 };
const two = { n: 2 };

function setup(immediate: () => boolean) {
  let renders = 0;
  const hook = renderHook(
    ({ value }) => {
      renders += 1;
      return useValueAfterPaint(value, immediate);
    },
    { initialProps: { value: one } }
  );
  return { ...hook, renders: () => renders };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useValueAfterPaint', () => {
  it('flushes on a timer in a hidden tab, which fires no frames', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { result, rerender } = setup(() => false);
    rerender({ value: two });
    expect(result.current).toBe(one);
    act(() => void vi.advanceTimersByTime(200));
    expect(result.current).toBe(two);
  });

  it('costs no extra render when the new value is used at once', () => {
    const { result, rerender, renders } = setup(() => true);
    rerender({ value: two });
    expect(result.current).toBe(two);
    const after = renders();
    act(() => void vi.advanceTimersByTime(1000));
    expect(renders()).toBe(after);
  });
});
