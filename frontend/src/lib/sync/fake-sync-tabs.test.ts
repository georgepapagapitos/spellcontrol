// @vitest-environment happy-dom
/**
 * The fake server's `resetFake` closes the tabs before it. An earlier test's
 * tab left open shares IndexedDB with the next one and can send its
 * signed-out queue (the red main run after #3386).
 */
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { openTab, resetFake, server, synced } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

describe('a tab from before the reset', () => {
  it('sends nothing of the next tab’s signed-out queue', async () => {
    await resetFake();
    const old = await synced();
    await resetFake();
    const tab = await openTab();
    await tab.sync.hydrateLocal();
    tab.sync._setAutoPushEnabledForTests(false);
    tab.useDecksStore.getState().createDeck({ name: 'Mine', source: 'manual', commander: null });
    await tab.settle();

    // What its debounce timer, or coming back online, would run.
    await old.sync.flushSync();

    expect(server.pushed).toEqual([]);
    expect(await (await import('./mutation-queue')).size()).toBe(1);
  });
});
