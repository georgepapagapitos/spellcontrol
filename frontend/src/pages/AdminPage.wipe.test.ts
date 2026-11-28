// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { wipe } = vi.hoisted(() => ({ wipe: vi.fn(async () => {}) }));
vi.mock('@/lib/sync', async (importOriginal) => ({
  // The real marker-keeping clear; only the wipe itself is stubbed.
  clearStorageKeepingWipeMarker: (await importOriginal<typeof import('@/lib/sync')>())
    .clearStorageKeepingWipeMarker,
  stopSyncAndWipeLocal: wipe,
}));

import { wipeThisDevice } from './AdminPage';

describe('wipeThisDevice', () => {
  beforeEach(() => {
    wipe.mockClear();
    localStorage.clear();
  });

  it('wipes through the sync layer (the real stores), clears localStorage, then reloads', async () => {
    const reload = vi.spyOn(location, 'reload').mockImplementation(() => {});
    localStorage.setItem('sc-theme', 'dark');

    await wipeThisDevice();

    expect(wipe).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('sc-theme')).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
    // Order matters: the reload must not race the wipe.
    expect(wipe.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
    reload.mockRestore();
  });

  it('when a store is blocked, still clears and reloads, keeping the marker for the retry', async () => {
    const reload = vi.spyOn(location, 'reload').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('sc-theme', 'dark');
    // What the real wipe leaves behind when a step fails.
    wipe.mockImplementationOnce(async () => {
      localStorage.setItem('spellcontrol-sync-wipe-pending', '1');
      throw new Error('IDB blocked');
    });

    await expect(wipeThisDevice()).resolves.toBeUndefined();

    expect(localStorage.getItem('sc-theme')).toBeNull();
    expect(localStorage.getItem('spellcontrol-sync-wipe-pending')).toBe('1');
    expect(reload).toHaveBeenCalledTimes(1);
    reload.mockRestore();
  });
});
