// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { shouldFocusOnOpen, useFocusOnOpen } from './focus-intent';

function pointer(coarse: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query === '(pointer: coarse)' ? coarse : !coarse,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  );
}

describe('focus on open (E1162)', () => {
  afterEach(() => vi.restoreAllMocks());

  it("'type' focuses on every pointer", () => {
    pointer(true);
    expect(shouldFocusOnOpen('type')).toBe(true);
    pointer(false);
    expect(shouldFocusOnOpen('type')).toBe(true);
  });

  it("'browse' focuses on a fine pointer only", () => {
    pointer(true);
    expect(shouldFocusOnOpen('browse')).toBe(false);
    vi.restoreAllMocks();
    pointer(false);
    expect(shouldFocusOnOpen('browse')).toBe(true);
  });

  it("'browse' stays down on a device with no hovering fine pointer (TV, pointer: none)", () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: false,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList
    );
    expect(shouldFocusOnOpen('browse')).toBe(false);
    expect(shouldFocusOnOpen('type')).toBe(true);
  });

  it('the hook reads once at mount, so an open surface never flips', () => {
    pointer(false);
    const { result, rerender } = renderHook(() => useFocusOnOpen('browse'));
    expect(result.current).toBe(true);
    vi.restoreAllMocks();
    pointer(true);
    rerender();
    expect(result.current).toBe(true);
  });
});
