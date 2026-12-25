// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_STEPS, SLICE_MS, useStepped } from './use-stepped';

/** A job of `length` steps, each taking a whole slice on a fake clock. */
function job(length: number, taken: string[], name: string) {
  return function* () {
    for (let i = 0; i < length; i++) {
      taken.push(name);
      clock += SLICE_MS;
      yield;
    }
    return name;
  };
}
let clock = 0;

describe('useStepped', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('finishes short work with the render that asked for it', () => {
    const start = job(MIN_STEPS - 1, [], 'short');
    const { result } = renderHook(() => useStepped(start));
    expect(result.current).toEqual({ value: 'short', pending: false });
  });

  it('runs longer work a slice at a time', () => {
    const taken: string[] = [];
    const start = job(MIN_STEPS * 3, taken, 'long');
    const { result } = renderHook(() => useStepped(start));
    expect(result.current).toEqual({ value: undefined, pending: true });
    expect(taken).toHaveLength(MIN_STEPS);
    act(() => vi.advanceTimersToNextTimer());
    expect(taken).toHaveLength(MIN_STEPS * 2);
    act(() => vi.runAllTimers());
    expect(result.current).toEqual({ value: 'long', pending: false });
  });

  it('drops a job a newer one replaces, keeping the last result meanwhile', () => {
    const taken: string[] = [];
    const first = job(1, taken, 'first');
    const slow = job(MIN_STEPS * 3, taken, 'slow');
    const newer = job(MIN_STEPS + 1, taken, 'newer');
    const { result, rerender } = renderHook(({ start }) => useStepped(start), {
      initialProps: { start: first },
    });
    rerender({ start: slow });
    expect(result.current).toEqual({ value: 'first', pending: true });
    rerender({ start: newer });
    act(() => vi.runAllTimers());
    expect(result.current).toEqual({ value: 'newer', pending: false });
    expect(taken.filter((t) => t === 'slow')).toHaveLength(MIN_STEPS);
  });

  it('asks for nothing without a job', () => {
    const { result } = renderHook(() => useStepped(null));
    expect(result.current).toEqual({ value: undefined, pending: false });
  });
});
