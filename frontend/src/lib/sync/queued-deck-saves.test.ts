// @vitest-environment happy-dom
/**
 * Two saves of one deck queued, the first refused because another device had
 * changed the deck: the second was sent with the rev that refusal brought back,
 * so the server took it and the other device's change was gone (E1214).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deck, putDeck, resetFake, server, synced, type Tab } from '@/test/fake-sync-server';

/** Holds the next push open. A tab is fresh modules, so it lands here. */
const gate = vi.hoisted(() => ({ next: undefined as Promise<void> | undefined }));
vi.mock('@/lib/account/auth-api', async () => {
  const { authApi } = await import('@/test/fake-sync-server');
  return {
    ...authApi,
    pushSync: async (body: Parameters<typeof authApi.pushSync>[0]) => {
      const held = gate.next;
      gate.next = undefined;
      await held;
      return authApi.pushSync(body);
    },
  };
});
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const onServer = () => (server.rows.get('deck:d1')!.data as unknown as { name: string }).name;

async function conflicts() {
  const { useConflictsStore } = await import('@/store/conflicts');
  return useConflictsStore.getState().queue;
}
/** Another device renames d1, then this tab saves it `names`, one behind another. */
async function saveBehindARefusal(tab: Tab, ...names: (string | null)[]) {
  putDeck({ ...deck('d1', [['Sol Ring', 'ring']]), name: 'Theirs' });
  let release = () => {};
  gate.next = new Promise<void>((done) => (release = done));
  for (const name of names) {
    const store = tab.useDecksStore.getState();
    // Not awaited: the mutator's promise is the legacy store's own.
    if (name === null) void store.deleteDeck('d1');
    else void store.updateDeck('d1', { name });
    await new Promise((r) => setTimeout(r, 30));
  }
  release();
  await tab.settle();
}

beforeEach(resetFake);

describe('a second save of a deck queued behind a refused one', () => {
  it('is not sent: the other device’s change stands, and the panel holds the latest edit', async () => {
    const tab = await synced();
    await saveBehindARefusal(tab, 'Mine', 'Mine again');
    expect(onServer()).toBe('Theirs');
    expect((await conflicts()).map((c) => [c.localDeck.name, c.serverDeck.name])).toEqual([
      ['Mine again', 'Theirs'],
    ]);
  });

  it('does not hold back a save made after the refusal', async () => {
    const tab = await synced();
    await saveBehindARefusal(tab, 'Mine', 'Mine again');
    void tab.useDecksStore.getState().updateDeck('d1', { name: 'Mine after all' });
    await tab.settle();
    expect(onServer()).toBe('Mine after all');
  });

  it('still retries a later save that could not be sent', async () => {
    const tab = await synced();
    await saveBehindARefusal(tab, 'Mine', 'Mine again');
    server.pushFails = true;
    void tab.useDecksStore.getState().updateDeck('d1', { name: 'Offline' });
    await tab.settle();
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(onServer()).toBe('Offline');
  });

  it('still sends a queued delete, as a delete always wins', async () => {
    const tab = await synced();
    await saveBehindARefusal(tab, 'Mine', null);
    expect(server.rows.get('deck:d1')!.deletedAt).not.toBeNull();
  });
});
