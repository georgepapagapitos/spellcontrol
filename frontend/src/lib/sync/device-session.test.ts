// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetDeviceSessionForTests,
  acceptStamp,
  announceDeviceSession,
  isForeignSession,
  NO_STAMP,
  rotateDeviceSession,
} from './device-session';

// The rules a tab follows for the device-session stamp (E1125). See the
// two-tab test (`cross-tab-session.test.ts`) for what they protect.
let reload: ReturnType<typeof vi.fn<() => void>>;
const ANNOUNCE_KEY = 'spellcontrol-device-session';
const hear = (token: string) =>
  window.dispatchEvent(new StorageEvent('storage', { key: ANNOUNCE_KEY, newValue: token }));

beforeEach(() => {
  reload = vi.fn<() => void>();
  _resetDeviceSessionForTests(reload);
  localStorage.clear();
});

describe('device session', () => {
  it('adopts the first stamp it sees, whatever it is', () => {
    expect(acceptStamp('boot-token')).toBe(true);
    expect(acceptStamp('boot-token')).toBe(true);
    expect(isForeignSession()).toBe(false);
  });

  it('a stamp it never held makes the tab foreign and reloads it once', () => {
    acceptStamp(NO_STAMP);
    expect(acceptStamp('someone-else')).toBe(false);
    expect(acceptStamp('someone-else')).toBe(false);
    expect(acceptStamp(NO_STAMP)).toBe(false);
    expect(isForeignSession()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("its own hand-over's token, and the one before it, stay its own while the new one is stored", () => {
    acceptStamp('boot-token');
    const mine = rotateDeviceSession();
    expect(acceptStamp('boot-token')).toBe(true);
    expect(acceptStamp(mine)).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it('hears another tab through the storage event, never its own announcement', () => {
    acceptStamp('boot-token');
    const mine = rotateDeviceSession();
    announceDeviceSession(mine);
    expect(localStorage.getItem(ANNOUNCE_KEY)).toBe(mine);
    hear(mine);
    expect(reload).not.toHaveBeenCalled();
    hear('another-tab');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a foreign tab announces nothing: its hand-over never happened', () => {
    acceptStamp('boot-token');
    acceptStamp('someone-else');
    announceDeviceSession(rotateDeviceSession());
    expect(localStorage.getItem(ANNOUNCE_KEY)).toBeNull();
  });

  it('a tab still booting ignores announcements: it reads the stored stamp next', () => {
    hear('another-tab');
    expect(isForeignSession()).toBe(false);
    expect(acceptStamp('another-tab')).toBe(true);
  });
});
