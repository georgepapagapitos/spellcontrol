// @vitest-environment happy-dom
// A refused apply left its Coach row hidden until the tab changed (E1213): the
// recomputed suggestion keeps the row's id, and the id stayed departed.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRowLeave } from './use-row-leave';
import type { Change } from '@/lib/coach/deck-change';

const change = { id: 'decks:Card', type: 'add', lane: 'decks', name: 'Card' } as Change;
const leave = { animationName: 'coach-row-leave' } as React.AnimationEvent;

async function applied(result: boolean | void) {
  const onApply = vi.fn(async () => result);
  const { result: hook } = renderHook(() => useRowLeave(onApply));
  act(() => hook.current.handleApplyWithLeave(change));
  await act(async () => hook.current.handleLeavingAnimationEnd(change.id, leave));
  expect(onApply).toHaveBeenCalledWith(change);
  return hook.current.departedIds.has(change.id);
}

describe('useRowLeave', () => {
  it('keeps an applied row hidden and brings a refused one back', async () => {
    expect(await applied(true)).toBe(true);
    expect(await applied(undefined)).toBe(true);
    expect(await applied(false)).toBe(false);
  });
});
