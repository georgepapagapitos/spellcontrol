// @vitest-environment happy-dom
/**
 * The rows read while `/api/auth/me` is out may reach the stores only if the
 * device is still exactly as it was read. Each case changes one thing between
 * the read and the take, as another tab would, and expects nothing back.
 */
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dropBootRead, startBootRead, takeBootRead } from './boot-read';
import * as estore from './entity-store';
import { _resetDeviceSessionForTests } from './device-session';
import { CURSOR_KEY } from './owner-key';
import { lockWrites, unlockWrites } from './wipe-epoch';

const OWNER_KEY = 'spellcontrol-sync-owner';
const row = (id: string) => ({ id, data: { id }, rev: 3, deletedAt: null });

beforeEach(async () => {
  dropBootRead();
  _resetDeviceSessionForTests();
  estore._resetDbPromiseForTests();
  localStorage.clear();
  unlockWrites();
  await estore.wipeAll().catch(() => {});
  await estore.putMany('binder', [row('b1')]);
  localStorage.setItem(OWNER_KEY, 'alice');
});

/** A started read that has finished reading. */
async function readAhead(): Promise<void> {
  const read = vi.spyOn(estore, 'getAllLive');
  expect(startBootRead('alice')).toBe(true);
  await vi.waitFor(() => expect(read.mock.calls.length).toBe(estore.SYNCED_KINDS.length));
  await Promise.all(read.mock.results.map((r) => r.value));
  read.mockRestore();
}

const binders = async (user = 'alice') => (await takeBootRead(user))?.binder.map((r) => r.id);

describe('the boot read', () => {
  it('gives the rows to the account that owns them, once', async () => {
    await readAhead();
    expect(await binders()).toEqual(['b1']);
    expect(await binders()).toBeUndefined();
  });

  it('reads no rows if the device leaves the account before the first frame', async () => {
    const read = vi.spyOn(estore, 'getAllLive');
    expect(startBootRead('alice')).toBe(true);
    localStorage.removeItem(OWNER_KEY);
    await new Promise((r) => setTimeout(r, 300));
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  // The read adopts the device's stamp itself. On a device with none, startSync
  // would otherwise write the first one later and the held rows would be dropped.
  it('keeps its rows on a device that had no stamp yet', async () => {
    const db = await openDB('spellcontrol-sync');
    const tx = db.transaction([...db.objectStoreNames], 'readwrite');
    for (const name of db.objectStoreNames) {
      await tx.objectStore(name).delete('\u0000device-session');
    }
    await tx.done;
    db.close();
    _resetDeviceSessionForTests(); // a fresh page load
    await readAhead();
    await estore.confirmDeviceSession(); // as startSync does before it takes them
    expect(await binders()).toEqual(['b1']);
  });

  it('gives nothing to another account', async () => {
    await readAhead();
    expect(await binders('bob')).toBeUndefined();
  });

  it.each([
    ['no remembered account', () => {}, undefined],
    ['a remembered account the device is not', () => {}, 'bob'],
    ['a guest device', () => localStorage.removeItem(OWNER_KEY), 'alice'],
    ['a wipe owed', () => localStorage.setItem('spellcontrol-sync-wipe-pending', '1'), 'alice'],
    ['a locked session', () => localStorage.setItem('spellcontrol-session-locked', '1'), 'alice'],
  ])('reads nothing with %s', async (_, arrange, remembered) => {
    arrange();
    const read = vi.spyOn(estore, 'getAllLive');
    expect(startBootRead(remembered)).toBe(false);
    expect(await takeBootRead('alice')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it.each<[string, () => unknown]>([
    ['signed out in another tab', () => localStorage.removeItem(OWNER_KEY)],
    ['another account took the device', () => localStorage.setItem(OWNER_KEY, 'bob')],
    ['a wipe is owed', () => localStorage.setItem('spellcontrol-sync-wipe-pending', '1')],
    ['the session was locked', () => localStorage.setItem('spellcontrol-session-locked', '1')],
    ['this tab locked its writes', () => lockWrites()],
    ['a pull moved the cursor', () => localStorage.setItem(CURSOR_KEY, '42')],
    ['a row was saved', () => estore.putMany('binder', [row('b2')])],
    [
      'a row was deleted',
      () => estore.putTombstones('binder', [{ id: 'b1', rev: 4, deletedAt: 1 }]),
    ],
    ['the device was wiped', () => estore.wipeAll('next-session')],
    [
      'the device changed hands without this tab hearing',
      async () => {
        // As a tab of another build would: the stamp, and nothing else.
        const db = await openDB('spellcontrol-sync');
        const tx = db.transaction([...db.objectStoreNames], 'readwrite');
        for (const name of db.objectStoreNames) {
          await tx.objectStore(name).put({
            id: '\u0000device-session',
            data: null,
            rev: 0,
            deletedAt: 1,
            stamp: 'theirs',
            at: Date.now() + 1000,
          });
        }
        await tx.done;
        db.close();
      },
    ],
  ])('gives nothing once %s', async (_, change) => {
    await readAhead();
    await change();
    expect(await takeBootRead('alice')).toBeNull();
  });
});
