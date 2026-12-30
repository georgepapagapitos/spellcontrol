// @vitest-environment happy-dom
/** Signing out while sync is at work (test/signout-sweep.ts). */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTab, resetFake } from '@/test/fake-sync-server';
import { signsOut, sweep } from '@/test/signout-sweep';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/signout-sweep')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

describe('when the account signs out, then another signs in', () => sweep(signsOut, [0, 3]));

// The second line: what an older build, or a tab on one, wrote after a wipe.
describe('server-confirmed rows on a signed-out device', () => {
  const late = { id: 'a-late', data: { id: 'a-late' }, rev: 7, syncedRev: 7, deletedAt: null };
  const edited = {
    id: 'a-edited',
    data: { id: 'a-edited' },
    rev: 0,
    syncedRev: 7,
    deletedAt: null,
  };
  const own = { id: 'mine', data: { id: 'mine' }, rev: 0, deletedAt: null };

  async function device(signedOut = true) {
    const tab = await openTab();
    if (signedOut) localStorage.setItem('spellcontrol-sync-signed-out', '1');
    await tab.estore.putMany('binder', [late, edited, own]);
    return tab;
  }
  const held = async (tab: Awaited<ReturnType<typeof device>>) =>
    (await tab.estore.getAllLive('binder')).map((r) => r.id);

  it('are not shown to a guest, whose own rows stay', async () => {
    const tab = await device();
    await tab.sync.hydrateLocal();
    expect(await held(tab)).toEqual(['mine']);
  });

  it('are not shown to or sent by the account that signs in next', async () => {
    const tab = await device();
    await tab.sync.startSync('B');
    expect(await held(tab)).toEqual(['mine']);
    expect(tab.useCollectionStore.getState().binders.map((b) => b.id)).not.toContain('a-late');
  });

  it('stay where only the owner key is missing: that alone proves nothing', async () => {
    const tab = await device(false);
    await tab.sync.hydrateLocal();
    expect(await held(tab)).toEqual(['a-edited', 'a-late', 'mine']);
  });

  it('stay for the account the device names', async () => {
    const tab = await openTab();
    localStorage.setItem('spellcontrol-sync-owner', 'B');
    await tab.estore.putMany('binder', [late]);
    await tab.sync.startSync('B');
    expect(await held(tab)).toEqual(['a-late']);
  });

  // An older build signs in without clearing the mark (a stale tab, a rollback).
  it('keep an unsent edit when the device names the account and still carries the mark', async () => {
    const tab = await openTab();
    localStorage.setItem('spellcontrol-sync-owner', 'B');
    localStorage.setItem('spellcontrol-sync-signed-out', '1');
    await tab.estore.putMany('binder', [edited]);
    await tab.sync.startSync('B');
    expect(await held(tab)).toEqual(['a-edited']);
    expect(localStorage.getItem('spellcontrol-sync-signed-out')).toBeNull();
  });

  it('lose the mark at sign-in even when the owner key cannot be written', async () => {
    const { saveOwner, isSignedOutDevice } = await import('./owner-key');
    localStorage.setItem('spellcontrol-sync-signed-out', '1');
    const real = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => real.getItem(k),
      removeItem: (k: string) => real.removeItem(k),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    expect(saveOwner('B')).toBe(false);
    vi.unstubAllGlobals();
    expect(isSignedOutDevice()).toBe(false);
  });
});
