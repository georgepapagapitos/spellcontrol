// @vitest-environment happy-dom
/**
 * A signed-in edit made while an earlier send of the same row is still out. The
 * answer to that send marked the row saved, so an edit whose own send failed was
 * never sent again, and a pull brought the older copy back over it.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, resetFake, server, type Tab } from '@/test/fake-sync-server';
import { pending } from '@/test/pending';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

type Copy = ReturnType<typeof card> & { notes?: string };

beforeEach(resetFake);

const onServer = () => (server.rows.get('card:a')!.data as unknown as Copy).notes;
const onDevice = async (tab: Tab) =>
  ((await tab.estore.getById('card', 'a'))!.data as unknown as Copy).notes;
const onScreen = (tab: Tab) =>
  (tab.useCollectionStore.getState().cards as unknown as Copy[]).find((c) => c.copyId === 'a')!
    .notes;
const write = (tab: Tab, notes: string) =>
  void tab.useCollectionStore.getState().updateCard('a', { notes });

/**
 * Two edits of one card, the second made while the first is being sent. The
 * first is taken; the second's own send fails.
 */
async function secondSendFails(): Promise<Tab> {
  put('card', 'a', card('a', 'Opt'));
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  let release = () => {};
  const gate = Promise.race([new Promise<void>((r) => (release = r)), pending()]);
  let sends = 0;
  server.beforePush = async () => {
    if (++sends === 1) return gate;
    throw new Error('network');
  };
  write(tab, 'one');
  await vi.waitFor(() => expect(sends).toBe(1));
  write(tab, 'two');
  await vi.waitFor(async () => expect(await onDevice(tab)).toBe('two'));
  release();
  await vi.waitFor(() => expect(sends).toBe(2));
  await tab.settle();
  expect(onServer()).toBe('one');
  return tab;
}

describe('an edit made while the row is being sent, whose own send fails', () => {
  it('is sent again after a reload', async () => {
    await secondSendFails();
    server.beforePush = undefined;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    expect(onServer()).toBe('two');
    expect(onScreen(tab)).toBe('two');
  });

  it('is not written over by a pull that gets through', async () => {
    const tab = await secondSendFails();
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await onDevice(tab)).toBe('two');
    expect(onScreen(tab)).toBe('two');
    server.beforePush = undefined;
    window.dispatchEvent(new Event('online'));
    await tab.settle();
    expect(onServer()).toBe('two');
  });
});
