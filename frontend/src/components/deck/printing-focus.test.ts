/**
 * The focus request after Edit printing names the changed slots, so only the
 * row holding them answers (a sideboard edit never focuses the mainboard row
 * of the same name), and a request no row picks up is dropped rather than
 * stealing focus whenever that row next renders.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PRINTING_FOCUS_TTL_MS, requestTargets, usePrintingFocusStore } from './printing-focus';

afterEach(() => {
  vi.useRealTimers();
  usePrintingFocusStore.getState().clear();
});

describe('printing focus requests', () => {
  it('targets the row holding the changed slot, not every row of that name', () => {
    usePrintingFocusStore.getState().ask(['side-1']);
    const { request } = usePrintingFocusStore.getState();
    expect(requestTargets(request, ['main-1', 'main-2'])).toBe(false);
    expect(requestTargets(request, ['side-1', 'side-2'])).toBe(true);
  });

  it('drops a request no row picked up', () => {
    vi.useFakeTimers();
    usePrintingFocusStore.getState().ask(['a']);
    vi.advanceTimersByTime(PRINTING_FOCUS_TTL_MS + 1);
    expect(usePrintingFocusStore.getState().request).toBeNull();
  });

  it('a new request replaces the last, and the old timer does not clear it', () => {
    vi.useFakeTimers();
    usePrintingFocusStore.getState().ask(['a']);
    vi.advanceTimersByTime(PRINTING_FOCUS_TTL_MS - 10);
    usePrintingFocusStore.getState().ask(['b']);
    vi.advanceTimersByTime(20);
    expect(usePrintingFocusStore.getState().request?.slotIds).toEqual(['b']);
  });
});
