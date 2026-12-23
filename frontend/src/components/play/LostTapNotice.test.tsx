// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { LostTapNotice } from './LostTapNotice';
import { NOTICE_EXPIRE_MS } from '@/lib/play/flush-queue';

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('LostTapNotice', () => {
  const onExpire = vi.fn();
  const show = () =>
    render(<LostTapNotice message="Lost." onDismiss={() => {}} onExpire={onExpire} />);

  beforeEach(() => {
    vi.useFakeTimers();
    onExpire.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('puts itself away, but not before a slow reader is done', () => {
    expect(NOTICE_EXPIRE_MS).toBeGreaterThanOrEqual(30_000);
    show();
    wait(NOTICE_EXPIRE_MS - 1);
    expect(onExpire).not.toHaveBeenCalled();
    wait(1);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it.each([
    ['the pointer is on it', 'pointerEnter', 'pointerLeave'],
    ['it has focus', 'focus', 'blur'],
  ] as const)('stays while %s', (_why, on, off) => {
    show();
    const target = on === 'focus' ? screen.getByRole('button') : screen.getByRole('alert');
    fireEvent[on](target);
    wait(NOTICE_EXPIRE_MS * 2);
    expect(onExpire).not.toHaveBeenCalled();
    fireEvent[off](target);
    wait(NOTICE_EXPIRE_MS);
    expect(onExpire).toHaveBeenCalledOnce();
  });
});
