// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetDeviceSessionForTests,
  acceptStamps,
  announceDeviceSession,
  isForeignSession,
  noteStampStored,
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
  it('adopts the first copies it sees, whatever they are', () => {
    expect(acceptStamps(['boot-token'])).toBe(true);
    expect(acceptStamps(['boot-token'])).toBe(true);
    expect(isForeignSession()).toBe(false);
  });

  it('some copies missing, the rest held: an older build cleared some stores, not a hand-over', () => {
    acceptStamps(['boot-token']);
    expect(acceptStamps([], false)).toBe(true);
    expect(acceptStamps(['boot-token'], false)).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it('every copy missing after one was seen: a full wipe by an older build, which is a hand-over', () => {
    acceptStamps(['boot-token']);
    expect(acceptStamps([], true)).toBe(false);
    expect(isForeignSession()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('every copy missing is fine only for a tab that never saw one stored', () => {
    acceptStamps([]);
    expect(acceptStamps([], true)).toBe(true);
    // Once it stores its own (a sign-in), a full wipe is a hand-over again.
    noteStampStored();
    expect(acceptStamps([], true)).toBe(false);
  });

  it('a device with no copies at boot still notices the first hand-over elsewhere', () => {
    acceptStamps([]);
    expect(acceptStamps(['someone-else'])).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a present copy it never held makes the tab foreign and reloads it once', () => {
    acceptStamps(['boot-token']);
    expect(acceptStamps(['boot-token', 'someone-else'])).toBe(false);
    expect(acceptStamps(['boot-token'])).toBe(false);
    expect(isForeignSession()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("its own hand-over's token, and the one before it, stay its own while the new one is stored", () => {
    acceptStamps(['boot-token']);
    const mine = rotateDeviceSession();
    expect(acceptStamps(['boot-token'])).toBe(true);
    expect(acceptStamps([mine])).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it('hears another tab through the storage event, never its own announcement', () => {
    acceptStamps(['boot-token']);
    const mine = rotateDeviceSession();
    announceDeviceSession(mine);
    expect(localStorage.getItem(ANNOUNCE_KEY)).toBe(mine);
    hear(mine);
    expect(reload).not.toHaveBeenCalled();
    hear('another-tab');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a foreign tab announces nothing: its hand-over never happened', () => {
    acceptStamps(['boot-token']);
    acceptStamps(['someone-else']);
    announceDeviceSession(rotateDeviceSession());
    expect(localStorage.getItem(ANNOUNCE_KEY)).toBeNull();
  });

  it('a tab still booting ignores announcements: it reads the stored copies next', () => {
    hear('another-tab');
    expect(isForeignSession()).toBe(false);
    expect(acceptStamps(['another-tab'])).toBe(true);
  });
});

describe('a hand-over during this tab boot (E1127)', () => {
  it('another tab announced after this tab loaded: adopting its stamp still reloads', () => {
    // This tab's stores loaded (the module did) before the sign-out elsewhere.
    localStorage.setItem(ANNOUNCE_KEY, 'other-tab-sign-out');
    expect(acceptStamps(['other-tab-sign-out'])).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('heard after adopting that same stamp: still a hand-over since load', () => {
    acceptStamps(['post-wipe']);
    hear('post-wipe');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the reload does not loop: a tab that loads after the announcement adopts quietly', () => {
    localStorage.setItem(ANNOUNCE_KEY, 'other-tab-sign-out');
    // What the reloaded tab sees: the announcement was there when it loaded.
    _resetDeviceSessionForTests(reload);
    expect(acceptStamps(['other-tab-sign-out'])).toBe(true);
    hear('other-tab-sign-out');
    expect(reload).not.toHaveBeenCalled();
  });

  it("never fires on the tab's own announcement", () => {
    acceptStamps(['boot']);
    const mine = rotateDeviceSession();
    announceDeviceSession(mine);
    hear(mine);
    expect(acceptStamps([mine])).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });
});
